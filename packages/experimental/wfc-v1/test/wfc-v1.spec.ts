/** V1, nodes as plugins: the harness score, the fiber tree of a fan-out, and cancellation by disposing the run. */
import { FakeBackend, fixtureById, loadGolden, loadScript, scoreTable, wfcAccept } from "@factory-floor/wfc-harness";
import { describe, expect, it } from "vitest";
import { run, start } from "../src/host.ts";
import { runner } from "../src/wfc-runner.ts";

const fanout = loadScript(fixtureById("a-fanout"));
const ARGS = { change: "wfc-change-17" };
const turn = () => new Promise<void>((resolve) => setImmediate(resolve));

describe("wfc-v1", () => {
  it("scores 5 of 5 on the harness", async () => {
    const report = await wfcAccept(runner);
    expect(report.passed, scoreTable(report)).toBe(5);
  });

  it("runs a fan-out as one run fiber, a group fiber per item and an agent fiber per call", async () => {
    const nodes: string[] = [];
    const out = await run(fanout.source, { backend: new FakeBackend(), args: ARGS, scriptPath: fanout.path, onNode: (kind, path) => nodes.push(`${kind}:${path}`) });
    expect(out.status).toBe("completed");
    expect(nodes.sort()).toEqual([
      "agent:/1:0#1", "agent:/1:1#2", "agent:/1:2#3", "agent:/1:3#4",
      "group:/1:0", "group:/1:1", "group:/1:2", "group:/1:3",
      "run:",
    ]);
  });

  it("cancels a run when its fiber is disposed, and a resume re-runs the calls that were in flight", async () => {
    const slow = { "review-parser": 200, "review-scheduler": 200, "review-storage": 200, "review-cli": 200 };
    const lines: Record<string, unknown>[] = [];
    const journal = { append: (line: object) => void lines.push(line as Record<string, unknown>) };
    const r = start(fanout.source, { backend: new FakeBackend({ turns: slow }), args: ARGS, scriptPath: fanout.path, journal });
    for (let i = 0; i < 100 && lines.filter((l) => l.type === "started").length < 4; i++) await turn();
    await r.fiber.dispose();
    const out = await r.done;
    expect(out.status).toBe("failed");
    expect(out.error).toContain("run disposed");
    expect(lines.map((l) => l.type)).toEqual(["launched", "started", "started", "started", "started"]);

    const resumed = await run(fanout.source, {
      backend: new FakeBackend(),
      args: ARGS,
      scriptPath: fanout.path,
      journal,
      resumeFrom: lines.map((l) => `${JSON.stringify(l)}\n`).join(""),
    });
    expect(resumed.status).toBe("completed");
    expect(resumed.result).toEqual(loadGolden("a-fanout").golden.runs[0]!.result);
    const after = lines.slice(5).map((l) => l.type);
    expect(after.filter((t) => t === "resumed")).toHaveLength(1);
    expect(after.filter((t) => t === "started")).toHaveLength(4);
    expect(after.filter((t) => t === "result")).toHaveLength(4);
  });
});
