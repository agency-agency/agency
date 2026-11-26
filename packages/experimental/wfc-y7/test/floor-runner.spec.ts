import { captureFixture, fixtureById, wfcAccept, type AcceptReport } from "@factory-floor/wfc-harness";
import { afterEach, describe, expect, it } from "vitest";
import { runner } from "./floor-runner.ts";

const passes = (r: AcceptReport) => Object.fromEntries(r.fixtures.map((f) => [f.fixture, f.pass]));

afterEach(() => {
  delete process.env.WFC_FLOOR_MODES;
});

describe("the production path (workflow-engine in the floor Source's shape) on the yardstick", () => {
  it("passes the core five and g, h, i; f fails on its journal only, the vendored interpreter's agentId per attempt", async () => {
    const r = await wfcAccept(runner, { set: "all" });
    expect(passes(r)).toEqual({
      "a-fanout": true, "b-pipeline": true, "c-dedup": true, "d-resume": true, "e-nested": true,
      "f-schema": false, "g-content": true, "h-budget": true, "i-cancel": true,
    });
    const f = r.fixtures.find((x) => x.fixture === "f-schema")!;
    expect([f.result.ok, f.journal.ok, f.calls.ok]).toEqual([true, false, true]);
    expect(f.journal.detail).toMatch(/is not its start's/);
  });

  it("cancels by disposing the run's fiber: run 1 settles cancelled, its journal frozen with step-s3 still open", async () => {
    const c = await captureFixture(runner, fixtureById("i-cancel"));
    const [r1, r2] = c.runs;
    expect(r1!.status).toBe("cancelled");
    expect(r1!.error).toBe("wfc harness: cancelled");
    expect(r1!.calls.map((x) => x.label)).toEqual(["brief", "step-s1", "step-s2", "step-s3"]);
    const lines = c.journal.slice(r1!.journal.from, r1!.journal.to).map((l) => JSON.parse(l) as { type: string; label?: string });
    // The park writes no `failed` line (the reference's Backend abort does): step-s3 is an open start, join never started.
    expect(lines.map((l) => (l.label ? `${l.type}:${l.label}` : l.type))).toEqual([
      "launched", "started:brief", "result", "started:step-s1", "started:step-s2", "started:step-s3", "result", "result",
    ]);
    expect(r2!.status).toBe("completed");
    expect(r2!.calls.map((x) => x.label)).toEqual(["step-s3", "join"]);
  });

  it("in the floor's fixed modes (content identity, replay) d's verdict failure is answered as null on resume", async () => {
    process.env.WFC_FLOOR_MODES = "1";
    const r = await wfcAccept(runner, { fixtures: ["d-resume", "g-content", "i-cancel"] });
    expect(passes(r)).toEqual({ "d-resume": false, "g-content": true, "i-cancel": true });
    expect(r.fixtures[0]!.result.detail).toBe("run 2: $.complete: false vs golden true");
  });
});
