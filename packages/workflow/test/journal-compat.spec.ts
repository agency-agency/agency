import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { MockBackend } from "../src/backend.ts";
import { runWorkflow } from "../src/interpreter.ts";
import { MemoryJournal, parseJournal } from "../src/journal.ts";
import { extractMeta, MetaError } from "../src/meta.ts";
import { wf } from "./helpers.ts";

const here = new URL("./fixtures/", import.meta.url);
const text = readFileSync(new URL("journal-before-effect-removal.jsonl", here), "utf8");
const before = JSON.parse(readFileSync(new URL("journal-before-effect-removal.parsed.json", here), "utf8"));

const KEY = `v2:${"a".repeat(64)}`;
const line = (o: unknown) => JSON.stringify(o) + "\n";

describe("a journal written before the Effect library was removed", () => {
  // The fixture was produced by the code before the change (launched, a failed call, a `resumed` line, then a line of a
  // later kind, a line that is not JSON and a started line whose key matches no pattern) and the .parsed.json beside it
  // is what that code's parseJournal made of it.
  it("reads to the same events, results, keys, tokens and skipped count", () => {
    const l = parseJournal(text);
    expect({
      eventTypes: l.events.map((e) => e.type),
      skippedLines: l.skippedLines,
      results: Object.fromEntries(l.results),
      started: Object.fromEntries(l.started),
      failed: [...l.failed],
      startOrder: l.startOrder,
      terminalOrder: l.terminalOrder,
      byCid: Object.fromEntries(l.byCid),
      tokensSpent: l.tokensSpent,
      failReasons: Object.fromEntries(l.failReasons),
      tokens: Object.fromEntries(l.tokens),
      budgetFailed: [...l.budgetFailed],
      lastFailed: [...l.lastFailed],
    }).toEqual(before);
  });

  it("still resumes a run: the finished calls are reused and not dispatched again", async () => {
    const src = `export const meta = { name: 'fixture', description: 'journal written before the Effect removal' }
const a = await agent('first', { label: 'one', phase: 'A' })
const rs = await parallel([1, 2].map((n) => () => agent('item ' + n, { label: 'p' + n })))
const bad = await agent('doomed', { label: 'bad' })
return { a, rs, bad }
`;
    const backend = new MockBackend({ latency: () => 0 });
    const r = await runWorkflow(src, { backend, resumeFrom: parseJournal(text), cacheIdentity: "content", resumeFailures: "replay", maxAttempts: 1 });
    expect(r.result).toEqual({ a: "answer first", rs: ["answer item 1", "answer item 2"], bad: null });
    expect(backend.calls).toHaveLength(0);
  });

  it("round-trips what the current writer records", async () => {
    const j = new MemoryJournal();
    await runWorkflow(wf("return await agent('x')"), { backend: new MockBackend({ latency: () => 0 }), journal: j });
    const l = parseJournal(j.text());
    expect(l.skippedLines).toBe(0);
    expect(l.events).toEqual(j.events);
  });
});

describe("journal line validation", () => {
  const skipped = (o: unknown) => parseJournal(line(o)).skippedLines;
  it("skips a line that is not one of the five kinds, or that is not an object", () => {
    expect([skipped({ type: "mystery" }), skipped([1]), skipped(null), skipped("started"), skipped({})]).toEqual([1, 1, 1, 1, 1]);
  });
  it("skips a started, result or failed line with a missing or malformed field", () => {
    expect([
      skipped({ type: "started", key: "bad", agentId: "a" }),
      skipped({ type: "started", key: KEY }),
      skipped({ type: "started", key: KEY, agentId: "a", cid: "c1:nope" }),
      skipped({ type: "started", key: KEY, agentId: "a", label: 3 }),
      skipped({ type: "started", key: KEY, agentId: "a", phase: 1 }),
      skipped({ type: "started", key: KEY, agentId: "a", lane: null }),
      skipped({ type: "result", key: KEY, agentId: "a" }),
      skipped({ type: "result", key: KEY, agentId: "a", result: 1, tokens: -1 }),
      skipped({ type: "failed", key: KEY, agentId: "a", tokens: "9" }),
      skipped({ type: "failed", key: KEY, agentId: "a", error: 1 }),
      skipped({ type: "failed", key: KEY, agentId: "a", budgetExhausted: "yes" }),
    ]).toEqual([1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1]);
  });
  it("keeps a result whose value is null or falsy, and drops a field the line kind does not name", () => {
    const l = parseJournal(line({ type: "result", key: KEY, agentId: "a", result: null, extra: 1 }) + line({ type: "launched", more: true }));
    expect(l.skippedLines).toBe(0);
    expect(l.events).toEqual([{ type: "result", key: KEY, agentId: "a", result: null }, { type: "launched" }]);
    expect(l.results.get(KEY)).toBeNull();
  });
});

describe("meta validation", () => {
  const meta = (lit: string) => () => extractMeta(`export const meta = ${lit}\nreturn 1`);
  it("accepts name, description and phases, and drops keys it does not name", () => {
    const m = extractMeta(`export const meta = { name: 'n', description: 'd', whenToUse: 'x', phases: [{ title: 'A', detail: 'x', model: 'm', extra: 1 }, { title: 'B' }] }\nreturn 1`).meta;
    expect(m).toEqual({ name: "n", description: "d", phases: [{ title: "A", detail: "x", model: "m" }, { title: "B" }] });
  });
  it("rejects an empty or missing name or description, and a badly shaped phases", () => {
    for (const lit of ["{ name: '', description: 'd' }", "{ name: 'n' }", "{ name: 'n', description: 3 }", "{ name: 'n', description: 'd', phases: 'A' }",
      "{ name: 'n', description: 'd', phases: ['A'] }", "{ name: 'n', description: 'd', phases: [{}] }", "{ name: 'n', description: 'd', phases: [{ title: 'A', model: 2 }] }", "[1]"]) {
      expect(meta(lit), lit).toThrow(MetaError);
    }
  });
});
