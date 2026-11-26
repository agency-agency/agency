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
 * The extended fixtures (f to i) add:
 *   resume   (g, content identity) own: run 2 dispatches no call that run 1 completed, does not dispatch a call whose
 *            run-1 failure was a verdict ("replay" answers it as the same null), and does dispatch one whose failure a new
 *            start can cure; cross: as for d. (i) own: run 2 dispatches no call that run 1 completed; cross: as for d.
 *   cancel   (i) run 1 was cancelled through `req.signal`: the backend got no call after the abort, every call that had
 *            answered before it has its result line, and the run settled as `cancelled`. Run 1's result and journal
 *            lines are not compared with the golden's (what a cancelled script still writes is the runner's choice).
 * A fixture passes when every check does. The score is the number of passing fixtures.
 */
import { captureFixture, journalText, type FixtureCapture, type RunCapture } from "./capture.ts";
import { ALL_FIXTURES, EXTENDED_FIXTURES, FIXTURES, GOLDEN_DIR, type FixtureSpec } from "./fixtures.ts";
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
  readonly cancel: Check | undefined;
  readonly pass: boolean;
}

export interface AcceptReport {
  readonly runner: string;
  readonly fixtures: readonly FixtureScore[];
  readonly passed: number;
  readonly total: number;
}

/** Which fixtures run when no ids are named: the core five (default), the extended four, or all nine. */
export type FixtureSet = "core" | "extended" | "all";

