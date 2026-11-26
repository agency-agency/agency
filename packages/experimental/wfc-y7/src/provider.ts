/**
 * The vendored interpreter (`runWorkflow` from `@factory-floor/workflow`, unchanged) as a `WorkflowProvider` of P3's
 * Y7 seam (`WorkflowEngine` in `@factory-floor/workflow-cordis`). Nothing is copied from either package.
 *
 * It settles, by running code, the points Y7's FINDINGS.md left as inference:
 * - The run id: the interpreter runs under the engine's `request.id`, so events and journal name one run.
 * - Resume: the resume input stays inside the provider (`resumeFrom(request)`), as the floor's Workflow Source keeps
 *   it in the store. `WorkflowStartRequest` is not widened.
 * - Events: the interpreter's `EventSink` is mapped onto `workflow/*`. One `agent-start` per logical `agent()` call (its
 *   first attempt), one `agent-end` when it settles. A resume hit, a replayed failure or a budget refusal starts no
 *   agent and emits neither. `run_start`/`run_end` are dropped: the engine owns `workflow/start` and `workflow/end`.
 * - Cancellation: the interpreter takes no signal, so `cancel()` aborts at the Backend. Every call in flight or not yet
 *   dispatched answers `{ error: "aborted: <reason>" }`. The script runs to its end on nulls, and the journal closes
 *   every open start with a `failed` line that the interpreter's `retryableFailure` retries on a resume.
 * - `terminal` and `assignment` are not known to the interpreter. They are empty here; the floor's executor binds them.
 */
import {
  runWorkflow,
  type AgentCall,
  type AgentOutcome,
  type Backend,
  type EventSink,
  type JournalSink,
  type LoadedJournal,
  type RunEvent,
  type RunOptions,
  type RunResult,
} from "@factory-floor/workflow";
import type {
  WorkflowAgentInfo,
  WorkflowEmit,
  WorkflowProvider,
  WorkflowRunInfo,
  WorkflowStartRequest,
} from "@factory-floor/workflow-cordis";

type Request = WorkflowStartRequest & { id: string };

/** The interpreter options the provider fixes for every run; the per-run ones come from the request. */
export type FixedRunOptions = Omit<RunOptions, "backend" | "journal" | "resumeFrom" | "events" | "runId" | "args">;

export interface InterpreterProviderOptions {
  readonly name?: string;
  readonly backend: Backend;
  /** Where a run's journal lines go. No journal when absent. */
  readonly journal?: (request: Request) => JournalSink | undefined;
  /** The journal a run resumes from, if any. */
  readonly resumeFrom?: (request: Request) => LoadedJournal | undefined;
  readonly run?: FixedRunOptions;
  /** Every finished run's full `RunResult` (calls, logs, record), which the engine's result does not carry. */
  readonly finished?: (request: Request, result: RunResult) => void;
}

export const ABORTED = "aborted";

/** The interpreter's run events as `workflow/*` events on the engine. */
export function engineSink(info: WorkflowRunInfo, emit: WorkflowEmit): EventSink {
  const queued = new Map<number, { label: string | undefined; phase: string | undefined }>();
  const open = new Map<number, WorkflowAgentInfo>();
  return {
    emit(ev: RunEvent): void {
      switch (ev.type) {
        case "phase":
          emit("workflow/phase", info, ev.title);
          return;
        case "log":
          emit("workflow/log", info, ev.message);
          return;
        case "agent_queued":
          queued.set(ev.index, { label: ev.label, phase: ev.phase });
          return;
        case "agent_started": {
          if (open.has(ev.index)) return;
          const q = queued.get(ev.index);
          const agent: WorkflowAgentInfo = {
            seq: ev.index,
            label: q?.label ?? `#${ev.index}`,
            ...(q?.phase !== undefined && { phase: q.phase }),
            terminal: "",
            assignment: "",
          };
          open.set(ev.index, agent);
          emit("workflow/agent-start", info, agent);
          return;
        }
        case "agent_done": {
          const agent = open.get(ev.index);
          if (agent === undefined) return;
          open.delete(ev.index);
          queued.delete(ev.index);
          emit("workflow/agent-end", info, { ...agent, outcome: ev.state === "done" ? "ok" : "failed" });
          return;
        }
        default:
          return;
      }
    },
  };
}

/** A Backend that answers `{ error: "aborted: …" }` to every call once `signal` aborts, those in flight included. */
function abortable(backend: Backend, signal: AbortSignal): Backend {
  const abortedOutcome = (): AgentOutcome => ({ error: `${ABORTED}: ${String(signal.reason ?? "cancelled")}` });
  const onAbort = new Promise<AgentOutcome>((resolve) => {
    signal.addEventListener("abort", () => resolve(abortedOutcome()), { once: true });
  });
  return {
    name: backend.name,
    run: (call: AgentCall): Promise<AgentOutcome> =>
      signal.aborted ? Promise.resolve(abortedOutcome()) : Promise.race([backend.run({ ...call, signal }), onAbort]),
  };
}

export function interpreterProvider(options: InterpreterProviderOptions): WorkflowProvider {
  return {
    name: options.name ?? "vendored-interpreter",
    start(request, emit) {
      const controller = new AbortController();
      const info: WorkflowRunInfo = { id: request.id, meta: request.meta };
      const journal = options.journal?.(request);
      const resumeFrom = options.resumeFrom?.(request);
      const result = runWorkflow(request.script, {
        ...options.run,
        backend: abortable(options.backend, controller.signal),
        runId: request.id,
        events: engineSink(info, emit),
        ...(request.args !== undefined && { args: request.args }),
        ...(request.maxTotalAgents !== undefined && { maxAgents: request.maxTotalAgents }),
        ...(journal !== undefined && { journal }),
        ...(resumeFrom !== undefined && { resumeFrom }),
      }).then((r) => {
        options.finished?.(request, r);
        return {
          value: r.result,
          stopReason: r.status === "completed" ? ("completed" as const) : ("error" as const),
          ...(r.error !== undefined && { error: r.error }),
          ...(r.status === "failed" && { errorCode: "RUN_FAILED" as const }),
        };
      });
      return { result, cancel: (reason?: string) => controller.abort(reason ?? "cancelled") };
    },
  };
}
