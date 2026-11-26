import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { wfcAccept, type AcceptReport } from "../src/accept.ts";
import { journalText } from "../src/capture.ts";
import { EXTENDED_FIXTURES, GOLDEN_DIR, RETRYABLE_FAILURE } from "../src/fixtures.ts";
import { loadGolden } from "../src/golden.ts";
import { validateJournal } from "../src/journal.ts";
import { referenceRunner } from "../src/reference.ts";
import type { VariantRunner, WfcRunOutcome, WfcRunRequest } from "../src/types.ts";

interface G {
  runs: {
    status: string;
    result: Record<string, unknown>;
    calls: { label: string; outcome: string }[];
    invocations: { key: string; label: string; state: string }[];
    cancel?: { dispatched: number; answered: string[] };
  }[];
}
const golden = (id: string) => JSON.parse(readFileSync(join(GOLDEN_DIR, `${id}.golden.json`), "utf8")) as G;
const calls = (r: G["runs"][number]) => r.calls.map((c) => `${c.label}:${c.outcome}`);
const checks = (r: AcceptReport, id: string) => {
  const f = r.fixtures.find((x) => x.fixture === id)!;
  return Object.fromEntries((["result", "journal", "calls", "resume", "cancel"] as const).flatMap((k) => (f[k] === undefined ? [] : [[k, f[k]!.ok]])));
};
const bent = (name: string, req: (r: WfcRunRequest) => WfcRunRequest, out: (o: WfcRunOutcome) => WfcRunOutcome = (o) => o): VariantRunner => ({
  name,
  run: async (r) => out(await referenceRunner.run(req(r))),
});

describe("the extended goldens pin what each fixture is for", () => {
  it("f-schema: a bent answer is retried and heals; one bent on every attempt is null after three", () => {
    const [r] = golden("f-schema").runs;
    expect(calls(r!)).toEqual([
      "review-parser:answer", "review-lexer:bent", "review-printer:answer", "review-linker:bent",
      "review-lexer:answer", "review-linker:bent", "review-linker:bent",
    ]);
    expect(r!.result.missing).toEqual(["linker"]);
    expect((r!.result.reviews as unknown[])[1]).toMatchObject({ verdict: "approve" });
  });

  it("g-content: run 2 dispatches only the retryable failure and what follows it; hits whose chained key moved are kept by cid", () => {
    const [r1, r2] = golden("g-content").runs;
    expect(r2!.calls.map((c) => c.label)).toEqual(["draft-locks", "polish-locks"]);
    expect(r2!.invocations.find((i) => i.label === "polish-comets")!.state).toBe("null");
    const key1 = new Map(r1!.invocations.map((i) => [i.label, i.key]));
    const moved = r2!.invocations.filter((i) => i.state === "cached" && key1.get(i.label) !== i.key).map((i) => i.label);
    expect(moved).toEqual(["draft-comets", "draft-ferns", "polish-ferns", "index"]);
    const failed = loadGolden("g-content").journal.map((l) => JSON.parse(l) as { type: string; error?: string }).filter((l) => l.type === "failed");
    expect(failed.map((l) => l.error)).toEqual([RETRYABLE_FAILURE, "wfc fake backend: injected failure"]);
  });

  it("h-budget: three notes spend the budget of 40, then a call and a fan-out are refused", () => {
    const [r] = golden("h-budget").runs;
    expect(calls(r!)).toEqual(["survey:answer", "note-floats:answer", "note-wells:answer", "note-datums:answer"]);
    expect(r!.result).toEqual({ total: 40, spent: 40, remaining: 0, notes: 3, refused: "budget", late: [null, null] });
  });

  it("i-cancel: run 1 is cancelled with step-s3 in flight and join never sent; run 2 runs exactly those two", () => {
    const [r1, r2] = golden("i-cancel").runs;
    expect(r1!.status).toBe("cancelled");
    expect(r1!.cancel).toEqual({ dispatched: 4, answered: ["brief", "step-s1", "step-s2"] });
    expect(r1!.calls.map((c) => c.label)).toEqual(["brief", "step-s1", "step-s2", "step-s3"]);
    expect(r2!.calls.map((c) => c.label)).toEqual(["step-s3", "join"]);
    expect(r2!.result.complete).toBe(true);
  });

  it("g, h and i: every golden journal validates", () => {
    for (const id of ["g-content", "h-budget", "i-cancel"]) expect(validateJournal(journalText(loadGolden(id).journal)), id).toEqual([]);
  });

  // The vendored interpreter mints an agentId per attempt but writes `started` on attempt 1 only, so a retried call's
  // terminal line names the last attempt's id (packages/workflow interpreter.ts, the attempt loop). Claude Code pairs
  // them (653 of 653 real terminal lines). packages/workflow stays byte-identical tonight; this turns green with the fix.
  it.fails("f-schema: the reference's journal pairs a retried call's terminal line with its start", () => {
    expect(validateJournal(journalText(loadGolden("f-schema").journal))).toEqual([]);
  });
});

describe("the reference on the extended fixtures", () => {
  it("passes g, h and i, and f on result and calls (its journal: the interpreter defect above)", async () => {
    const r = await wfcAccept(referenceRunner, { set: "extended" });
    expect(r.fixtures.map((f) => [f.fixture, f.pass])).toEqual([["f-schema", false], ["g-content", true], ["h-budget", true], ["i-cancel", true]]);
    expect(checks(r, "f-schema")).toEqual({ result: true, journal: false, calls: true });
    expect(r.fixtures[0]!.journal.detail).toMatch(/result agentId wfc-a5 is not its start's wfc-a2/);
  });

  it("a runner that ignores req.modes fails g (resumed by chained key) and h (no budget)", async () => {
    const r = await wfcAccept(bent("no-modes", ({ modes: _m, ...req }) => req), { fixtures: ["g-content", "h-budget"] });
    expect(checks(r, "g-content")).toEqual({ result: false, journal: false, calls: false, resume: false });
    expect(r.fixtures[0]!.resume!.detail).toMatch(/run 2 dispatched 3 call\(s\) that run 1 completed .*by content/);
    expect(checks(r, "h-budget")).toEqual({ result: false, journal: false, calls: false });
  });

  it("a runner that ignores req.signal fails i on the cancel and on run 1's calls, and still resumes", async () => {
    const r = await wfcAccept(bent("no-signal", ({ signal: _s, ...req }) => req), { fixtures: ["i-cancel"] });
    expect(checks(r, "i-cancel")).toEqual({ result: true, journal: false, calls: false, resume: true, cancel: false });
    expect(r.fixtures[0]!.cancel!.detail).toMatch(/1 call\(s\) dispatched after the cancel \(first join\)/);
  });

  it("a runner that stops on the signal but reports completed fails the cancel check only", async () => {
    const r = await wfcAccept(bent("says-completed", (q) => q, (o) => ({ ...o, status: o.status === "cancelled" ? "completed" : o.status })), { fixtures: ["i-cancel"] });
    expect(checks(r, "i-cancel")).toEqual({ result: true, journal: true, calls: true, resume: true, cancel: false });
    expect(r.fixtures[0]!.cancel!.detail).toMatch(/run 1 settled completed, not cancelled/);
  });

  it("selects the sets: core (default) five, extended four, all nine", async () => {
    expect(EXTENDED_FIXTURES.map((f) => f.id)).toEqual(["f-schema", "g-content", "h-budget", "i-cancel"]);
    const r = await wfcAccept(referenceRunner, { set: "all" });
    expect(r.total).toBe(9);
    expect(r.passed).toBe(8);
  });
});
