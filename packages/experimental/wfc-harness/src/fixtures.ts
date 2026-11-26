/**
 * The fixture pack: synthetic scripts in Claude Code's Workflow dialect and how the fake backend answers each. The five
 * core fixtures (a to e, `FIXTURES`) are the default yardstick. The four extended ones (f to i, `EXTENDED_FIXTURES`) cover
 * what the core five cannot see (WJ §2): an answer that breaks its schema, a resume by content identity after an
 * out-of-order run, a token budget, and a cancellation. They run only when asked for (`--extended`, `--all`, `--fixture`).
 *
 * No fixture runs more than four calls at once, so a runner with a concurrency of 4 or more never queues one, and
 * queueing cannot change completion order (and with it the chained keys of a pipeline's later stages).
 */
import { existsSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import type { FakeBackendOptions } from "./fake-backend.ts";
import type { WfcRunModes } from "./types.ts";

export const PACKAGE_DIR = resolve(dirname(fileURLToPath(import.meta.url)), "..");
export const FIXTURES_DIR = join(PACKAGE_DIR, "fixtures");
export const GOLDEN_DIR = join(FIXTURES_DIR, "golden");
/** Where `workflow(ref)` finds a child script: `fixtures/lib/<ref>.workflow.js`. */
export const CHILDREN_DIR = join(FIXTURES_DIR, "lib");

export interface FixtureSpec {
  readonly id: string;
  readonly title: string;
  /** The script, relative to `fixtures/`. */
  readonly file: string;
  readonly args: unknown;
  readonly backend: FakeBackendOptions;
  /** 2 for a resume fixture: the second run resumes from the first run's journal. */
  readonly runs: 1 | 2;
  /** The modes and limits the runner is asked to run under (extended fixtures). */
  readonly modes?: WfcRunModes;
  /** Cancel run `run` through `req.signal`, `turns` event-loop turns after the call labelled `after` answers. */
  readonly cancel?: CancelSpec;
}

export interface CancelSpec {
  readonly run: 1;
  readonly after: string;
  readonly turns: number;
}

export const FIXTURES: readonly FixtureSpec[] = [
  {
    id: "a-fanout",
    title: "fan-out of 4, schema'd results",
    file: "a-fanout.workflow.js",
    args: { change: "wfc-change-17" },
    backend: {},
    runs: 1,
  },
  {
    id: "b-pipeline",
    title: "3-stage pipeline over 3 items",
    file: "b-pipeline.workflow.js",
    args: { topics: ["tides", "lichens", "gears"] },
    backend: {
      // Completion order is fixed and every invocation that depends on it is at least two turns from the next:
      // drafts are invoked at turns 1 (lichens), 5 (gears), 9 (tides); polishes at 7 (gears), 11 (tides), 14 (lichens).
      turns: {
        "outline-tides": 9,
        "outline-lichens": 1,
        "outline-gears": 5,
        "draft-lichens": 13,
        "draft-gears": 2,
        "draft-tides": 2,
        "polish-gears": 10,
        "polish-tides": 2,
        "polish-lichens": 1,
      },
    },
    runs: 1,
  },
  {
    id: "c-dedup",
    title: "barrier, dedup in code, second fan-out",
    file: "c-dedup.workflow.js",
    args: { sources: ["alpha.c", "beta.c", "gamma.c", "delta.c"] },
    backend: {
      // Overlapping findings: eight across the finders, four unique, so the dedup is visible in the second fan-out.
      responses: {
        "find-alpha.c": { defects: ["off-by-one", "null-deref"] },
        "find-beta.c": { defects: ["null-deref", "race"] },
        "find-gamma.c": { defects: ["race", "leak"] },
        "find-delta.c": { defects: ["leak", "off-by-one"] },
      },
    },
    runs: 1,
  },
  {
    id: "d-resume",
    title: "a call fails once, then resume",
    file: "d-resume.workflow.js",
    args: { goal: "ship the synthetic widget" },
    // work-w3 is the last of the parallel calls in invocation order, so on resume plan, work-w1 and work-w2 are hits,
    // work-w3 runs again and succeeds, and merge (whose prompt now holds w3's result) runs.
    backend: { failures: { "work-w3": { times: 1 } } },
    runs: 2,
  },
  {
    id: "e-nested",
    title: "nested workflow() one level",
    file: "e-nested.workflow.js",
    args: { topic: "tidal clocks" },
    backend: {},
    runs: 1,
  },
];

/** The failure in fixture g that a resume may run again: a refusal a new start can cure (`retryableFailure`). */
export const RETRYABLE_FAILURE = "capacity refused (wfc fake backend)";

export const EXTENDED_FIXTURES: readonly FixtureSpec[] = [
  {
    id: "f-schema",
    title: "answers that break their schema",
    file: "f-schema.workflow.js",
    args: { change: "wfc-change-23" },
    // review-lexer's first answer breaks the schema (score 9 of at most 5, an extra key) and heals on the retry;
    // review-linker's answers break it on all three attempts (an unknown verdict, score 0), so the call is null.
    backend: {
      bends: {
        "review-lexer": { times: 1, object: { verdict: "approve", score: 9, note: "out of schema" } },
        "review-linker": { times: 3, object: { verdict: "maybe", score: 0 } },
      },
    },
    runs: 1,
  },
  {
    id: "g-content",
    title: "content-identity resume after out-of-order completion",
    file: "g-content.workflow.js",
    args: { topics: ["comets", "ferns", "locks"] },
    modes: { cacheIdentity: "content", resumeFailures: "replay" },
    backend: {
      // Outlines finish ferns, locks, comets, so drafts are invoked in that order, unlike a resume's invocation order
      // (cache hits resolve at once, in item order): every draft and polish key moves, while every cid stays.
      // draft-locks fails once with a refusal a resume retries; polish-comets fails once with a verdict, which "replay"
      // answers on resume as the same null, so the index (whose prompt marks comets missing) is a hit by content too.
      turns: {
        "outline-comets": 9,
        "outline-ferns": 1,
        "outline-locks": 5,
        "draft-ferns": 13,
        "draft-locks": 2,
        "draft-comets": 2,
        "polish-locks": 10,
        "polish-comets": 2,
        "polish-ferns": 1,
      },
      failures: { "draft-locks": { times: 1, error: RETRYABLE_FAILURE }, "polish-comets": { times: 1 } },
    },
    runs: 2,
  },
  {
    id: "h-budget",
    title: "a token budget",
    file: "h-budget.workflow.js",
    args: { field: "tide gauges", topics: ["floats", "wells", "datums", "drift", "silt"] },
    // Every answer reports 10 output tokens. With a ceiling of 40, the survey and three notes spend it; the loop stops
    // on budget.remaining(), and the extra call and both late calls are refused at invocation (no journal line).
    modes: { budgetTotal: 40 },
    backend: { usage: true },
    runs: 1,
  },
  {
    id: "i-cancel",
    title: "cancel while a call is in flight, then resume",
    file: "i-cancel.workflow.js",
    args: { goal: "ship the synthetic gadget" },
    // step-s3 answers 40 turns after it is dispatched; run 1 is cancelled 4 turns after step-s2 answers, so brief,
    // step-s1 and step-s2 have answered, step-s3 is in flight, and join has not been invoked.
    backend: { turns: { brief: 1, "step-s1": 1, "step-s2": 3, "step-s3": 40, join: 1 } },
    cancel: { run: 1, after: "step-s2", turns: 4 },
    runs: 2,
  },
];

/** Every fixture: the core five, then the extended four. */
export const ALL_FIXTURES: readonly FixtureSpec[] = [...FIXTURES, ...EXTENDED_FIXTURES];

export function fixtureById(id: string): FixtureSpec {
  const spec = ALL_FIXTURES.find((f) => f.id === id);
  if (spec === undefined) throw new Error(`no fixture ${id} (have: ${ALL_FIXTURES.map((f) => f.id).join(", ")})`);
  return spec;
}

export function loadScript(spec: FixtureSpec): { readonly source: string; readonly path: string } {
  const path = join(FIXTURES_DIR, spec.file);
  return { source: readFileSync(path, "utf8"), path };
}

/** The `workflow(ref)` resolver every run gets. */
export function resolveFixtureWorkflow(ref: string): { readonly source: string; readonly path: string } {
  const path = join(CHILDREN_DIR, `${ref}.workflow.js`);
  if (!/^[a-z0-9-]+$/.test(ref) || !existsSync(path)) throw new Error(`workflow(): no fixture child '${ref}' (looked for ${path})`);
  return { source: readFileSync(path, "utf8"), path };
}
