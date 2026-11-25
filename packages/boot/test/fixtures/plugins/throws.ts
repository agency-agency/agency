// Spec fixture: a plugin whose apply throws.
import type { Context } from '@deepseek-ai/cordis'

export const name = 'fixture-throws'

export function apply(_ctx: Context) {
  throw new Error('fixture apply failed on purpose')
}
