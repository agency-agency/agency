/**
 * The reference runner: the vendored interpreter (`@factory-floor/workflow`) as a `VariantRunner`, used as it is.
 * Its runs over the fixtures are the goldens. Concurrency 8 (above any fixture's width of 4, so nothing queues), the
 * default "chain" cache identity and "retry" resume, cache hits not copied into the journal: Claude Code's
 * behaviour when a run resumes into its own journal file. An extended fixture's modes (`req.modes`) are passed to the
 * interpreter as they are.
 *
 * Cancellation: the interpreter takes no signal, so the runner cancels at the Backend, as the floor's Ticket backend
 * and `wfc-y7` do: once `req.signal` aborts, every call in flight or not yet dispatched answers `aborted: <reason>`
 * without reaching the fake backend, the script runs to its end on nulls, and the run reports `cancelled`.
 */
import { parseJournal, runWorkflow, type AgentCall, type AgentOutcome, type Backend } from "@factory-floor/workflow";
import type { VariantRunner, WfcRunRequest, WfcRunOutcome } from "./types.ts";

export const REFERENCE_CONCURRENCY = 8;

/** A Backend whose calls answer `{ error: "aborted: …" }` once `signal` aborts, those in flight included. */
export function abortableBackend(backend: Backend, signal: AbortSignal | undefined): Backend {
  if (signal === undefined) return backend;
  const aborted = (): AgentOutcome => ({ error: `aborted: ${String(signal.reason ?? "cancelled")}` });
  const onAbort = new Promise<AgentOutcome>((resolve) => {
    signal.addEventListener("abort", () => resolve(aborted()), { once: true });
  });
  return {
    name: backend.name,
    run: (call: AgentCall) => (signal.aborted ? Promise.resolve(aborted()) : Promise.race([backend.run({ ...call, signal }), onAbort])),
  };
}

export const referenceRunner: VariantRunner = {
  name: "reference (@factory-floor/workflow)",
  async run(req: WfcRunRequest): Promise<WfcRunOutcome> {
    const backend: Backend = abortableBackend({ name: req.backend.name, run: (call: AgentCall) => req.backend.run(call) }, req.signal);
    const r = await runWorkflow(req.script, {
      backend,
      args: req.args,
      concurrency: REFERENCE_CONCURRENCY,
      journal: { append: (ev) => req.journal.append(ev) },
      ...(req.resumeFrom !== undefined && { resumeFrom: parseJournal(req.resumeFrom) }),
      scriptPath: req.scriptPath,
      resolveWorkflow: (ref) => req.resolveWorkflow(ref),
      newAgentId: req.newAgentId,
      runId: `wfc_${req.fixture}`,
      ...(req.modes?.cacheIdentity !== undefined && { cacheIdentity: req.modes.cacheIdentity }),
      ...(req.modes?.resumeFailures !== undefined && { resumeFailures: req.modes.resumeFailures }),
      ...(req.modes?.budgetTotal !== undefined && { budgetTotal: req.modes.budgetTotal }),
    });
    return {
      status: req.signal?.aborted === true ? "cancelled" : r.status,
      result: r.result,
      error: req.signal?.aborted === true ? `cancelled: ${String(req.signal.reason)}` : r.error,
      logs: r.logs,
      invocations: r.calls.map((c) => ({ key: c.key, label: c.label, state: c.state })),
    };
  },
};
