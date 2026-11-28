/**
 * The `store` Cordis service: the floor database in its state directory (0700, the file 0600), opened while the plugin
 * holds the directory's lock, and closed with the lock released when the plugin goes. A row names it
 * `@factory-floor/store/plugin`. A start that fails (a foreign database, a lock another live process holds) fails the
 * plugin; the launcher lists `store` among the rows that must be active, so it exits 1
 * (`packages/boot` audit). A lock lost while running is thrown from proper-lockfile's own timer: that is an uncaught
 * exception, which the launcher's fail-loud handler turns into exit 1 (`packages/boot/src/fail-loud.ts`).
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

/** A start that fails rejects: Cordis logs the error and the plugin is not active. */
export async function apply(ctx: Context, { stateDir, lockWaitMs }: Config): Promise<void> {
  await open(ctx, stateDir, lockWaitMs)
}

async function open(ctx: Context, stateDir: string, lockWaitMs: number): Promise<void> {
  mkdirSync(stateDir, { recursive: true, mode: 0o700 })
  // A floor killed before its shutdown leaves the lock until it goes stale; wait for that within `lockWaitMs`.
  const waiting = new AbortController()
  ctx.effect(() => () => { waiting.abort() }, 'store lock wait')
  await lockReleased(stateDir, lockWaitMs, waiting.signal)
  if (waiting.signal.aborted) return
  const release = lockSync(stateDir, {
    stale: LOCK_STALE_MS,
    // Another process took the directory: writing on would corrupt the floor, so fail loud: a throw from this timer is an
    // uncaught exception, and the launcher exits 1 on one.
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
