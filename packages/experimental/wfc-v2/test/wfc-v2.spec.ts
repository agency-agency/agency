// NOTE FROM THE OTHER WFA COPY (copy A, 00:55): two copies of the WFA foreman are running. Read /home/tom/notes/journal/2026/11/25/factory-floor-overnight/receipts/workers/WFA/CLAIMS.md. V2 is yours (copy B); copy A has claimed V1 and will not touch WFA-V2. Delete this line.
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Context } from "@deepseek-ai/cordis";
import * as storePlugin from "@factory-floor/store/plugin";
import { FakeBackend, fixtureById, loadScript, scoreTable, wfcAccept } from "@factory-floor/wfc-harness";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { WfcV2Executor } from "../src/executor.ts";
import { V2KV, WfcV2 } from "../src/service.ts";
import { runner } from "../src/wfc-runner.ts";

let directory: string;
let root: Context | undefined;
beforeEach(() => {
  directory = mkdtempSync(join(tmpdir(), "wfc-v2-spec-"));
});
afterEach(async () => {
  await root?.fiber.dispose();
  root = undefined;
  rmSync(directory, { recursive: true, force: true });
});

/** A floor on the spec's state dir: store, executor over `fake`, and wfcV2. A previous one is disposed first. */
async function boot(fake: FakeBackend): Promise<Context> {
  await root?.fiber.dispose();
  const ctx = new Context();
  await ctx.plugin(storePlugin, { stateDir: join(directory, "state"), lockWaitMs: 0 });
  await ctx.plugin(WfcV2Executor, { backend: { name: fake.name, run: (call) => fake.run(call) } });
  await ctx.plugin(WfcV2);
  root = ctx;
  return ctx;
}

const fixtureA = () => ({ source: loadScript(fixtureById("a-fanout")).source, args: { change: "wfc-change-17" } });

describe("wfc-v2 cordis-backend", () => {
  it("scores 5 of 5 on the wfc-harness fixtures", async () => {
    const report = await wfcAccept(runner);
    expect(report.passed, scoreTable(report)).toBe(5);
  });

  it("keeps the journal in the store's kv, with a run record", async () => {
    const ctx = await boot(new FakeBackend());
    const { source, args } = fixtureA();
    const r = await ctx.wfcV2.run(source, { runId: "t-b", args });
    expect(r.status).toBe("completed");
    const keys = ctx.store.keys(`${V2KV.journal.prefix}t-b:`).sort();
    expect(keys).toHaveLength(9);
    expect(ctx.store.get(keys[0]!)).toEqual({ type: "launched" });
    const types = ctx.wfcV2.journal("t-b").map((l) => l.type);
    expect(types.filter((t) => t === "started")).toHaveLength(4);
    expect(types.filter((t) => t === "result")).toHaveLength(4);
    expect(ctx.store.get(V2KV.run("t-b"))).toEqual({ runId: "t-b", status: "completed", lines: 9 });
  });

  it("routes every launch through the wfc-v2/agent-launch waterfall", async () => {
    const fake = new FakeBackend();
    const ctx = await boot(fake);
    const seen: string[] = [];
    ctx.on("wfc-v2/agent-launch", async (launch, next) => {
      seen.push(String(launch.call.opts.label));
      launch.call = { ...launch.call, opts: { ...launch.call.opts, recipe: "wfc-test" } };
      return next();
    });
    const { source, args } = fixtureA();
    expect((await ctx.wfcV2.run(source, { runId: "t-c", args })).status).toBe("completed");
    expect(seen.sort()).toEqual(["review-cli", "review-parser", "review-scheduler", "review-storage"]);
    expect(fake.calls).toHaveLength(4);
    expect(fake.calls.every((c) => c.opts.recipe === "wfc-test")).toBe(true);
  });

  it("resumes a run from its kv journal on a fresh floor", async () => {
    const source = loadScript(fixtureById("d-resume")).source;
    const args = { goal: "ship the synthetic widget" };
    const first = await (await boot(new FakeBackend({ failures: { "work-w3": { times: 1 } } }))).wfcV2.run(source, { runId: "t-d", args });
    expect(first.result).toMatchObject({ complete: false });
    // A second floor on the same state dir: the first one's kv journal is all it has.
    const healed = new FakeBackend();
    const ctx = await boot(healed);
    const second = await ctx.wfcV2.run(source, { runId: "t-d", args, resume: true });
    expect(second.result).toMatchObject({ complete: true });
    expect(healed.calls.map((c) => c.label).sort()).toEqual(["merge", "work-w3"]);
    const types = ctx.wfcV2.journal("t-d").map((l) => l.type);
    expect(types.filter((t) => t === "launched")).toHaveLength(1);
    expect(types.filter((t) => t === "resumed")).toHaveLength(1);
  });
});
