/**
 * The reference runner: the vendored interpreter (`@factory-floor/workflow`) as a `VariantRunner`, used as it is.
 * Its runs over the fixtures are the goldens. Concurrency 8 (above any fixture's width of 4, so nothing queues), the
 * default "chain" cache identity and "retry" resume, cache hits not copied into the journal: Claude Code's
 * behaviour when a run resumes into its own journal file.
 */
import { parseJournal, runWorkflow, type AgentCall, type Backend } from "@factory-floor/workflow";
import type { VariantRunner, WfcRunRequest, WfcRunOutcome } from "./types.ts";

export const REFERENCE_CONCURRENCY = 8;

export const referenceRunner: VariantRunner = {
  name: "reference (@factory-floor/workflow)",
  async run(req: WfcRunRequest): Promise<WfcRunOutcome> {
    const backend: Backend = { name: req.backend.name, run: (call: AgentCall) => req.backend.run(call) };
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
    });
    return {
      status: r.status,
      result: r.result,
      error: r.error,
      logs: r.logs,
      invocations: r.calls.map((c) => ({ key: c.key, label: c.label, state: c.state })),
    };
  },
};
