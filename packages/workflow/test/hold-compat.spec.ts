import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import { MockBackend } from "../src/backend.ts";
import { runWorkflow } from "../src/interpreter.ts";
import { parseJournal } from "../src/journal.ts";

// A run's hold lives on the floor's run record, not in the journal. This pins the compatibility line the hold feature relies
// on: were a journal ever to carry a `held` or `unheld` record (a newer writer's), the reader's existing path for an unknown
// kind skips it and counts it, and the rest of the journal reads exactly as it did without it, so a run still resumes.
const here = new URL("./fixtures/", import.meta.url);
const plain = readFileSync(new URL("journal-before-effect-removal.jsonl", here), "utf8");
const withHold = readFileSync(new URL("journal-with-hold-lines.jsonl", here), "utf8");

it("skips a hold record as an unknown kind and reads everything else as the journal without it", () => {
  const a = parseJournal(plain), b = parseJournal(withHold);
  expect(b.skippedLines).toBe(a.skippedLines + 2);
  expect(b.events).toEqual(a.events);
  expect([...b.results]).toEqual([...a.results]);
  expect(b.startOrder).toEqual(a.startOrder);
  expect([...b.lastFailed]).toEqual([...a.lastFailed]);
});

it("resumes from a journal with hold records without dispatching a finished call again", async () => {
  const src = `export const meta = { name: 'fixture', description: 'journal written before the Effect removal' }
const a = await agent('first', { label: 'one', phase: 'A' })
const rs = await parallel([1, 2].map((n) => () => agent('item ' + n, { label: 'p' + n })))
const bad = await agent('doomed', { label: 'bad' })
return { a, rs, bad }
`;
  const backend = new MockBackend({ latency: () => 0 });
  const r = await runWorkflow(src, { backend, resumeFrom: parseJournal(withHold), cacheIdentity: "content", resumeFailures: "replay", maxAttempts: 1 });
  expect(r.result).toEqual({ a: "answer first", rs: ["answer item 1", "answer item 2"], bad: null });
  expect(backend.calls).toHaveLength(0);
});
