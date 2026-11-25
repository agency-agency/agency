/**
 * wfcAccept: score a variant's runner against the goldens.
 *
 * Per fixture, four checks:
 *   result   every run's status and return value equal the golden's exactly (JSON, key order ignored);
 *   journal  the journal passes `validateJournal`, and each run's lines equal the golden run's as a multiset of
 *            comparable lines (type, key, label, phase, result; agentId and extension fields ignored);
 *   calls    each run sent the backend the same calls (label and prompt) as the golden run, as a multiset;
 *   resume   (fixture d only) own: on the variant's own run-1 journal, the resume rule's hits were not dispatched
 *            or re-journaled, and the call that failed in run 1 has a result in run 2; cross: resumed from the
 *            golden run-1 journal (the reference's bytes), the variant gives the golden run-2 result, lines and calls.
 * A fixture passes when every check does. The score is the number of passing fixtures.
 */
import { captureFixture, journalText, type FixtureCapture, type RunCapture } from "./capture.ts";
import { FIXTURES, GOLDEN_DIR, type FixtureSpec } from "./fixtures.ts";
import { loadGolden, type LoadedGolden } from "./golden.ts";
import { canonicalJson, compareLines, indexJournal, readJournal, resumeDecisions, validateJournal, type JournalLine } from "./journal.ts";
import type { VariantRunner } from "./types.ts";

export interface Check {
  readonly ok: boolean;
  readonly detail: string;
}

export interface FixtureScore {
  readonly fixture: string;
  readonly title: string;
  readonly result: Check;
  readonly journal: Check;
  readonly calls: Check;
  readonly resume: Check | undefined;
  readonly pass: boolean;
}

export interface AcceptReport {
  readonly runner: string;
  readonly fixtures: readonly FixtureScore[];
  readonly passed: number;
  readonly total: number;
}

export interface AcceptOptions {
  readonly goldenDir?: string;
  /** Fixture ids to run (default: all five). */
  readonly fixtures?: readonly string[];
  readonly timeoutMs?: number;
}

const OK: Check = { ok: true, detail: "" };
const fail = (detail: string): Check => ({ ok: false, detail: detail.length > 240 ? `${detail.slice(0, 239)}…` : detail });
const all = (checks: readonly Check[]): Check => checks.find((c) => !c.ok) ?? OK;

/** The first path where two JSON values differ, or undefined when they are equal. */
export function firstDiff(a: unknown, b: unknown, path = "$"): string | undefined {
  if (canonicalJson(a) === canonicalJson(b)) return undefined;
  const kind = (v: unknown) => (Array.isArray(v) ? "array" : v === null ? "null" : typeof v);
  if (kind(a) !== kind(b) || (kind(a) !== "object" && kind(a) !== "array")) {
    return `${path}: ${show(a)} vs golden ${show(b)}`;
  }
  const ra = a as Record<string, unknown>;
  const rb = b as Record<string, unknown>;
  for (const k of [...new Set([...Object.keys(ra), ...Object.keys(rb)])].sort()) {
    const d = firstDiff(ra[k], rb[k], Array.isArray(a) ? `${path}[${k}]` : `${path}.${k}`);
    if (d !== undefined) return d;
  }
  return `${path}: differs`;
}

const show = (v: unknown) => {
  if (v === undefined) return "absent";
  const s = canonicalJson(v);
  return s.length > 80 ? `${s.slice(0, 79)}…` : s;
};

const segment = (lines: readonly string[], run: { from: number; to: number }): JournalLine[] =>
  [...readJournal(journalText(lines.slice(run.from, run.to))).lines];

function checkResults(runs: readonly RunCapture[], golden: readonly RunCapture[]): Check {
  if (runs.length !== golden.length) return fail(`${runs.length} runs, golden ${golden.length}${runs.at(-1)?.error ? `: ${runs.at(-1)!.error}` : ""}`);
  return all(
    runs.map((r, i) => {
      const g = golden[i]!;
      const tag = runs.length > 1 ? `run ${i + 1}: ` : "";
      if (r.status !== g.status) return fail(`${tag}status ${r.status}, golden ${g.status}${r.error ? ` (${r.error})` : ""}`);
      const d = firstDiff(r.result, g.result);
      return d === undefined ? OK : fail(`${tag}${d}`);
    }),
  );
}

