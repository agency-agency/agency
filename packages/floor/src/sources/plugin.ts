/**
 * What every Source plugin (`@factory-floor/floor/sources/<kind>`) shares: each is a Cordis function plugin that injects
 * the `orchestrator` service and registers its Source kind on it while the plugin lives.
 */
import type { Context } from '@deepseek-ai/cordis'
// The `orchestrator` service's declaration on `Context`.
import type {} from '../index.ts'
import type { FloorRuntime } from '../runtime-types.ts'

/** The services a Source plugin waits for. */
export const SOURCE_INJECT = ['orchestrator']
/** The `orchestrator` service a Source plugin injected (`SOURCE_INJECT`). */
export const orchestratorOf = (ctx: Context): FloorRuntime => ctx.orchestrator
/**
 * Refuses configuration keys a plugin does not use, so a misspelt key fails the start instead of running on the default: as
 * `control` and the store do, it logs one `start_failed` line and rejects, so the row fails and the launcher's audit
 * reports it (a Source row is not required: the audit warns, and the other rows keep running).
 * @throws naming the unknown keys.
 */
export function knownKeys<C extends object>(ctx: Context, plugin: string, config: C, keys: Record<string, unknown> | undefined): C {
  const unknown = Object.keys(config).filter(key => !(key in (keys ?? {})))
  if (!unknown.length) return config
  const error = new Error(`${plugin} configuration has keys it does not use: ${unknown.join(', ')}`)
  ctx.logger(plugin).error('start_failed: %s', error.message)
  throw error
}
