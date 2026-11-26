/**
 * The harness's entry to V2: a fresh root Context per run with the store (a temp state dir), the executor (over the
 * harness's backend) and `wfcV2`. A resume seeds the run's kv journal from the harness's journal text first, so the
 * service resumes from the kv, as a floor would after a restart.
 */
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Context } from "@deepseek-ai/cordis";
import * as storePlugin from "@factory-floor/store/plugin";
import type { VariantRunner, WfcRunOutcome, WfcRunRequest } from "@factory-floor/wfc-harness";
import type { Backend, JournalEvent } from "@factory-floor/workflow";
import { WfcV2Executor } from "./executor.ts";
import { seqOf, V2KV, WfcV2 } from "./service.ts";

export const runner: VariantRunner = {
  name: "wfc-v2 cordis-backend",
  async run(req: WfcRunRequest): Promise<WfcRunOutcome> {
    const stateDir = mkdtempSync(join(tmpdir(), "wfc-v2-"));
    const root = new Context();
    try {
      await root.plugin(storePlugin, { stateDir: join(stateDir, "state"), lockWaitMs: 0 });
      const backend: Backend = { name: req.backend.name, run: (call) => req.backend.run(call) };
      await root.plugin(WfcV2Executor, { backend });
      await root.plugin(WfcV2);
      const runId = `wfc_${req.fixture}`;
      if (req.resumeFrom !== undefined) {
        const lines = req.resumeFrom.split("\n").filter((l) => l.trim() !== "");
        lines.forEach((l, i) => root.store.set(V2KV.journal(runId, seqOf(i + 1)), JSON.parse(l) as JournalEvent));
      }
      root.on("wfc-v2/journal", (_run, line) => req.journal.append(line));
      const r = await root.wfcV2.run(req.script, {
        runId,
        args: req.args,
        scriptPath: req.scriptPath,
        resolveWorkflow: req.resolveWorkflow,
        newAgentId: req.newAgentId,
        resume: req.resumeFrom !== undefined,
      });
      return {
        status: r.status,
        result: r.result,
        error: r.error,
        logs: r.logs,
        invocations: r.calls.map((c) => ({ key: c.key, label: c.label, state: c.state })),
      };
    } finally {
      await root.fiber.dispose();
      rmSync(stateDir, { recursive: true, force: true });
    }
  },
};