function checkLines(actual: readonly JournalLine[], golden: readonly JournalLine[], tag: string): Check {
  const diff = compareLines(actual, golden);
  if (diff.ok) return OK;
  const first = diff.missing[0] !== undefined ? `first missing ${diff.missing[0]}` : `first extra ${diff.extra[0]}`;
  return fail(`${tag}${diff.missing.length} missing, ${diff.extra.length} extra; ${first}`);
}

function checkJournal(capture: FixtureCapture, golden: LoadedGolden): Check {
  const problems = validateJournal(journalText(capture.journal));
  if (problems.length > 0) return fail(`line ${problems[0]!.line}: ${problems[0]!.message}${problems.length > 1 ? ` (+${problems.length - 1} more)` : ""}`);
  const runs = capture.runs;
  return all(
    runs.map((r, i) => {
      const g = golden.golden.runs[i];
      if (g === undefined) return fail(`run ${i + 1} has no golden run`);
      return checkLines(segment(capture.journal, r.journal), segment(golden.journal, g.journal), runs.length > 1 ? `run ${i + 1}: ` : "");
    }),
  );
}

const callKey = (c: { label: string; promptHash: string }) => `${c.label || "(unlabelled)"} #${c.promptHash}`;

function checkCalls(runs: readonly RunCapture[], golden: readonly RunCapture[]): Check {
  return all(
    runs.map((r, i) => {
      const g = golden[i];
      if (g === undefined) return fail(`run ${i + 1} has no golden run`);
      const want = new Map<string, number>();
      for (const c of g.calls) want.set(callKey(c), (want.get(callKey(c)) ?? 0) + 1);
      const extra: string[] = [];
      for (const c of r.calls) {
        const n = want.get(callKey(c)) ?? 0;
        if (n > 0) want.set(callKey(c), n - 1);
        else extra.push(callKey(c));
      }
      const missing = [...want].flatMap(([k, n]) => Array.from({ length: n }, () => k));
      if (missing.length === 0 && extra.length === 0) return OK;
      const tag = runs.length > 1 ? `run ${i + 1}: ` : "";
      return fail(`${tag}${r.calls.length} calls, golden ${g.calls.length}; missing [${missing.join(", ")}] extra [${extra.join(", ")}]`);
    }),
  );
}

async function checkResume(runner: VariantRunner, spec: FixtureSpec, capture: FixtureCapture, golden: LoadedGolden, timeoutMs: number | undefined): Promise<Check> {
  const g1 = golden.golden.runs[0]!;
  const g2 = golden.golden.runs[1]!;
  // Own: the variant's run 2 against the resume rule applied to the variant's own run-1 journal.
  const [r1, r2] = capture.runs;
  if (r1 === undefined || r2 === undefined) return fail(`own: ${capture.runs.length} runs, need 2`);
  const own1 = segment(capture.journal, r1.journal);
  const own2 = segment(capture.journal, r2.journal);
  const decisions = resumeDecisions(indexJournal(own1), g2.invocations.map((i) => i.key));
  const hits = new Set(decisions.filter((d) => d.decision === "hit").map((d) => d.key));
  const goldenHits = g2.invocations.filter((i) => i.state === "cached").length;
  if (hits.size !== goldenHits) return fail(`own: the variant's run-1 journal gives ${hits.size} resume hits, golden ${goldenHits}`);
  const rerun = own2.filter((l) => l.type === "started" && hits.has(l.key));
  if (rerun.length > 0) {
    const first = (rerun[0] as { label?: string }).label ?? "unlabelled";
    return fail(`own: run 2 journals ${rerun.length} call(s) the resume rule serves from the journal (first ${first})`);
  }
  const failedKeys = segment(golden.journal, g1.journal).filter((l) => l.type === "failed").map((l) => l.key);
  const healed = new Set(own2.filter((l) => l.type === "result").map((l) => l.key));
  const unhealed = failedKeys.filter((k) => !healed.has(k));
  if (unhealed.length > 0) return fail(`own: ${unhealed.length} call(s) that failed in run 1 have no result in run 2`);
  // Cross: resume from the golden run-1 journal, with the failure already spent.
  const seed = journalText(golden.journal.slice(g1.journal.from, g1.journal.to));
  const cross = await captureFixture(runner, spec, { seedJournal: seed, runs: 1, backend: { ...spec.backend, failures: {} }, ...(timeoutMs !== undefined && { timeoutMs }) });
  const c = cross.runs[0]!;
  if (c.status !== g2.status) return fail(`cross: status ${c.status}, golden ${g2.status}${c.error ? ` (${c.error})` : ""}`);
  const d = firstDiff(c.result, g2.result);
  if (d !== undefined) return fail(`cross: ${d}`);
  const lines = checkLines(segment(cross.journal, c.journal), segment(golden.journal, g2.journal), "cross: ");
  if (!lines.ok) return lines;
  const calls = checkCalls([c], [g2]);
  if (!calls.ok) return fail(`cross: ${calls.detail}`);
  const problems = validateJournal(journalText(cross.journal));
  if (problems.length > 0) return fail(`cross: line ${problems[0]!.line}: ${problems[0]!.message}`);
  return OK;
}

