/**
 * The fake agent backend: deterministic, offline, and the same for every variant.
 *
 * An answer is a function of the call's label and prompt only (never of its index, key, timing or attempt), so two
 * runners that send the same calls get the same answers whatever order they send them in. Answers come from a
 * canned table by label when the fixture gives one, else from a seeded generator that satisfies the call's schema.
 * Failures are injected by label and are consumed: `{ times: 1 }` fails the first call with that label and answers
 * every later one. Out-of-schema answers ("bends", fixture f) are injected and consumed the same way. Latency is counted
 * in event-loop turns (setImmediate), per label, so completion order is fixed
 * too: a pipeline's later stages are invoked in the same order on every run, and so get the same chained keys.
 * Every call is recorded, in dispatch order, with the run it belongs to.
 */
import { createHash } from "node:crypto";
import type { WfcBackend, WfcCall, WfcOutcome } from "./types.ts";

const sha256 = (s: string) => createHash("sha256").update(s).digest("hex");

/** The prompt's identity in call records and goldens: the first 16 hex digits of its sha256. */
export const promptHash = (prompt: string): string => sha256(prompt).slice(0, 16);

export interface FailureSpec {
  /** How many calls with this label fail before the label answers normally. */
  readonly times: number;
  readonly error?: string;
}

export interface BendSpec {
  /** How many answers to this label are bent before the label answers normally. */
  readonly times: number;
  /** The object answered in place of the schema'd one: it breaks the call's schema. */
  readonly object: unknown;
}

export interface FakeBackendOptions {
  /** Canned answers by label. A schema call answers the value as its object; a text call as its string. */
  readonly responses?: Readonly<Record<string, unknown>>;
  /** Injected failures by label. */
  readonly failures?: Readonly<Record<string, FailureSpec>>;
  /** Injected out-of-schema answers by label (schema'd calls only). */
  readonly bends?: Readonly<Record<string, BendSpec>>;
  /** Event-loop turns before answering, by label. Default 1, 3 or 5, from the label and prompt. */
  readonly turns?: Readonly<Record<string, number>>;
  /** Report usage on every answer. Default false: a run then measures no tokens and its journal carries none. */
  readonly usage?: boolean;
}

export interface FakeCallRecord {
  /** 1-based, across every run on this backend. */
  readonly seq: number;
  /** The run the call belongs to (`startRun`), 1-based. */
  readonly run: number;
  readonly label: string;
  readonly promptHash: string;
  readonly prompt: string;
  readonly opts: Readonly<Record<string, unknown>>;
  /** `bent`: answered with the fixture's out-of-schema object. */
  readonly outcome: "answer" | "error" | "bent";
}

/** A call the backend has answered, in the order it answered them. */
export interface FakeAnswerRecord {
  readonly seq: number;
  readonly run: number;
  readonly label: string;
}

export const DEFAULT_FAILURE = "wfc fake backend: injected failure";

/** The seed of a call's answer: its label and its prompt, nothing else. */
const seedOf = (label: string, prompt: string) => sha256(`${label}\0${prompt}`);
const pick = (seed: string, path: string, n: number) => Number.parseInt(sha256(`${seed}\0${path}`).slice(0, 8), 16) % n;

/**
 * A value that satisfies `schema`, chosen by `seed`. Covers the JSON Schema the fixtures use: type (and type
 * arrays), const, enum, properties (every one filled), items, minItems/maxItems, minimum/maximum, minLength/maxLength,
 * anyOf/oneOf (the first non-null branch).
 */
export function fakeValue(schema: unknown, seed: string, tag: string, path = "$"): unknown {
  if (schema === true || schema === undefined) return `${tag} ${path}`;
  if (!schema || typeof schema !== "object") return null;
  const s = schema as Record<string, unknown>;
  if ("const" in s) return s.const;
  if (Array.isArray(s.enum) && s.enum.length > 0) return s.enum[pick(seed, path, s.enum.length)];
  for (const k of ["anyOf", "oneOf"] as const) {
    const branches = s[k];
    if (Array.isArray(branches) && branches.length > 0) {
      const b = branches.find((x) => x && (x as Record<string, unknown>).type !== "null") ?? branches[0];
      return fakeValue(b, seed, tag, path);
    }
  }
  let t = s.type;
  if (Array.isArray(t)) t = t.find((x) => x !== "null") ?? t[0];
  if (t === undefined && s.properties) t = "object";
  if (t === undefined && s.items) t = "array";
  switch (t) {
    case "object": {
      const out: Record<string, unknown> = {};
      for (const [k, sub] of Object.entries((s.properties ?? {}) as Record<string, unknown>)) out[k] = fakeValue(sub, seed, tag, `${path}.${k}`);
      return out;
    }
    case "array": {
      const min = typeof s.minItems === "number" ? s.minItems : 0;
      const max = typeof s.maxItems === "number" ? s.maxItems : Number.POSITIVE_INFINITY;
      const n = Math.min(max, Math.max(min, 2));
      return Array.from({ length: n }, (_, i) => fakeValue(s.items, seed, tag, `${path}[${i}]`));
    }
    case "boolean":
      return pick(seed, path, 2) === 1;
    case "integer":
    case "number": {
      const lo = typeof s.minimum === "number" ? Math.ceil(s.minimum) : 0;
      const hi = typeof s.maximum === "number" ? Math.floor(s.maximum) : lo + 99;
      return lo + pick(seed, path, hi - lo + 1);
    }
    case "null":
      return null;
    default: {
      let v = `${tag} ${path === "$" ? "" : `${path} `}${sha256(`${seed}\0${path}`).slice(0, 8)}`;
      if (typeof s.minLength === "number") while (v.length < s.minLength) v += "_";
      if (typeof s.maxLength === "number") v = v.slice(0, s.maxLength);
      return v;
    }
  }
}

