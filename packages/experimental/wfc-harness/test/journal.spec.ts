import { describe, expect, it } from "vitest";
import { FIXTURES } from "../src/fixtures.ts";
import { loadGolden } from "../src/golden.ts";
import { journalText } from "../src/capture.ts";
import {
  chainKey,
  compareLines,
  indexJournal,
  readJournal,
  resumeDecisions,
  validateJournal,
  type JournalLine,
} from "../src/journal.ts";

const K = (c: string) => `v2:${c.repeat(64)}`;
const text = (...lines: object[]) => lines.map((l) => `${JSON.stringify(l)}\n`).join("");

describe("readJournal and validateJournal", () => {
  it("accepts every golden journal with no problem and no dropped line", () => {
    for (const f of FIXTURES) {
      const { journal } = loadGolden(f.id);
      expect(validateJournal(journalText(journal)), f.id).toEqual([]);
      expect(readJournal(journalText(journal)).dropped, f.id).toEqual([]);
    }
  });

  it("drops what Claude Code's reader drops, and strict mode reports it", () => {
    const t = [
      JSON.stringify({ type: "launched" }),
      "{torn",
      JSON.stringify({ type: "phase", title: "A" }),
      JSON.stringify({ type: "started", key: "v2:abc", agentId: "a" }),
      JSON.stringify({ type: "result", key: K("a"), agentId: "a" }),
      JSON.stringify([1]),
    ].join("\n");
    const r = readJournal(t);
    expect(r.lines).toEqual([{ type: "launched" }]);
    expect(r.dropped.map((d) => d.line)).toEqual([2, 3, 4, 5, 6]);
    expect(r.dropped.map((d) => d.message)).toEqual([
      "not JSON",
      'unknown line type "phase"',
      'started: key "v2:abc" is not a v<n>:<sha256 hex> key',
      "result: no result field",
      "not a JSON object",
    ]);
    expect(validateJournal(t)).toHaveLength(5);
    expect(validateJournal(t, { strict: false })).toEqual([]);
  });

  it("keeps the cross-line rules", () => {
    const ok = text(
      { type: "launched" },
      { type: "started", key: K("a"), agentId: "a1", label: "x", phase: "P", cid: "ext" },
      { type: "failed", key: K("a"), agentId: "a1", error: "e" },
      { type: "resumed" },
      { type: "started", key: K("a"), agentId: "a2" },
      { type: "result", key: K("a"), agentId: "a2", result: { v: 1 }, tokens: 3 },
    );
    expect(validateJournal(ok)).toEqual([]);
    const msgs = (t: string) => validateJournal(t).map((p) => p.message);
    expect(msgs(text({ type: "started", key: K("a"), agentId: "a" }))).toEqual(["the first line is started, not launched"]);
    expect(msgs(text({ type: "launched" }, { type: "launched" }))).toEqual(["a second launched line (a resume appends without one)"]);
    expect(msgs(text({ type: "launched" }, { type: "result", key: K("b"), agentId: "a", result: 1 }))[0]).toMatch(/closes no open start/);
    expect(msgs(text({ type: "launched" }, { type: "started", key: K("b"), agentId: "a" }, { type: "result", key: K("b"), agentId: "z", result: 1 }))).toEqual([
      "result agentId z is not its start's a",
    ]);
    expect(
      msgs(text({ type: "launched" }, { type: "started", key: K("b"), agentId: "a" }, { type: "result", key: K("b"), agentId: "a", result: 1 }, { type: "result", key: K("b"), agentId: "a", result: 2 }))[0],
    ).toMatch(/closes no open start/);
    expect(msgs("")).toEqual(["the journal is empty"]);
  });
});

