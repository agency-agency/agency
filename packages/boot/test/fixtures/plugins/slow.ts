// Spec fixture: a plugin that provides `slow` only after 25 s, and that disposal cannot cut short: Cordis runs a loading
// fiber's disposers only once its apply returns. The store row's lock wait holds a second floor's startup the same way.
import type { Context } from '@deepseek-ai/cordis'

export const name = 'fixture-slow'

export async function apply(ctx: Context) {
  await new Promise<void>((resolve) => { setTimeout(resolve, 25_000) })
  ctx.provide('slow', {})
}
