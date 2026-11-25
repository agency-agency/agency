/**
 * Claude Code's `journal.jsonl`: an independent reader, validator and resume rule.
 *
 * Written from the format, not from the vendored interpreter's reader, so the yardstick does not grade variants
 * with the reference's own code. The format (Claude Code 2.1.280, as measured in packages/workflow journal.ts):
 *   {"type":"launched"}
 *   {"type":"started","key","agentId","label"?,"phase"?}
 *   {"type":"result","key","agentId","result"}
 *   {"type":"failed","key","agentId"}
 * plus the factory-floor line {"type":"resumed"} at the start of a resumed run, and extension fields the harness
 * reader drops (`cid`, `lane`, `tokens`, `error`, `budgetExhausted`). A resume appends to the same file and writes
 * no second `launched` line, and it does not re-journal its cache hits.
 *
 * The key is a hash chain over agent() invocations in the order the script makes them:
 *   key_n = "v2:" + sha256(key_{n-1} + "\0" + prompt + "\0" + canonical(opts)),  key_0 = ""
 * where canonical(opts) is JSON of {schema, model, effort, isolation, agentType, disallowedTools, bashCommandClamp}
 * with object keys sorted recursively. label and phase are not keyed.
 *
 * The resume rule: a call whose key has a result in the journal is skipped (answered from the journal), along the
 * longest unchanged prefix. The first call that misses ends the prefix, and every call after it runs again, except
 * that a miss on a call that was started and never finished or failed (in flight when the run was killed) runs again
 * without ending the prefix. When the failed calls come last in invocation order, as in fixture d, this is the same
 * as "skip every key with a result".
 */
import { createHash } from "node:crypto";

export const KEY_PATTERN = /^v\d+:[0-9a-f]{64}$/;

export type JournalLine =
  | { readonly type: "launched" }
  | { readonly type: "resumed" }
  | { readonly type: "started"; readonly key: string; readonly agentId: string; readonly label?: string; readonly phase?: string }
  | { readonly type: "result"; readonly key: string; readonly agentId: string; readonly result: unknown }
  | { readonly type: "failed"; readonly key: string; readonly agentId: string; readonly error?: string };

export interface JournalProblem {
  /** 1-based line number among the file's non-empty lines. */
  readonly line: number;
  readonly message: string;
}

export interface ReadJournal {
  /** The decoded lines, in file order (the dropped ones left out). */
  readonly lines: readonly JournalLine[];
  /** For each decoded line, its 1-based line number among the non-empty lines. */
  readonly lineNumbers: readonly number[];
  /** Lines Claude Code's reader would drop: not JSON, not an object, an unknown type, or a malformed known type. */
  readonly dropped: readonly JournalProblem[];
}

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const optString = (o: Record<string, unknown>, k: string) => o[k] === undefined || typeof o[k] === "string";

function decodeLine(raw: unknown): JournalLine | string {
  if (!isObj(raw)) return "not a JSON object";
  const t = raw.type;
  if (t === "launched" || t === "resumed") return { type: t };
  if (t !== "started" && t !== "result" && t !== "failed") return `unknown line type ${JSON.stringify(t)}`;
  if (typeof raw.key !== "string" || !KEY_PATTERN.test(raw.key)) return `${t}: key ${JSON.stringify(raw.key)} is not a v<n>:<sha256 hex> key`;
  if (typeof raw.agentId !== "string") return `${t}: agentId is not a string`;
  if (t === "started") {
    if (!optString(raw, "label")) return "started: label is not a string";
    if (!optString(raw, "phase")) return "started: phase is not a string";
    return raw as JournalLine;
  }
  if (t === "result" && !("result" in raw)) return "result: no result field";
  return raw as JournalLine;
}

/** Decode a journal the way the harness reader does: drop what it cannot read, and say why. */
export function readJournal(text: string): ReadJournal {
  const lines: JournalLine[] = [];
  const lineNumbers: number[] = [];
  const dropped: JournalProblem[] = [];
  let n = 0;
  for (const raw of text.split("\n")) {
    if (!raw.trim()) continue;
    n++;
    let parsed: unknown;
    try {
      parsed = JSON.parse(raw);
    } catch {
      dropped.push({ line: n, message: "not JSON" });
      continue;
    }
    const d = decodeLine(parsed);
    if (typeof d === "string") dropped.push({ line: n, message: d });
    else {
      lines.push(d);
      lineNumbers.push(n);
    }
  }
  return { lines, lineNumbers, dropped };
}

export interface ValidateOptions {
  /** Report dropped lines as problems. Default true: a variant writes only lines the harness reader keeps. */
  readonly strict?: boolean;
}

/**
 * The structural rules a journal must keep, beyond each line's own shape:
 *  - the first line is `launched`, and there is exactly one (a resume writes none, or a `resumed` line);
 *  - a `result` or `failed` line closes an open start of the same key (a `started` line with no terminal line yet);
 *  - its agentId is the one on that start (Claude Code pairs them on every terminal line).
 */
