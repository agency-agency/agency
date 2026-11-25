/**
 * The `store` Cordis service: the floor database in its state directory (0700, the file 0600), opened while the plugin
 * holds the directory's lock, and closed with the lock released when the plugin goes. A row names it
 * `@factory-floor/store/plugin`. A start that fails (a foreign database, a lock another live process holds) logs one
 * `start_failed` line and exits 1, since Cordis would only log it and leave a floor without its store running.
 */
import { chmodSync, mkdirSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import type { Context } from '@deepseek-ai/cordis'
import Schema from '@deepseek-ai/schemastery'
import { lockSync } from 'proper-lockfile'
import { LOCK_STALE_MS, lockReleased } from './lock.ts'
import { Store } from './store.ts'

declare module '@deepseek-ai/cordis' {
  interface Context {
    store: Store
  }
}

/** The database file in the state directory. */
export const DATABASE = 'orchestrator.sqlite'

export const name = 'store'
export interface Config {
  stateDir: string
  lockWaitMs: number
}
export const Config: Schema<Config> = Schema.object({
  stateDir: Schema.string().default(join(homedir(), '.agency', 'state', 'master', 'factory-floor'))
    .description('The floor state directory: the database, briefs, tokens. Never the old orchestrator\'s directory.'),
  lockWaitMs: Schema.natural().default(30_000)
    .description('How long to wait for the lock a killed floor left behind to go stale before giving up.'),
})

export async function apply(ctx: Context, config: Config): Promise<void> {
  try { await open(ctx, config) } catch (error) {
    ctx.logger.error('start_failed: %s', error instanceof Error ? error.message : String(error))
    process.exit(1)
  }
}

async function open(ctx: Context, { stateDir, lockWaitMs }: Config): Promise<void> {
  mkdirSync(stateDir, { recursive: true, mode: 0o700 })
  // A floor killed before its shutdown leaves the lock until it goes stale; wait for that within `lockWaitMs`.
  const waiting = new AbortController()
  ctx.effect(() => () => { waiting.abort() }, 'store lock wait')
  await lockReleased(stateDir, lockWaitMs, waiting.signal)
  if (waiting.signal.aborted) return
  const release = lockSync(stateDir, {
    stale: LOCK_STALE_MS,
    // Another process took the directory: writing on would corrupt the floor, so fail loud (the launcher exits 1).
    onCompromised: error => { ctx.logger.error('lock_compromised %s: %s', stateDir, error.message); throw error },
  })
  let store: Store
  try {
    store = new Store(join(stateDir, DATABASE), error => { ctx.logger.warn('an after-commit action failed: %s', String(error)) })
  } catch (error) {
    release()
    throw error
  }
  chmodSync(stateDir, 0o700)
  ctx.effect(() => () => { store.close(); release() }, 'store database and state directory lock')
  ctx.provide('store', store)
}
