// Spec fixture: a function plugin (named name/inject/apply, no default export) that injects `probe` and prints
// the config it was given, so specs can see layer order and whole-config replacement.
import type { Context } from '@deepseek-ai/cordis'

export const name = 'fixture-consumer'
export const inject = ['probe']

export function apply(ctx: Context, config: Record<string, unknown> | undefined) {
  const probe = ctx.get('probe') as { greeting: string }
  const label = String(config?.['label'] ?? 'unset')
  process.stderr.write(`PROBE consumer label=${label} greeting=${probe.greeting} config=${JSON.stringify(config ?? null)}\n`)
  ctx.effect(() => () => { process.stderr.write(`PROBE consumer cleanup label=${label}\n`) }, 'consumer marker')
}
