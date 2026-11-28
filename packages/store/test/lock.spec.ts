// holdDirectory, the one directory lock: it takes the lock, waits for a lock a killed process left, and names the directory
// when another floor holds it.
import { mkdirSync, mkdtempSync, rmSync, utimesSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { checkSync } from 'proper-lockfile'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { DirectoryHeld, holdDirectory, LOCK_STALE_MS } from '../src/lock.ts'

let root: string
let dir: string
const releases: (() => void)[] = []
const options = (waitMs: number, signal = new AbortController().signal) => ({ what: 'state directory', waitMs, signal, onCompromised: () => {} })

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'hold-directory-'))
  dir = join(root, 'held')
  mkdirSync(dir)
})
afterEach(() => {
  for (const release of releases.splice(0)) try { release() } catch { /* Already released. */ }
  rmSync(root, { recursive: true, force: true })
})

it('takes the lock of the directory until it is released', async () => {
  expect(checkSync(dir)).toBe(false)
  const release = await holdDirectory(dir, options(0))
  expect(release).toBeTypeOf('function')
  releases.push(release!)
  expect(checkSync(dir)).toBe(true)
  release!()
  expect(checkSync(dir)).toBe(false)
})

it('refuses a directory a live holder keeps, naming the directory and that another floor holds it', async () => {
  releases.push((await holdDirectory(dir, options(0)))!)
  const started = Date.now()
  const refused = holdDirectory(dir, { ...options(300), what: 'inbox' })
  await expect(refused).rejects.toBeInstanceOf(DirectoryHeld)
  await expect(refused).rejects.toThrow(`The inbox ${dir} is held by another floor: Lock file is already being held`)
  await expect(refused).rejects.toMatchObject({ code: 'DIRECTORY_HELD', directory: dir, what: 'inbox' })
  expect(Date.now() - started).toBeGreaterThanOrEqual(250)
  // The holder keeps it.
  expect(checkSync(dir)).toBe(true)
})

it('takes over at once a lock its holder stopped refreshing past the stale time', async () => {
  const lock = `${dir}.lock`
  mkdirSync(lock)
  const old = (Date.now() - 2 * LOCK_STALE_MS) / 1000
  utimesSync(lock, old, old)
  const release = await holdDirectory(dir, options(30_000))
  expect(release).toBeTypeOf('function')
  releases.push(release!)
  expect(checkSync(dir)).toBe(true)
})

it('takes nothing when the signal aborts during the wait', async () => {
  releases.push((await holdDirectory(dir, options(0)))!)
  const controller = new AbortController()
  const waiting = holdDirectory(dir, options(30_000, controller.signal))
  setTimeout(() => { controller.abort() }, 100)
  expect(await waiting).toBeUndefined()
})

it('passes a lock failure that is not a held directory through unchanged', async () => {
  await expect(holdDirectory(join(root, 'absent'), options(0))).rejects.toMatchObject({ code: 'ENOENT' })
})
