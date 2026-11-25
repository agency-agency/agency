// Spec fixture: detached work outside apply's promise that rejects after boot (a fail-loud case).
import type { Context } from '@deepseek-ai/cordis'

export const name = 'fixture-rejects-later'

export function apply(_ctx: Context, config: { delayMs?: number } | undefined) {
  setTimeout(() => { void Promise.reject(new Error('fixture late rejection')) }, config?.delayMs ?? 200)
}