export class FakeBackend implements WfcBackend {
  readonly name = "wfc-fake";
  readonly calls: FakeCallRecord[] = [];
  /** Every answer (error and bent ones included) in the order it was given. */
  readonly answers: FakeAnswerRecord[] = [];
  private readonly failuresUsed = new Map<string, number>();
  private readonly bendsUsed = new Map<string, number>();
  private readonly answerListeners: ((answer: FakeAnswerRecord) => void)[] = [];
  private run_ = 1;

  constructor(readonly options: FakeBackendOptions = {}) {}

  /** Tag the calls that follow as belonging to run `n`. */
  startRun(n: number): void {
    this.run_ = n;
  }

  /** The calls of one run, in dispatch order. */
  callsOf(run: number): FakeCallRecord[] {
    return this.calls.filter((c) => c.run === run);
  }

  /** Call `listener` with every answer, just before the caller sees it. */
  onAnswer(listener: (answer: FakeAnswerRecord) => void): void {
    this.answerListeners.push(listener);
  }

  /** The event-loop turns a call waits before it answers. */
  turnsFor(label: string, prompt: string): number {
    const fixed = this.options.turns?.[label];
    if (fixed !== undefined) return fixed;
    return 1 + 2 * pick(seedOf(label, prompt), "turns", 3);
  }

  async run(call: WfcCall): Promise<WfcOutcome> {
    const label = typeof call.opts.label === "string" ? call.opts.label : "";
    const { prompt } = call;
    const failure = this.options.failures?.[label];
    const used = this.failuresUsed.get(label) ?? 0;
    const fails = failure !== undefined && used < failure.times;
    if (fails) this.failuresUsed.set(label, used + 1);
    const bend = fails || call.opts.schema === undefined ? undefined : this.options.bends?.[label];
    const bendsUsed = this.bendsUsed.get(label) ?? 0;
    const bent = bend !== undefined && bendsUsed < bend.times;
    if (bent) this.bendsUsed.set(label, bendsUsed + 1);
    const seq = this.calls.length + 1;
    this.calls.push({
      seq,
      run: this.run_,
      label,
      promptHash: promptHash(prompt),
      prompt,
      opts: JSON.parse(JSON.stringify(call.opts)) as Record<string, unknown>,
      outcome: fails ? "error" : bent ? "bent" : "answer",
    });
    const turns = this.turnsFor(label, prompt);
    for (let i = 0; i < turns; i++) await new Promise((r) => setImmediate(r));
    const answer: FakeAnswerRecord = { seq, run: this.calls[seq - 1]!.run, label };
    this.answers.push(answer);
    for (const listener of this.answerListeners) listener(answer);
    const agentId = `fake-${seq}`;
    const usage = this.options.usage === true ? { usage: { inputTokens: Math.ceil(prompt.length / 4), outputTokens: 10 } } : {};
    if (fails) return { error: failure.error ?? DEFAULT_FAILURE, agentId, ...usage };
    if (bent) return { object: JSON.parse(JSON.stringify(bend.object)) as unknown, agentId, ...usage };
    const canned = this.options.responses !== undefined && Object.hasOwn(this.options.responses, label);
    const seed = seedOf(label, prompt);
    const tag = `[[${label || "unlabelled"}]]`;
    if (call.opts.schema !== undefined) {
      const object = canned ? this.options.responses![label] : fakeValue(call.opts.schema, seed, tag);
      return { object: JSON.parse(JSON.stringify(object)) as unknown, agentId, ...usage };
    }
    if (canned) {
      const v = this.options.responses![label];
      return { text: typeof v === "string" ? v : JSON.stringify(v), agentId, ...usage };
    }
    return { text: `${tag} answer ${seed.slice(0, 12)}`, agentId, ...usage };
  }
}
