import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { scaffoldPlugin } from '@agency/scaffold'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { checkPlugin, workspaceServices } from '../src/index.ts'

const packages = join(fileURLToPath(new URL('.', import.meta.url)), '..', '..')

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
        expect(report.checks.filter(c => c.status === 'fail'), kind).toEqual([])
      }
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })

  it('passes the inventory plugin on every static check', async () => {
    const services = await workspaceServices(packages)
    const report = await checkPlugin(join(packages, 'inventory'), { knownServices: services })
    expect(report.checks.filter(c => c.status === 'fail')).toEqual([])
  })
})
