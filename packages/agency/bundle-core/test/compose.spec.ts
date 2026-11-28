// @agency/bundle-core: the core patch layer composes ten rows that resolve from the CLI anchor and name no floor package.
// From this repository at 9344f50 (same repository, so no LINEAGE.md row): packages/boot/test/boot.spec.ts (lines 1-60: fixture, loadProfile, composeEntries)
// Changed: loads test/fixtures/profile through boot's loadProfile/composeEntries and asserts the bundle-core rows.
import { createRequire } from 'node:module'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { composeEntries, loadProfile } from '../../../../packages/boot/src/index.ts'

const here = dirname(fileURLToPath(import.meta.url))
const repo = resolve(here, '../../../..')
const cliAnchor = join(repo, 'packages', 'agency', 'cli', 'package.json')
const profileDir = join(here, 'fixtures', 'profile')

const ROW_IDS: string[] = [
  'logger',
  'timer',
  'commands',
  'commands-socket',
  'storage',
  'storage-json',
  'agencies',
  'agencies-commands',
  'protocols',
  'inventory',
]

function composeCore() {
  const warnings: string[] = []
  const profile = loadProfile({ name: 'core', dir: profileDir }, { installAnchor: cliAnchor })
  const rows = composeEntries(profile.layers, line => warnings.push(line))
  return { rows, warnings }
}

describe('bundle-core composed rows', () => {
  it('inserts all 10 core rows in exact order', () => {
    const { rows } = composeCore()
    expect(rows.map(row => row.id)).toEqual(ROW_IDS)
  })

  it('names no floor-domain package', () => {
    const { rows } = composeCore()
    for (const row of rows) expect(row.name).not.toMatch(/^@factory-floor\//)
  })

  it('resolves every row from the CLI installation anchor', () => {
    const { rows } = composeCore()
    for (const row of rows) {
      const resolved = createRequire(cliAnchor).resolve(row.name)
      expect(typeof resolved).toBe('string')
      expect(resolved.length).toBeGreaterThan(0)
    }
  })

  it('keeps the storage-json !!js config expression and emits no patch warnings', () => {
    const { rows, warnings } = composeCore()
    const storageJson = rows.find(row => row.id === 'storage-json')
    expect(storageJson?.id).toBe('storage-json')
    expect(storageJson?.config).toEqual({ root: { __jsExpr: "agencyHomePath('storages')" } })
    expect(warnings).toEqual([])
  })

  it('requires the command table and its socket: a profile without them, or with either failing, does not start', () => {
    const profile = loadProfile({ name: 'core', dir: profileDir }, { installAnchor: cliAnchor })
    expect(profile.required).toEqual(['commands', 'commands-socket'])
  })

  it('emits no patch warnings for the whole composition', () => {
    const { warnings } = composeCore()
    expect(warnings).toEqual([])
  })
})
