// Spec fixture: a plugin that provides `slow` only after a long wait, which ends early when the tree is disposed (as the store
// row's lock wait does), so rows that inject `slow` stay pending meanwhile.
import type { Context } from '@deepseek-ai/cordis'

export const name = 'fixture-slow'

export async function apply(ctx: Context) {
  const waiting = new AbortController()
  ctx.effect(() => () => { waiting.abort() }, 'fixture slow wait')
  await new Promise<void>((resolve) => {
    const timer = setTimeout(resolve, 25_000)
    waiting.signal.addEventListener('abort', () => { clearTimeout(timer); resolve() })
  })
  if (waiting.signal.aborted) return
  ctx.provide('slow', {})
}