export async function scoreFixture(runner: VariantRunner, spec: FixtureSpec, options: AcceptOptions = {}): Promise<FixtureScore> {
  const golden = loadGolden(spec.id, options.goldenDir ?? GOLDEN_DIR);
  const capture = await captureFixture(runner, spec, options.timeoutMs !== undefined ? { timeoutMs: options.timeoutMs } : {});
  const result = checkResults(capture.runs, golden.golden.runs);
  const journal = checkJournal(capture, golden);
  const calls = capture.runs.length === golden.golden.runs.length ? checkCalls(capture.runs, golden.golden.runs) : fail(`${capture.runs.length} runs, golden ${golden.golden.runs.length}`);
  const resume = spec.runs === 2 ? await checkResume(runner, spec, capture, golden, options.timeoutMs) : undefined;
  const pass = result.ok && journal.ok && calls.ok && (resume?.ok ?? true);
  return { fixture: spec.id, title: spec.title, result, journal, calls, resume, pass };
}

export async function wfcAccept(runner: VariantRunner, options: AcceptOptions = {}): Promise<AcceptReport> {
  const specs = options.fixtures === undefined ? FIXTURES : options.fixtures.map((id) => {
    const s = FIXTURES.find((f) => f.id === id);
    if (s === undefined) throw new Error(`no fixture ${id}`);
    return s;
  });
  const fixtures: FixtureScore[] = [];
  for (const spec of specs) fixtures.push(await scoreFixture(runner, spec, options));
  return { runner: runner.name, fixtures, passed: fixtures.filter((f) => f.pass).length, total: fixtures.length };
}

/** The score table wfc-accept prints. */
export function scoreTable(report: AcceptReport): string {
  const mark = (c: Check | undefined) => (c === undefined ? "-" : c.ok ? "ok" : "FAIL");
  const rows = report.fixtures.map((f) => [f.fixture, mark(f.result), mark(f.journal), mark(f.calls), mark(f.resume), f.pass ? "PASS" : "FAIL"]);
  const head = ["fixture", "result", "journal", "calls", "resume", "verdict"];
  const width = head.map((h, i) => Math.max(h.length, ...rows.map((r) => r[i]!.length)));
  const fmt = (r: readonly string[]) => r.map((c, i) => c.padEnd(width[i]!)).join("  ").trimEnd();
  const details = report.fixtures.flatMap((f) =>
    (["result", "journal", "calls", "resume"] as const).flatMap((k) => {
      const c = f[k];
      return c !== undefined && !c.ok ? [`  ${f.fixture} ${k}: ${c.detail}`] : [];
    }),
  );
  return [
    `wfc-accept: ${report.runner}`,
    fmt(head),
    ...rows.map(fmt),
    `score ${report.passed}/${report.total}`,
    ...(details.length > 0 ? ["failures:", ...details] : []),
  ].join("\n");
}