describe("chainKey (independent of the reference)", () => {
  it("reproduces every golden key of the fixtures with no phase model, chained through the nested child", () => {
    for (const id of ["a-fanout", "c-dedup", "e-nested", "d-resume"]) {
      const { golden, journal } = loadGolden(id);
      const run = golden.runs[0]!;
      let prev = "";
      const keys = run.invocations.map((inv) => {
        const call = run.calls.find((c) => c.label === inv.label)!;
        prev = chainKey(prev, call.prompt, call.opts);
        return prev;
      });
      expect(keys, id).toEqual(run.invocations.map((i) => i.key));
      const started = readJournal(journalText(journal.slice(run.journal.from, run.journal.to))).lines.filter((l) => l.type === "started").map((l) => (l as { key: string }).key);
      expect(new Set(started), id).toEqual(new Set(keys));
    }
  });

  it("keys schema and model but not label, phase or routes; sorts object keys", () => {
    const base = chainKey("", "p", {});
    expect(chainKey("", "p", { label: "x", phase: "y", recipe: "r", pair: "q" })).toBe(base);
    expect(chainKey("", "p", { model: "opus" })).not.toBe(base);
    expect(chainKey("", "p", { schema: { a: 1, b: 2 } })).toBe(chainKey("", "p", { schema: { b: 2, a: 1 } }));
    expect(chainKey(base, "p", {})).not.toBe(base);
  });
});

describe("resumeDecisions", () => {
  const lines: JournalLine[] = [
    { type: "launched" },
    { type: "started", key: K("1"), agentId: "a" },
    { type: "result", key: K("1"), agentId: "a", result: "one" },
    { type: "started", key: K("2"), agentId: "b" },
    { type: "started", key: K("3"), agentId: "c" },
    { type: "failed", key: K("3"), agentId: "c" },
    { type: "started", key: K("4"), agentId: "d" },
    { type: "result", key: K("4"), agentId: "d", result: "four" },
  ];
  const idx = indexJournal(lines);

  it("hits along the longest unchanged prefix; an in-flight miss does not end it, a failure does", () => {
    expect(resumeDecisions(idx, [K("1"), K("2"), K("4"), K("3"), K("4")]).map((d) => d.decision)).toEqual(["hit", "run", "hit", "run", "run"]);
    expect(resumeDecisions(idx, [K("5"), K("1")]).map((d) => d.decision)).toEqual(["run", "run"]);
  });

  it("agrees with the reference on fixture d", () => {
    const { golden, journal } = loadGolden("d-resume");
    const [r1, r2] = golden.runs;
    const run1 = readJournal(journalText(journal.slice(r1!.journal.from, r1!.journal.to))).lines;
    const decisions = resumeDecisions(indexJournal(run1), r2!.invocations.map((i) => i.key));
    expect(decisions.map((d) => d.decision)).toEqual(r2!.invocations.map((i) => (i.state === "cached" ? "hit" : "run")));
    expect(decisions.map((d) => d.decision)).toEqual(["hit", "hit", "hit", "run", "run"]);
  });
});

describe("compareLines", () => {
  const a: JournalLine[] = [
    { type: "launched" },
    { type: "started", key: K("1"), agentId: "a", label: "x", phase: "P" },
    { type: "result", key: K("1"), agentId: "a", result: { b: 1, a: [2] } },
  ];
  it("ignores agentId, extension fields, header lines and object key order", () => {
    const b = [
      { type: "resumed" },
      { type: "started", key: K("1"), agentId: "zz", label: "x", phase: "P", cid: "c", lane: "l" },
      { type: "result", key: K("1"), agentId: "zz", result: { a: [2], b: 1 }, tokens: 4 },
    ] as JournalLine[];
    expect(compareLines(b, a).ok).toBe(true);
  });
  it("reports a changed result, label or phase, and multiplicity", () => {
    expect(compareLines([a[1]!, { ...(a[2] as object), result: { b: 2 } } as JournalLine], a)).toMatchObject({ ok: false, missing: [expect.any(String)], extra: [expect.any(String)] });
    expect(compareLines([{ ...(a[1] as object), phase: "Q" } as JournalLine, a[2]!], a).ok).toBe(false);
    expect(compareLines([a[1]!, a[1]!, a[2]!], a)).toMatchObject({ ok: false, missing: [], extra: [expect.any(String)] });
  });
});
