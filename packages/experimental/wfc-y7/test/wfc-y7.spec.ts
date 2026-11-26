import { Context } from "@deepseek-ai/cordis";
import { FakeBackend, fixtureById, loadScript, resolveFixtureWorkflow, scoreTable, wfcAccept } from "@factory-floor/wfc-harness";
import { parseJournal, type Backend, type JournalEvent, type RunResult } from "@factory-floor/workflow";
import { WorkflowEngine, type WorkflowAgentEndInfo, type WorkflowResultInfo } from "@factory-floor/workflow-cordis";
import { afterEach, describe, expect, it } from "vitest";
import { ABORTED, interpreterProvider } from "../src/provider.ts";
import { engineMeta, runner } from "../src/wfc-runner.ts";

let root: Context | undefined;
afterEach(async () => {
  await root?.fiber.dispose();
  root = undefined;
});

interface Seen {
  starts: number;
  agentStarts: string[];
  agentEnds: WorkflowAgentEndInfo[];
  ends: WorkflowResultInfo[];
}

/** An engine with the interpreter provider over `backend`; journal lines go to `lines`. */
async function boot(backend: Backend, lines: JournalEvent[], resumeFrom?: string) {
  await root?.fiber.dispose();
  const ctx = new Context();
  await ctx.plugin(WorkflowEngine);
  const seen: Seen = { starts: 0, agentStarts: [], agentEnds: [], ends: [] };
  ctx.on("workflow/start", () => void seen.starts++);
  ctx.on("workflow/agent-start", (_info, agent) => void seen.agentStarts.push(agent.label));
  ctx.on("workflow/agent-end", (_info, end) => void seen.agentEnds.push(end));
  ctx.on("workflow/end", (_info, end) => void seen.ends.push(end));
  const finished: RunResult[] = [];
  ctx.workflowEngine.registerProvider(
    interpreterProvider({
      backend,
      journal: () => ({ append: (line) => void lines.push(line) }),
      resumeFrom: () => (resumeFrom === undefined ? undefined : parseJournal(resumeFrom)),
      run: { concurrency: 8, resolveWorkflow: (ref) => resolveFixtureWorkflow(ref) },
      finished: (_request, r) => void finished.push(r),
    }),
    ctx,
  );
  root = ctx;
  return { ctx, seen, finished };
}

const fixture = (id: string) => {
  const spec = fixtureById(id);
  const { source } = loadScript(spec);
  return { spec, source, start: { script: source, meta: engineMeta(source), args: spec.args, parent: {} } };
};
const text = (lines: readonly JournalEvent[]) => lines.map((l) => `${JSON.stringify(l)}\n`).join("");

describe("wfc-y7: the vendored interpreter as Y7's WorkflowProvider", () => {
  it("scores 5 of 5 on the wfc-harness fixtures", async () => {
    const report = await wfcAccept(runner);
    expect(report.passed, scoreTable(report)).toBe(5);
  });

  it("maps a fan-out onto one agent-start and one agent-end per call, under the engine's run id", async () => {
    const { start } = fixture("a-fanout");
    const { ctx, seen, finished } = await boot(new FakeBackend(), []);
    const run = ctx.workflowEngine.start(start);
    const r = await run.result;
    expect(r.stopReason).toBe("completed");
    expect(r.agentsStarted).toBe(4);
    expect(seen.starts).toBe(1);
    expect(seen.agentStarts).toHaveLength(4);
    expect(seen.agentEnds.map((e) => e.outcome)).toEqual(["ok", "ok", "ok", "ok"]);
    expect(seen.ends).toEqual([{ stopReason: "completed", agentsStarted: 4 }]);
    expect(finished[0]?.runId).toBe(run.id);
  });

  it("reports a failed call as a failed agent-end, and a resume starts only the calls it does not serve", async () => {
    const { spec, start } = fixture("d-resume");
    const fake = new FakeBackend(spec.backend);
    const lines: JournalEvent[] = [];
    const first = await boot(fake, lines);
    await first.ctx.workflowEngine.start(start).result;
    expect(first.seen.agentEnds.filter((e) => e.outcome === "failed").map((e) => e.label)).toEqual(["work-w3"]);

    const second = await boot(fake, lines, text(lines));
    const r = await second.ctx.workflowEngine.start(start).result;
    expect(r.stopReason).toBe("completed");
    expect(second.seen.agentStarts.sort()).toEqual(["merge", "work-w3"]);
    expect(lines.filter((l) => l.type === "launched")).toHaveLength(1);
  });

  it("cancels a run at the Backend, and a resume runs the aborted calls again", async () => {
    const { start } = fixture("a-fanout");
    const hang: Backend = { name: "hang", run: () => new Promise(() => {}) };
    const lines: JournalEvent[] = [];
    const first = await boot(hang, lines);
    const allStarted = new Promise<void>((resolve) => {
      let n = 0;
      first.ctx.on("workflow/agent-start", () => {
        if (++n === 4) resolve();
      });
    });
    const run = first.ctx.workflowEngine.start(start);
    await allStarted;
    run.cancel("stop");
    const r = await run.result;
    expect(r).toMatchObject({ stopReason: "cancelled", errorCode: "CANCELLED", value: null });
    expect(first.seen.agentEnds.map((e) => e.outcome)).toEqual(["failed", "failed", "failed", "failed"]);
    const failed = lines.filter((l) => l.type === "failed");
    expect(failed).toHaveLength(4);
    expect(failed.every((l) => "error" in l && String(l.error).startsWith(`${ABORTED}: stop`))).toBe(true);

    const fresh = await boot(new FakeBackend(), []);
    const expected = await fresh.ctx.workflowEngine.start(start).result;
    const second = await boot(new FakeBackend(), lines, text(lines));
    const resumed = await second.ctx.workflowEngine.start(start).result;
    expect(second.seen.agentStarts).toHaveLength(4);
    expect(resumed).toEqual(expected);
  });
});
