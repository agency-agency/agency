// Every document the JSON backend publishes goes through the one writer, @agency/atomic-write, durably and 0600.
import { mkdtemp, rm } from 'node:fs/promises'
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

const parents: string[] = []
beforeEach(() => { writes.calls.length = 0 })
afterAll(async () => {
  for (const dir of parents) await rm(dir, { recursive: true, force: true })
})

describe('json backend writes', () => {
  for (const layout of ['single', 'per-record'] as const) {
    it(`publishes every ${layout}-layout document through writeFileAtomic, durable and 0600`, async () => {
      const parent = await mkdtemp(join(tmpdir(), 'agency-storage-json-writer-'))
      parents.push(parent)
      const backend = new JsonStorageBackend(join(parent, 'storages'))
      const unit = await backend.kv.open({ name: 'shape', version: 1, tables: ['t'], hasGlobal: true, layout })
      await unit.putRecord('t', 'k', { v: 1 })
      await unit.setGlobal({ g: 1 })
      await backend.close()
      expect(writes.calls.length).toBeGreaterThanOrEqual(2)
      for (const call of writes.calls) expect(call.options).toEqual({ mode: 0o600, durable: true })
    })
  }
})