export function validateJournal(text: string, options: ValidateOptions = {}): JournalProblem[] {
  const { lines, lineNumbers, dropped } = readJournal(text);
  const problems: JournalProblem[] = options.strict === false ? [] : [...dropped];
  const open = new Map<string, string>();
  let launched = 0;
  lines.forEach((l, i) => {
    const line = lineNumbers[i]!;
    if (i === 0 && l.type !== "launched") problems.push({ line, message: `the first line is ${l.type}, not launched` });
    if (l.type === "launched") {
      if (++launched > 1) problems.push({ line, message: "a second launched line (a resume appends without one)" });
    } else if (l.type === "started") {
      open.set(l.key, l.agentId);
    } else if (l.type === "result" || l.type === "failed") {
      const agentId = open.get(l.key);
      if (agentId === undefined) problems.push({ line, message: `${l.type} for ${l.key.slice(0, 12)}… closes no open start` });
      else if (agentId !== l.agentId) problems.push({ line, message: `${l.type} agentId ${l.agentId} is not its start's ${agentId}` });
      open.delete(l.key);
    }
  });
  if (lines.length === 0 && dropped.length === 0) problems.push({ line: 0, message: "the journal is empty" });
  return problems.sort((a, b) => a.line - b.line);
}

export interface JournalIndex {
  /** key -> the result on its last `result` line. */
  readonly results: ReadonlyMap<string, unknown>;
  readonly started: ReadonlySet<string>;
  /** Keys with at least one `failed` line. */
  readonly failed: ReadonlySet<string>;
}

export function indexJournal(lines: readonly JournalLine[]): JournalIndex {
  const results = new Map<string, unknown>();
  const started = new Set<string>();
  const failed = new Set<string>();
  for (const l of lines) {
    if (l.type === "result") results.set(l.key, l.result);
    else if (l.type === "started") started.add(l.key);
    else if (l.type === "failed") failed.add(l.key);
  }
  return { results, started, failed };
}

export interface ResumeDecision {
  readonly key: string;
  /** `hit`: answered from the journal, no dispatch. `run`: dispatched again. */
  readonly decision: "hit" | "run";
}

/** The resume rule (module comment) for a resumed run that invokes `keys` in this order. */
export function resumeDecisions(index: JournalIndex, keys: readonly string[]): ResumeDecision[] {
  let broken = false;
  return keys.map((key) => {
    if (!broken && index.results.has(key)) return { key, decision: "hit" };
    const inFlight = index.started.has(key) && !index.failed.has(key);
    if (!inFlight) broken = true;
    return { key, decision: "run" };
  });
}

// ------------------------------------------------------------------ keys

const KEYED_OPTS = ["schema", "model", "effort", "isolation", "agentType", "disallowedTools", "bashCommandClamp"] as const;

/** JSON with object keys sorted recursively and functions dropped. */
export function canonicalJson(v: unknown): string {
  const canon = (x: unknown): unknown => {
    if (typeof x === "function") return undefined;
    if (Array.isArray(x)) return x.map(canon);
    if (x && typeof x === "object") {
      const out: Record<string, unknown> = {};
      for (const k of Object.keys(x).sort()) if (k !== "__proto__") out[k] = canon((x as Record<string, unknown>)[k]);
      return out;
    }
    return x;
  };
  return JSON.stringify(canon(v)) ?? "null";
}

/** The chained key of the call after `prevKey` (`""` for the first call of a run). */
export function chainKey(prevKey: string, prompt: string, opts: Readonly<Record<string, unknown>> | undefined): string {
  const picked: Record<string, unknown> = {};
  for (const k of KEYED_OPTS) if (opts?.[k] !== undefined && typeof opts[k] !== "function") picked[k] = opts[k];
  const h = createHash("sha256").update(prevKey).update("\0").update(prompt).update("\0").update(canonicalJson(picked)).digest("hex");
  return `v2:${h}`;
}

// ------------------------------------------------------------ comparison

/** A line as the harness compares it: type, key, label, phase and result. agentId and extension fields are dropped. */
export function comparableLine(l: JournalLine): string | undefined {
  if (l.type === "launched" || l.type === "resumed") return undefined;
  if (l.type === "started") return canonicalJson({ type: l.type, key: l.key, label: l.label, phase: l.phase });
  if (l.type === "result") return canonicalJson({ type: l.type, key: l.key, result: l.result });
  return canonicalJson({ type: l.type, key: l.key });
}

export interface LineDiff {
  readonly ok: boolean;
  /** Golden lines the actual journal lacks (comparable form), with multiplicity. */
  readonly missing: readonly string[];
  /** Actual lines the golden journal lacks. */
  readonly extra: readonly string[];
}

/** Compare two runs' lines as multisets of comparable lines (headers left out). Order is not compared. */
export function compareLines(actual: readonly JournalLine[], golden: readonly JournalLine[]): LineDiff {
  const count = new Map<string, number>();
  for (const l of golden) {
    const c = comparableLine(l);
    if (c !== undefined) count.set(c, (count.get(c) ?? 0) + 1);
  }
  const extra: string[] = [];
  for (const l of actual) {
    const c = comparableLine(l);
    if (c === undefined) continue;
    const n = count.get(c) ?? 0;
    if (n > 0) count.set(c, n - 1);
    else extra.push(c);
  }
  const missing = [...count].flatMap(([c, n]) => Array.from({ length: n }, () => c));
  return { ok: missing.length === 0 && extra.length === 0, missing, extra };
}