export interface AcceptOptions {
  readonly goldenDir?: string;
  /** Fixture ids to run, from any set (default: the fixtures of `set`). */
  readonly fixtures?: readonly string[];
  readonly set?: FixtureSet;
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

function checkResults(runs: readonly RunCapture[], golden: readonly RunCapture[], from = 0): Check {
  if (runs.length !== golden.length) return fail(`${runs.length} runs, golden ${golden.length}${runs.at(-1)?.error ? `: ${runs.at(-1)!.error}` : ""}`);
  return all(
    runs.map((r, i) => {
      const g = golden[i]!;
      if (i < from) return OK;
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

function checkJournal(capture: FixtureCapture, golden: LoadedGolden, from = 0): Check {
  const problems = validateJournal(journalText(capture.journal));
  if (problems.length > 0) return fail(`line ${problems[0]!.line}: ${problems[0]!.message}${problems.length > 1 ? ` (+${problems.length - 1} more)` : ""}`);
  const runs = capture.runs;
  return all(
    runs.map((r, i) => {
      const g = golden.golden.runs[i];
      if (g === undefined) return fail(`run ${i + 1} has no golden run`);
      if (i < from) return OK;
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
  return crossResume(runner, spec, golden, timeoutMs);
}

/** Resumed from the golden run-1 journal (the reference's bytes), with every failure spent, the variant gives golden run 2. */
async function crossResume(runner: VariantRunner, spec: FixtureSpec, golden: LoadedGolden, timeoutMs: number | undefined): Promise<Check> {
  const g1 = golden.golden.runs[0]!;
  const g2 = golden.golden.runs[1]!;
  const seed = journalText(golden.journal.slice(g1.journal.from, g1.journal.to));
  const cross = await captureFixture(runner, spec, { seedJournal: seed, runs: 1, cancel: false, backend: { ...spec.backend, failures: {} }, ...(timeoutMs !== undefined && { timeoutMs }) });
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

/** The labels of a journal segment's calls that have a `result` line. */
function completedLabels(lines: readonly JournalLine[]): Set<string> {
  const labelOf = new Map<string, string>();
  for (const l of lines) if (l.type === "started" && l.label !== undefined) labelOf.set(l.key, l.label);
  return new Set(lines.flatMap((l) => (l.type === "result" && labelOf.has(l.key) ? [labelOf.get(l.key)!] : [])));
}

/** Own resume, by what run 2 sent the backend: no call that run 1 completed (same label and prompt) is dispatched again. */
function checkKept(capture: FixtureCapture): Check {
  const [r1, r2] = capture.runs;
  if (r1 === undefined || r2 === undefined) return fail(`own: ${capture.runs.length} runs, need 2`);
  const done = completedLabels(segment(capture.journal, r1.journal));
  const asked = new Set(r1.calls.filter((c) => done.has(c.label)).map(callKey));
  const again = r2.calls.filter((c) => asked.has(callKey(c)));
  if (again.length === 0) return OK;
  return fail(`own: run 2 dispatched ${again.length} call(s) that run 1 completed (first ${again[0]!.label || "unlabelled"})`);
}

/** Fixture g: the resume finds every completed call by content, replays a verdict failure, and retries a curable one. */
async function checkContentResume(runner: VariantRunner, spec: FixtureSpec, capture: FixtureCapture, golden: LoadedGolden, timeoutMs: number | undefined): Promise<Check> {
  const kept = checkKept(capture);
  if (!kept.ok) return fail(`${kept.detail}: the resume did not find them by content`);
  const g2 = golden.golden.runs[1];
  if (g2 === undefined) return fail("no golden run 2");
  const r2 = capture.runs[1]!;
  const failedIn1 = new Set(golden.golden.runs[0]!.calls.filter((c) => c.outcome === "error").map((c) => c.label));
  const rerunIn2 = new Set(g2.calls.map((c) => c.label));
  const sent = new Set(r2.calls.map((c) => c.label));
  for (const label of failedIn1) {
    if (rerunIn2.has(label) && !sent.has(label)) return fail(`own: run 2 did not run ${label} again, whose run-1 failure a new start can cure`);
    if (!rerunIn2.has(label) && sent.has(label)) return fail(`own: run 2 ran ${label} again, whose run-1 failure is a verdict ("replay" answers it as the same null)`);
  }
  return crossResume(runner, spec, golden, timeoutMs);
}

/** Fixture i, run 1: cancelled through `req.signal`, nothing dispatched after, nothing answered lost, settled `cancelled`. */
function checkCancel(spec: FixtureSpec, capture: FixtureCapture): Check {
  const r1 = capture.runs[0];
  if (r1 === undefined) return fail("no run 1");
  if (r1.status === "crashed") return fail(`run 1 crashed: ${r1.error ?? ""}`);
  if (r1.cancel === undefined) return fail(`the cancel never fired (${spec.cancel?.after ?? "?"} never answered in run 1)`);
  const after = r1.calls.slice(r1.cancel.dispatched);
  if (after.length > 0) return fail(`${after.length} call(s) dispatched after the cancel (first ${after[0]!.label || "unlabelled"}): the runner does not stop on req.signal`);
  const done = completedLabels(segment(capture.journal, r1.journal));
  const outcome = new Map(r1.calls.map((c) => [c.label, c.outcome]));
  const lost = r1.cancel.answered.filter((l) => outcome.get(l) === "answer" && !done.has(l));
  if (lost.length > 0) return fail(`run 1's journal has no result for ${lost.join(", ")}, answered before the cancel`);
  if (r1.status !== "cancelled") return fail(`run 1 settled ${r1.status}, not cancelled${r1.error ? ` (${r1.error})` : ""}`);
  return OK;
}

/** Fixture i, run 2: the resume keeps what run 1 completed, and resumed from the golden's cancelled journal gives golden run 2. */
async function checkCancelResume(runner: VariantRunner, spec: FixtureSpec, capture: FixtureCapture, golden: LoadedGolden, timeoutMs: number | undefined): Promise<Check> {
  const kept = checkKept(capture);
  if (!kept.ok) return kept;
  return crossResume(runner, spec, golden, timeoutMs);
}

export async function scoreFixture(runner: VariantRunner, spec: FixtureSpec, options: AcceptOptions = {}): Promise<FixtureScore> {
  const golden = loadGolden(spec.id, options.goldenDir ?? GOLDEN_DIR);
  const capture = await captureFixture(runner, spec, options.timeoutMs !== undefined ? { timeoutMs: options.timeoutMs } : {});
  // A cancelled run 1 is scored by the cancel check, not against the golden's result and lines.
  const from = spec.cancel !== undefined ? 1 : 0;
  const result = checkResults(capture.runs, golden.golden.runs, from);
  const journal = checkJournal(capture, golden, from);
  const calls = capture.runs.length === golden.golden.runs.length ? checkCalls(capture.runs, golden.golden.runs) : fail(`${capture.runs.length} runs, golden ${golden.golden.runs.length}`);
  const resume =
    spec.runs !== 2 ? undefined
    : spec.cancel !== undefined ? await checkCancelResume(runner, spec, capture, golden, options.timeoutMs)
    : spec.modes?.cacheIdentity === "content" ? await checkContentResume(runner, spec, capture, golden, options.timeoutMs)
    : await checkResume(runner, spec, capture, golden, options.timeoutMs);
  const cancel = spec.cancel !== undefined ? checkCancel(spec, capture) : undefined;
  const pass = result.ok && journal.ok && calls.ok && (resume?.ok ?? true) && (cancel?.ok ?? true);
  return { fixture: spec.id, title: spec.title, result, journal, calls, resume, cancel, pass };
}

const SETS: Readonly<Record<FixtureSet, readonly FixtureSpec[]>> = { core: FIXTURES, extended: EXTENDED_FIXTURES, all: ALL_FIXTURES };

export async function wfcAccept(runner: VariantRunner, options: AcceptOptions = {}): Promise<AcceptReport> {
  const specs = options.fixtures === undefined ? SETS[options.set ?? "core"] : options.fixtures.map((id) => {
    const s = ALL_FIXTURES.find((f) => f.id === id);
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
  // The cancel column appears only when a cancel fixture ran, so the core five's table is what it always was.
  const withCancel = report.fixtures.some((f) => f.cancel !== undefined);
  const rows = report.fixtures.map((f) => [f.fixture, mark(f.result), mark(f.journal), mark(f.calls), mark(f.resume), ...(withCancel ? [mark(f.cancel)] : []), f.pass ? "PASS" : "FAIL"]);
  const head = ["fixture", "result", "journal", "calls", "resume", ...(withCancel ? ["cancel"] : []), "verdict"];
  const width = head.map((h, i) => Math.max(h.length, ...rows.map((r) => r[i]!.length)));
  const fmt = (r: readonly string[]) => r.map((c, i) => c.padEnd(width[i]!)).join("  ").trimEnd();
  const details = report.fixtures.flatMap((f) =>
    (["result", "journal", "calls", "resume", "cancel"] as const).flatMap((k) => {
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
