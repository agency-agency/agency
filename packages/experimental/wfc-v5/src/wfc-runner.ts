import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { VariantRunner, WfcRunOutcome, WfcRunRequest } from '@factory-floor/wfc-harness'
import { openRun } from './run.ts'

/** Variant V5 for the wfc-harness: each run gets its own temp dir (its workflow.yml), Context and Loader. */
export const runner: VariantRunner = {
  name: 'wfc-v5 workflow as a patch layer',
  async run(req: WfcRunRequest): Promise<WfcRunOutcome> {
    const runDir = mkdtempSync(join(tmpdir(), 'wfc-v5-'))
    try {
      const open = await openRun({
        backend: req.backend,
        journal: req.journal,
        runDir,
        resumeFrom: req.resumeFrom,
        newAgentId: req.newAgentId,
        resolveWorkflow: req.resolveWorkflow,
      })
      try {
        return await open.run.execute(req.script, req.args)
      } finally {
        await open.close()
      }
    } finally {
      rmSync(runDir, { recursive: true, force: true })
    }
  },
}
