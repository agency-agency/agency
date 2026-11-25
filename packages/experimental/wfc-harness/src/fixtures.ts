/**
 * The fixture pack: five synthetic scripts in Claude Code's Workflow dialect and how the fake backend answers each.
 *
 * No fixture runs more than four calls at once, so a runner with a concurrency of 4 or more never queues one, and
 * queueing cannot change completion order (and with it the chained keys of a pipeline's later stages).
 */
import { existsSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import type { FakeBackendOptions } from "./fake-backend.ts";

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
  /** 2 for the resume fixture: the second run resumes from the first run's journal. */
  readonly runs: 1 | 2;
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

export function fixtureById(id: string): FixtureSpec {
  const spec = FIXTURES.find((f) => f.id === id);
  if (spec === undefined) throw new Error(`no fixture ${id} (have: ${FIXTURES.map((f) => f.id).join(", ")})`);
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
