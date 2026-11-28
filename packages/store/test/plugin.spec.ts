/** The `store` plugin: provides the Store with the state directory private and locked, and lets both go when it is disposed. */
import { mkdirSync, mkdtempSync, rmSync, statSync, utimesSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { Context } from '@deepseek-ai/cordis'
import { checkSync } from 'proper-lockfile'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { LOCK_STALE_MS } from '../src/lock.ts'
import * as plugin from '../src/plugin.ts'
import { SCHEMA, Store } from '../src/store.ts'

let directory: string
beforeEach(() => { directory = mkdtempSync(join(tmpdir(), 'floor-store-plugin-')) })
afterEach(() => { vi.restoreAllMocks(); rmSync(directory, { recursive: true, force: true }) })

it('provides the store in a private, locked state directory, and closes it and frees the lock on dispose', async () => {
  const stateDir = join(directory, 'state')
  const ctx = new Context()
  const fiber = ctx.plugin(plugin, { stateDir, lockWaitMs: 0 })
  await fiber
  const store = ctx.get('store')
  expect(store).toBeInstanceOf(Store)
  expect(store!.stateDir).toBe(stateDir)
  expect(store!.get('schema')).toBe(SCHEMA)
  expect([statSync(stateDir).mode & 0o777, statSync(join(stateDir, plugin.DATABASE)).mode & 0o777]).toEqual([0o700, 0o600])
  expect(checkSync(stateDir)).toBe(true)
  await fiber.dispose()
  expect(checkSync(stateDir)).toBe(false)
  expect(() => store!.get('schema')).toThrow()
  expect(ctx.get('store')).toBeUndefined()
})

it('logs start_failed and exits 1 when the state directory holds a database of another schema', async () => {
  const stateDir = join(directory, 'old')
  const first = new Context().plugin(plugin, { stateDir, lockWaitMs: 0 })
  await first
  await first.dispose()
  const db = new DatabaseSync(join(stateDir, plugin.DATABASE))
  db.prepare("UPDATE kv SET value = '11' WHERE key = 'schema'").run()
  db.close()
  const exit = vi.spyOn(process, 'exit').mockImplementation(() => undefined as never)
  const ctx = new Context()
  const logged: unknown[][] = []
  ctx.logger.exporter({ export: message => { if (message.type === 'error') logged.push(message.args) } })
  await ctx.plugin(plugin, { stateDir, lockWaitMs: 0 })
  expect(exit).toHaveBeenCalledWith(1)
  expect(logged).toEqual([['start_failed: %s', expect.stringContaining('its schema marker is 11, not "floor-1"')]])
  expect(ctx.get('store')).toBeUndefined()
  // The failed start let the lock go.
  expect(checkSync(stateDir)).toBe(false)
})

it('refuses a second store on a state directory a live store holds: it waits lockWaitMs, logs start_failed and exits 1', async () => {
  const stateDir = join(directory, 'shared')
  const first = new Context()
  const held = first.plugin(plugin, { stateDir, lockWaitMs: 0 })
  await held
  const exit = vi.spyOn(process, 'exit').mockImplementation(() => undefined as never)
  const second = new Context()
  const logged: unknown[][] = []
  second.logger.exporter({ export: message => { if (message.type === 'error') logged.push(message.args) } })
  const started = Date.now()
  await second.plugin(plugin, { stateDir, lockWaitMs: 300 })
  expect(Date.now() - started).toBeGreaterThanOrEqual(250)
  expect(exit).toHaveBeenCalledWith(1)
  expect(logged).toEqual([['start_failed: %s', expect.stringMatching(/already being held/)]])
  expect(second.get('store')).toBeUndefined()
  // The first store still holds its directory and works on.
  expect(checkSync(stateDir)).toBe(true)
  expect(first.get('store')!.get('schema')).toBe(SCHEMA)
  await held.dispose()
})

it('takes over at once the lock a killed floor left behind once it is stale', async () => {
  const stateDir = join(directory, 'killed')
  mkdirSync(stateDir, { mode: 0o700 })
  // proper-lockfile's lock of a directory is the `<dir>.lock` directory beside it; its holder refreshes its mtime.
  const lock = `${stateDir}.lock`
  mkdirSync(lock)
  const old = (Date.now() - 2 * LOCK_STALE_MS) / 1000
  utimesSync(lock, old, old)
  const ctx = new Context()
  const started = Date.now()
  const fiber = ctx.plugin(plugin, { stateDir, lockWaitMs: 30_000 })
  await fiber
  expect(Date.now() - started).toBeLessThan(5_000)
  expect(ctx.get('store')).toBeInstanceOf(Store)
  expect(checkSync(stateDir)).toBe(true)
  await fiber.dispose()
})
