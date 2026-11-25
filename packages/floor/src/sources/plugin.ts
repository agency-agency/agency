/**
 * What every Source plugin (`@factory-floor/floor/sources/<kind>`) shares: each is a Cordis function plugin that injects
 * the `orchestrator` service and registers its Source kind on it while the plugin lives.
 */
import type { Context } from '@deepseek-ai/cordis'
import type { FloorRuntime } from '../runtime-types.ts'

/** The services a Source plugin waits for. */
export const SOURCE_INJECT = ['orchestrator']
/** The `orchestrator` service a Source plugin injected, read without depending on how the composition declares it on `Context`. */
export const orchestratorOf = (ctx: Context): FloorRuntime => (ctx as unknown as { orchestrator: FloorRuntime }).orchestrator
/**
 * Refuses configuration keys a plugin does not use, so a misspelt key fails the start instead of running on the default: as
 * every failed start of the floor, it logs one `start_failed` line and exits 1.
 * @throws naming the unknown keys, when the exit returns (as a test's stub does).
 */
export function knownKeys<C extends object>(ctx: Context, plugin: string, config: C, keys: Record<string, unknown> | undefined): C {
  const unknown = Object.keys(config).filter(key => !(key in (keys ?? {})))
  if (!unknown.length) return config
  const error = new Error(`${plugin} configuration has keys it does not use: ${unknown.join(', ')}`)
  ctx.logger(plugin).error('start_failed: %s', error.message)
  process.exit(1)
  throw error
}
