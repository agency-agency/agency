/**
 * The harness's entry to Y7: a fresh root Context per run holding Y7's `WorkflowEngine`, with the interpreter provider
 * over the harness's backend, journal and resume text. The run goes through `ctx.workflowEngine.start()` like any
 * other caller's would.
 */
import { Context } from "@deepseek-ai/cordis";
import type { VariantRunner, WfcRunOutcome, WfcRunRequest } from "@factory-floor/wfc-harness";
import { extractMeta, parseJournal, type RunResult } from "@factory-floor/workflow";
import { WorkflowEngine, type WorkflowMeta } from "@factory-floor/workflow-cordis";
import { interpreterProvider } from "./provider.ts";

export const CONCURRENCY = 8;

/** The engine's meta for a script, from the interpreter's own parse of it (the provider does not re-check it). */
export function engineMeta(script: string): WorkflowMeta {
  const { meta } = extractMeta(script);
  return {
    name: meta.name,
    description: meta.description,
    ...(meta.phases !== undefined && {
      phases: meta.phases.map((p) => ({ title: p.title, ...(p.detail !== undefined && { detail: p.detail }) })),
    }),
  };
}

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
