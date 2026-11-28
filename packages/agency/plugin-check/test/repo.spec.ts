import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { scaffoldPlugin } from '@agency/scaffold'
import { checkPlugin, workspaceServices } from '../src/index.ts'

const packages = fileURLToPath(new URL('../..', import.meta.url))

describe('against this repository', () => {
  it('finds the services declared on Context across the agency packages', async () => {
    const services = await workspaceServices(packages)
    expect(services.has('commands')).toBe(true)
    expect(services.has('agencies')).toBe(true)
  })

  it('passes a plugin the scaffold generates, so the generator and the check agree', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'agency-plugin-check-scaffold-'))
    try {
      for (const kind of ['function', 'service'] as const) {
        const { root } = await scaffoldPlugin({ dir, name: `gen-${kind}`, kind })
        const report = await checkPlugin(root)
        expect(report.shape, kind).toBe(kind)
        expect(report.checks.filter(c => c.status === 'fail'), kind).toEqual([])
      }
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })

  // `commands` and `storage` are services whose constructors take no config, so they declare none.
  it.each([
    ['inventory', '.', 'function'],
    ['agencies', './service', 'service'],
    ['agencies', './commands', 'function'],
    ['protocols', '.', 'function'],
    ['commands', '.', 'service'],
    ['storage', '.', 'service'],
  ])('passes @agency/%s (%s) on every static check', async (dir, entry, shape) => {
    const report = await checkPlugin(join(packages, dir), { entry, knownServices: await workspaceServices(packages) })
    expect(report.shape).toBe(shape)
    expect(report.checks.filter(c => c.status === 'fail')).toEqual([])
  })

  it('reads @agency/commands through its `export { default } from` entry', async () => {
    const report = await checkPlugin(join(packages, 'commands'))
    expect(report.shape).toBe('service')
    expect(report.checks.find(c => c.id === 'name')).toMatchObject({ status: 'pass' })
    expect(report.evidence.files.map(f => f.path)).toContain('src/registry.ts')
  })
})
