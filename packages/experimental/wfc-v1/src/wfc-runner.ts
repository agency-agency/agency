/** The harness's view of V1: one run per request, on a fresh root Context. */
import type { VariantRunner } from "@factory-floor/wfc-harness";
import { run } from "./host.ts";

export const runner: VariantRunner = {
  name: "wfc-v1 nodes-as-plugins",
  run: (req) =>
    run(req.script, {
      backend: req.backend,
      args: req.args,
      scriptPath: req.scriptPath,
      journal: req.journal,
      resolveWorkflow: req.resolveWorkflow,
      newAgentId: req.newAgentId,
      ...(req.resumeFrom !== undefined && { resumeFrom: req.resumeFrom }),
    }),
};
