import { Context } from "@deepseek-ai/cordis";
import { FakeBackend, fixtureById, loadScript, scoreTable, wfcAccept } from "@factory-floor/wfc-harness";
import { afterEach, describe, expect, it } from "vitest";
import { eventsFromJournal, fold, projectLine, type V3Event } from "../src/events.ts";
import { JournalProjection } from "../src/projection.ts";
import { WfcV3 } from "../src/service.ts";
import { runner } from "../src/wfc-runner.ts";

const RUN = "t-d";
const d = fixtureById("d-resume");
const source = loadScript(d).source;
const args = { goal: "ship the synthetic widget" };
const jsonl = (lines: readonly object[]) => lines.map((l) => `${JSON.stringify(l)}\n`).join("");

let root: Context | undefined;
afterEach(async () => {
  await root?.fiber.dispose();
  root = undefined;
});

/** A root with wfcV3, a journal projection of RUN and a recorder of every emitted event. */
async function boot(): Promise<{ ctx: Context; emitted: V3Event[]; lines: object[] }> {
  const ctx = new Context();
  root = ctx;
  await ctx.plugin(WfcV3);
  const lines: object[] = [];
  await ctx.plugin(JournalProjection, { run: RUN, sink: { append: (l) => lines.push(l) } });
  const emitted: V3Event[] = [];
  const keep = (e: V3Event) => emitted.push(e);
  ctx.on("wfc-v3/started", keep);
  ctx.on("wfc-v3/node-admit", keep);
  ctx.on("wfc-v3/node-result", keep);
  ctx.on("wfc-v3/node-failed", keep);
  ctx.on("wfc-v3/done", keep);
  return { ctx, emitted, lines };
}

const count = (events: readonly V3Event[], type: V3Event["type"]) => events.filter((e) => e.type === type).length;

describe("wfc-v3 event-sourced", () => {
  it("scores 5 of 5 on the wfc-harness fixtures", async () => {
    const report = await wfcAccept(runner);
    expect(report.passed, scoreTable(report)).toBe(5);
  });

  it("emits every event of a run on ctx, in the order of its log", async () => {
    const { ctx, emitted } = await boot();
    const out = await ctx.wfcV3.run(source, { run: RUN, backend: new FakeBackend({ failures: { "work-w3": { times: 1 } } }), args });
    expect(out.result).toMatchObject({ complete: false });
    const log = ctx.wfcV3.log(RUN);
    expect(emitted).toEqual(log);
    expect(log[0]!.type).toBe("run-started");
    expect(log.at(-1)!.type).toBe("run-done");
    expect([count(log, "node-admit"), count(log, "node-result"), count(log, "node-failed")]).toEqual([5, 4, 1]);
    const w3 = log.find((e) => e.type === "node-admit" && e.label === "work-w3");
    expect(log.find((e) => e.type === "node-failed")).toMatchObject({ key: w3 && "key" in w3 ? w3.key : "missing" });
  });

  it("writes the journal as a pure projection that inverts back to the same state", async () => {
    const { ctx, lines } = await boot();
    await ctx.wfcV3.run(source, { run: RUN, backend: new FakeBackend({ failures: { "work-w3": { times: 1 } } }), args });
    const log = ctx.wfcV3.log(RUN);
    expect(log.map(projectLine).filter((l) => l !== undefined)).toEqual(lines);
    const back = fold(eventsFromJournal(jsonl(lines), RUN));
    const state = fold(log);
    expect(back.results).toEqual(state.results);
    expect(back.started).toEqual(state.started);
    expect(back.failed).toEqual(state.failed);
  });

  it("resumes by replaying the run's events, not a file", async () => {
    const { ctx } = await boot();
    const backend = new FakeBackend({ failures: { "work-w3": { times: 1 } } });
    await ctx.wfcV3.run(source, { run: RUN, backend, args });
    const first = ctx.wfcV3.log(RUN);
    const before = backend.calls.length;
    const out = await ctx.wfcV3.run(source, { run: RUN, backend, args, replay: first });
    expect(out.status).toBe("completed");
    expect(out.result).toMatchObject({ complete: true });
    expect(backend.calls.slice(before).map((c) => c.label).sort()).toEqual(["merge", "work-w3"]);
    const second = ctx.wfcV3.log(RUN).slice(first.length);
    expect(second[0]).toEqual({ type: "run-started", run: RUN, resumed: true });
    const admitted = second.flatMap((e) => (e.type === "node-admit" ? [e.label] : []));
    expect(admitted.sort()).toEqual(["merge", "work-w3"]);
  });
});
