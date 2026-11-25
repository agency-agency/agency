// Spec fixture: prints the config it was given (after `!!js` evaluation).
import type { Context } from '@deepseek-ai/cordis'

export const name = 'fixture-echo'

export function apply(_ctx: Context, config: unknown) {
  process.stderr.write(`PROBE echo config=${JSON.stringify(config ?? null)}\n`)
}
