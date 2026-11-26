/**
 * The harness's entry to Y7: a fresh root Context per run holding Y7's `WorkflowEngine`, with the interpreter provider
 * over the harness's backend, journal and resume text. The run goes through `ctx.workflowEngine.start()` like any
 * other caller's would.
 */
import { Context } from "@deepseek-ai/cordis";
import type { VariantRunner, WfcRunOutcome, WfcRunRequest } from "@factory-floor/wfc-harness";
import { parseJournal, type RunResult } from "@factory-floor/workflow";
import { engineMeta, WorkflowEngine } from "@factory-floor/workflow-engine";
import { interpreterProvider } from "./provider.ts";

export const CONCURRENCY = 8;

export const runner: VariantRunner = {
  name: "wfc-y7 workflow-cordis engine + vendored interpreter",
  async run(req: WfcRunRequest): Promise<WfcRunOutcome> {
    const root = new Context();
    try {
      await root.plugin(WorkflowEngine);
      let full: RunResult | undefined;
      root.workflowEngine.registerProvider(
        interpreterProvider({
          backend: { name: req.backend.name, run: (call) => req.backend.run(call) },
          journal: () => ({ append: (line) => req.journal.append(line) }),
          resumeFrom: () => (req.resumeFrom === undefined ? undefined : parseJournal(req.resumeFrom)),
          run: {
            concurrency: CONCURRENCY,
            scriptPath: req.scriptPath,
            resolveWorkflow: (ref) => req.resolveWorkflow(ref),
            newAgentId: req.newAgentId,
          },
          finished: (_request, r) => {
            full = r;
          },
        }),
        root,
      );
      const run = root.workflowEngine.start({ script: req.script, meta: engineMeta(req.script), args: req.args, parent: {} });
      const r = await run.result;
      run.dispose();
      return {
        status: r.stopReason === "completed" ? "completed" : "failed",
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
