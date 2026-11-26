/**
 * The harness's entry to V3: a fresh root Context per run with `wfcV3` and a journal projection onto the harness's
 * sink. A resume turns the harness's journal text back into events and replays them.
 */
import { Context } from "@deepseek-ai/cordis";
import type { VariantRunner, WfcRunOutcome, WfcRunRequest } from "@factory-floor/wfc-harness";
import { eventsFromJournal } from "./events.ts";
import { JournalProjection } from "./projection.ts";
import { WfcV3 } from "./service.ts";

export const runner: VariantRunner = {
  name: "wfc-v3 event-sourced",
  async run(req: WfcRunRequest): Promise<WfcRunOutcome> {
    const root = new Context();
    try {
      await root.plugin(WfcV3);
      const run = `wfc_${req.fixture}`;
      await root.plugin(JournalProjection, { run, sink: req.journal });
      const replay = req.resumeFrom === undefined ? undefined : eventsFromJournal(req.resumeFrom, run);
      return await root.wfcV3.run(req.script, {
        run,
        backend: req.backend,
        args: req.args,
        scriptPath: req.scriptPath,
        resolveWorkflow: req.resolveWorkflow,
        newAgentId: req.newAgentId,
        ...(replay !== undefined && { replay }),
      });
    } finally {
      await root.fiber.dispose();
    }
  },
};
