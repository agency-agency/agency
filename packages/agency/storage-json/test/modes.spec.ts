// The JSON backend keeps what it stores to its owner: the root and every directory it creates are 0700, every file it
// publishes is 0600, in both layouts. bundle-core loads this backend with its root under the agency home.
import { mkdtemp, rm, stat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, describe, expect, it } from 'vitest'
import { JsonStorageBackend } from '../src/index.ts'

const parents: string[] = []
afterAll(async () => {
  for (const dir of parents) await rm(dir, { recursive: true, force: true })
})

async function missingRoot(): Promise<string> {
  const parent = await mkdtemp(join(tmpdir(), 'agency-storage-json-modes-'))
  parents.push(parent)
  return join(parent, 'storages')
}

const modeOf = async (path: string): Promise<number> => (await stat(path)).mode & 0o777

describe.skipIf(process.platform === 'win32')('json backend file modes', () => {
  it('creates a missing root 0700 and publishes a single-layout unit file 0600', async () => {
    const root = await missingRoot()
    const backend = new JsonStorageBackend(root)
    const unit = await backend.kv.open({ name: 'shape', version: 1, tables: ['t'], hasGlobal: true })
    await unit.putRecord('t', 'k', { v: 1 })
    await unit.setGlobal({ g: 1 })
    await backend.close()
    expect(await modeOf(root)).toBe(0o700)
    expect(await modeOf(join(root, 'shape.json'))).toBe(0o600)
  })

  it('creates per-record directories 0700 and publishes each record and the global 0600', async () => {
    const root = await missingRoot()
    const backend = new JsonStorageBackend(root)
    const unit = await backend.kv.open({ name: 'rows', version: 1, tables: ['t'], hasGlobal: true, layout: 'per-record' })
    await unit.putRecord('t', 'k', { v: 1 })
    await unit.setGlobal({ g: 1 })
    await backend.close()
    expect(await modeOf(root)).toBe(0o700)
    expect(await modeOf(join(root, 'rows'))).toBe(0o700)
    expect(await modeOf(join(root, 'rows', 't'))).toBe(0o700)
    expect(await modeOf(join(root, 'rows', 't', 'k.json'))).toBe(0o600)
    expect(await modeOf(join(root, 'rows', 'global.json'))).toBe(0o600)
  })
})
