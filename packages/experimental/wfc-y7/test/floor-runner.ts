/**
 * The production path on the yardstick: `@factory-floor/workflow-engine`, unchanged, run the way the floor's Workflow
 * Source runs it (`packages/floor/src/sources/workflow-runs.ts`, WK). Score it with
 *   packages/experimental/wfc-harness/scripts/wfc-accept packages/experimental/wfc-y7 --runner packages/experimental/wfc-y7/test/floor-runner.ts --all
 *
 * Taken from the Source, in shape (its pieces are private to that class, so the shape is restated here, not imported):
 * - the `workflowEngine` service plugged on a Context, and the provider registered on it under that Context;
 * - the provider runs `runWorkflow` with `engineSink` as its events, under the engine's run id, the resume input inside it;
 * - each run has a Cordis fiber (the Source's `RunFiber`: an effect whose cleanup cancels the run); `req.signal` disposes
 *   it, as `workflow.abort` and the Source's unload do;
 * - a cancel parks: calls in flight never answer and calls to come are never sent (the Ticket backend's park), the journal
 *   takes no line once the run's signal aborts (`KvJournal` refuses them), and the provider's result races the park, so the
 *   engine settles `cancelled` at once while the parked interpreter writes nothing more.
 * The harness's, in place of the floor's: the fake backend for the `TicketBackend`, the harness journal sink for `KvJournal`,
 * and the fixture's modes. The Source fixes `cacheIdentity: "content"` and `resumeFailures: "replay"`; set
 * `WFC_FLOOR_MODES=1` to run every fixture in those fixed modes. A token budget (`budgetTotal`) goes on the engine's start
 * request, and the provider hands the request's value to the interpreter, as the Source does since L2.
 */
import { Context } from "@deepseek-ai/cordis";
import type { VariantRunner, WfcRunModes, WfcRunOutcome, WfcRunRequest } from "@factory-floor/wfc-harness";
import { parseJournal, runWorkflow, type AgentOutcome, type Backend, type RunResult } from "@factory-floor/workflow";
import { engineMeta, engineSink, WorkflowEngine, type WorkflowProvider } from "@factory-floor/workflow-engine";

export const CONCURRENCY = 8;
/** Why a cancelled run stopped, when its signal gave no reason (the Source's `PARKED`). */
export const PARKED = "parked: the run's fiber was disposed; it resumes from its journal at the next start";
/** The modes the floor's Workflow Source runs every run in. */
export const FLOOR_MODES: WfcRunModes = { cacheIdentity: "content", resumeFailures: "replay" };

type ProviderResult = Awaited<ReturnType<WorkflowProvider["start"]>["result"]>;

/** The Source's `RunFiber`: it holds nothing but the run's cancellation, which its effect's cleanup runs. */
const RunFiber = {
  name: "workflow-run",
  apply(ctx: Context, config: { run: string; disposed: () => void }): void {
    ctx.effect(() => config.disposed, `workflow run ${config.run}`);
  },
};

/** A Backend that parks once `signal` aborts: a call in flight never answers, and a later call is never sent. */
function parking(backend: Backend, signal: AbortSignal): Backend {
  return {
    name: backend.name,
    run: (call) =>
      new Promise<AgentOutcome>((resolve) => {
        if (signal.aborted) return;
        void backend.run({ ...call, signal }).then((outcome) => {
          if (!signal.aborted) resolve(outcome);
        });
      }),
  };
}

const modesOf = (req: WfcRunRequest): WfcRunModes => (process.env.WFC_FLOOR_MODES === "1" ? { ...req.modes, ...FLOOR_MODES } : req.modes ?? {});

export const runner: VariantRunner = {
  name: `production path: workflow-engine + the floor Source's provider shape${process.env.WFC_FLOOR_MODES === "1" ? " (floor modes)" : ""}`,
  async run(req: WfcRunRequest): Promise<WfcRunOutcome> {
    const root = new Context();
    try {
      await root.plugin(WorkflowEngine);
      const modes = modesOf(req);
      let full: RunResult | undefined;
      const provider: WorkflowProvider = {
        name: "workflow",
        start(request, emit) {
          const own = new AbortController();
          const signal = own.signal;
          const parkedResult = (): ProviderResult => ({
            value: null,
            stopReason: "cancelled",
            errorCode: "CANCELLED",
            error: typeof signal.reason === "string" ? signal.reason : PARKED,
          });
          const parked = new Promise<ProviderResult>((resolve) => {
            signal.addEventListener("abort", () => resolve(parkedResult()), { once: true });
          });
          const ended = runWorkflow(request.script, {
            backend: parking({ name: req.backend.name, run: (call) => req.backend.run(call) }, signal),
            runId: request.id,
            journal: { append: (line) => (signal.aborted ? undefined : req.journal.append(line)) },
            ...(req.resumeFrom !== undefined && { resumeFrom: parseJournal(req.resumeFrom) }),
            events: engineSink({ id: request.id, meta: request.meta }, emit),
            ...(request.args !== undefined && { args: request.args }),
            ...(request.maxTotalAgents !== undefined && { maxAgents: request.maxTotalAgents }),
            ...(modes.cacheIdentity !== undefined && { cacheIdentity: modes.cacheIdentity }),
            ...(modes.resumeFailures !== undefined && { resumeFailures: modes.resumeFailures }),
            ...(request.budgetTotal !== undefined && { budgetTotal: request.budgetTotal }),
            concurrency: CONCURRENCY,
            scriptPath: req.scriptPath,
            resolveWorkflow: (ref) => req.resolveWorkflow(ref),
            newAgentId: req.newAgentId,
          }).then((r): ProviderResult => {
            full = r;
            if (signal.aborted) return parkedResult();
            return r.status === "completed"
              ? { value: r.result ?? null, stopReason: "completed" }
              : { value: r.result ?? null, stopReason: "error", errorCode: "RUN_FAILED", ...(r.error !== undefined && { error: r.error }) };
          });
          return { result: Promise.race([ended, parked]), cancel: (reason) => own.abort(reason ?? PARKED) };
        },
      };
      root.workflowEngine.registerProvider(provider, root);
      const id = `wfc_${req.fixture}`;
      const reason = () => (req.signal?.reason === undefined ? PARKED : String(req.signal.reason));
      let handle: ReturnType<WorkflowEngine["start"]> | undefined;
      const fiber = root.plugin(RunFiber, { run: id, disposed: () => handle?.cancel(reason()) });
      handle = root.workflowEngine.start({ id, script: req.script, meta: engineMeta(req.script), args: req.args, parent: {},
        ...(modes.budgetTotal !== undefined && { budgetTotal: modes.budgetTotal }) });
      const run = handle;
      // A fiber disposed before its apply ran has no cleanup to run, so the cancel also follows the disposal, as in the Source.
      const onAbort = () => void Promise.resolve(fiber.dispose()).then(() => run.cancel(reason()));
      req.signal?.addEventListener("abort", onAbort, { once: true });
      if (req.signal?.aborted === true) onAbort();
      const r = await run.result;
      req.signal?.removeEventListener("abort", onAbort);
      run.dispose();
      return {
        status: r.stopReason === "completed" ? "completed" : r.stopReason === "cancelled" ? "cancelled" : "failed",
        result: r.value,
        error: r.error,
        ...(full !== undefined && {
          logs: full.logs,
          invocations: full.calls.map((c) => ({ key: c.key, label: c.label, state: c.state })),
        }),
      };
    } finally {
      await root.fiber.dispose();
    }
  },
};
