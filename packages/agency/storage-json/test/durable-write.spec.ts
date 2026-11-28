// Every document the JSON backend publishes goes through the one writer, @agency/atomic-write: durably, the file 0600 and
// any directory it creates 0700.
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { JsonStorageBackend } from '../src/index.ts'

const writes = vi.hoisted(() => ({ calls: [] as { path: string; options: unknown }[] }))

vi.mock('@agency/atomic-write', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@agency/atomic-write')>()
  return {
    ...actual,
    writeFileAtomic: (async (...args: Parameters<typeof actual.writeFileAtomic>) => {
      writes.calls.push({ path: args[0], options: args[2] })
      return actual.writeFileAtomic(...args)
    }) as typeof actual.writeFileAtomic,
  }
})

const DURABLE_PRIVATE = { mode: 0o600, dirMode: 0o700, durable: true }
const parents: string[] = []
beforeEach(() => { writes.calls.length = 0 })
afterAll(async () => {
  for (const dir of parents) await rm(dir, { recursive: true, force: true })
})

async function freshRoot(): Promise<string> {
  const parent = await mkdtemp(join(tmpdir(), 'agency-storage-json-writer-'))
  parents.push(parent)
  return join(parent, 'storages')
}

describe('json backend writes', () => {
  for (const layout of ['single', 'per-record'] as const) {
    it(`publishes every ${layout}-layout document through writeFileAtomic, durable and private`, async () => {
      const backend = new JsonStorageBackend(await freshRoot())
      const unit = await backend.kv.open({ name: 'shape', version: 1, tables: ['t'], hasGlobal: true, layout })
      await unit.putRecord('t', 'k', { v: 1 })
      await unit.setGlobal({ g: 1 })
      await backend.close()
      expect(writes.calls.length).toBeGreaterThanOrEqual(2)
      for (const call of writes.calls) expect(call.options).toEqual(DURABLE_PRIVATE)
    })
  }

  it('copies the records of a legacy whole-unit file into the per-record tree through writeFileAtomic, durable and private', async () => {
    const root = await freshRoot()
    await mkdir(root, { recursive: true, mode: 0o700 })
    await writeFile(join(root, 'recs.json'), JSON.stringify({ unit: { name: 'recs', version: 1 }, global: null, tables: { t: { a: { v: 1 }, b: { v: 2 } } } }))
    const backend = new JsonStorageBackend(root)
    const unit = await backend.kv.open({ name: 'recs', version: 1, tables: ['t'], hasGlobal: false, layout: 'per-record' })
    // The tree is materialized, and the legacy file copied, on first use.
    expect(await unit.loadAll()).toEqual({ tables: { t: { a: { v: 1 }, b: { v: 2 } } }, global: null })
    await backend.close()
    expect(writes.calls.map(call => call.path).sort()).toEqual([join(root, 'recs', 't', 'a.json'), join(root, 'recs', 't', 'b.json')])
    for (const call of writes.calls) expect(call.options).toEqual(DURABLE_PRIVATE)
  })
})
