// Spec fixture: a function plugin that injects `failing` and so holds the failed provider's unload until it is disposed itself.
import type { Context } from '@deepseek-ai/cordis'

export const name = 'fixture-needs-failing'
export const inject = ['failing']

export function apply(ctx: Context) {
  ctx.effect(() => () => {}, 'needs-failing marker')
}
