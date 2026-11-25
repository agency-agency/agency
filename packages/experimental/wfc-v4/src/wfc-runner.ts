import { Context } from '@deepseek-ai/cordis'
import type { VariantRunner, WfcRunOutcome, WfcRunRequest } from '@factory-floor/wfc-harness'
import { journalPlugin } from './journal-plugin.ts'
import { WfcV4 } from './service.ts'
import type { WfcRunOptions, WfcRunResult } from './types.ts'

/**
 * One run on a fresh Cordis root: the harness backend answers the typed `wfc/agent` event, the `wfc-journal`
 * plugin turns the step events into journal lines, and `ctx.wfc` runs the workflow `start` picks. The root is
 * disposed afterwards, so no listener, service or effect outlives the run.
 */
export async function runOnCordis(
  req: WfcRunRequest,
  start: (wfc: WfcV4, options: WfcRunOptions) => Promise<WfcRunResult>,
): Promise<WfcRunOutcome> {
  const root = new Context()
  try {
    root.on('wfc/agent', (call) => req.backend.run(call))
    await root.plugin(WfcV4)
    await root.plugin(journalPlugin, { journal: req.journal })
    return await start(root.wfc, {
      args: req.args,
      resumeFrom: req.resumeFrom,
      resolveWorkflow: req.resolveWorkflow,
      newAgentId: req.newAgentId,
    })
  } finally {
    await root.fiber.dispose()
  }
}

/** Variant V4: plain-JS fixtures run untyped on the same runtime that serves typed `defineWorkflow` scripts. */
export const runner: VariantRunner = {
  name: 'wfc-v4 typed-dsl-cordis',
  run: (req) => runOnCordis(req, (wfc, options) => wfc.run(req.script, options)),
}
