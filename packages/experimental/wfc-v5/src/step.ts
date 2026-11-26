/**
 * The step plugin: one fiber per row of the run's entry tree. Its apply hands the row to the run, which answers
 * a settled row from its config and dispatches a pending one; disposing the fiber abandons that attempt.
 * A function plugin: named exports only, no default export (the Loader reads `exports.default ?? exports`).
 */
import type { Context } from '@deepseek-ai/cordis'
import type { StepConfig } from './tree.ts'

export const name = 'wfc-step'
export const inject = ['wfcRun']

export function apply(ctx: Context, config: StepConfig): void {
  ctx.wfcRun.applyStep(ctx, config)
}
