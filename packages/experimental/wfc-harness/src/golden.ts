/**
 * Goldens: the reference runner's capture of each fixture, kept in `fixtures/golden/` as
 *   <id>.journal.jsonl  the journal it wrote (every run, appended), byte for byte
 *   <id>.golden.json    per run: status, result, logs, the backend calls (label, prompt hash, prompt, opts,
 *                       outcome), the invocations (key, label, state, in invocation order, cache hits included),
 *                       and which journal lines belong to the run
 * The fake backend and the agent ids are deterministic, so regenerating gives the same bytes.
 */
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { captureFixture, journalText, type FixtureCapture, type RunCapture } from "./capture.ts";
import { ALL_FIXTURES, GOLDEN_DIR, type FixtureSpec } from "./fixtures.ts";
import { referenceRunner } from "./reference.ts";

export interface Golden {
  readonly fixture: string;
  readonly title: string;
  readonly generatedBy: string;
  readonly runs: readonly RunCapture[];
}

export interface LoadedGolden {
  readonly golden: Golden;
  /** The journal's lines as JSON text. */
  readonly journal: readonly string[];
}

export function goldenOf(spec: FixtureSpec, capture: FixtureCapture, generatedBy: string): Golden {
  return { fixture: spec.id, title: spec.title, generatedBy, runs: capture.runs };
}

export const goldenJson = (g: Golden): string => `${JSON.stringify(g, null, 2)}\n`;

export function loadGolden(id: string, dir: string = GOLDEN_DIR): LoadedGolden {
  const golden = JSON.parse(readFileSync(join(dir, `${id}.golden.json`), "utf8")) as Golden;
  const journal = readFileSync(join(dir, `${id}.journal.jsonl`), "utf8").split("\n").filter((l) => l.trim());
  return { golden, journal };
}

/** Run the reference over every fixture (core and extended) and write the goldens. Returns the paths written. */
export async function writeGoldens(dir: string = GOLDEN_DIR): Promise<string[]> {
  mkdirSync(dir, { recursive: true });
  const written: string[] = [];
  for (const spec of ALL_FIXTURES) {
    const capture = await captureFixture(referenceRunner, spec);
    // A cancel fixture's cancelled run is meant to settle `cancelled`; every other run must complete.
    const bad = capture.runs.find((r, i) => r.status !== (spec.cancel?.run === i + 1 ? "cancelled" : "completed"));
    if (bad !== undefined) throw new Error(`the reference did not complete ${spec.id}: ${bad.status} ${bad.error ?? ""}`);
    const g = join(dir, `${spec.id}.golden.json`);
    const j = join(dir, `${spec.id}.journal.jsonl`);
    writeFileSync(g, goldenJson(goldenOf(spec, capture, referenceRunner.name)));
    writeFileSync(j, journalText(capture.journal));
    written.push(g, j);
  }
  return written;
}
