// A standing worker's brief file is written through the one atomic writer: 0600, replacing an earlier brief of the same worker,
// with no temp file left beside it.
import { readdirSync, readFileSync, rmSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { FakeHc } from '@factory-floor/hc/fake'
import { afterEach, expect, it, vi } from 'vitest'
import { Standing } from '../src/app/standing.ts'
import { floorHost, newDirectory, testMachine } from './fixture.ts'

/** What the one writer, @agency/atomic-write, was asked to write. */
const written = vi.hoisted(() => ({ calls: [] as { path: string; mode: number }[] }))
vi.mock('@agency/atomic-write', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@agency/atomic-write')>()
  return {
    ...actual,
    writeFileAtomic: (async (...args: Parameters<typeof actual.writeFileAtomic>) => {
      written.calls.push({ path: args[0], mode: args[2].mode })
      return actual.writeFileAtomic(...args)
    }) as typeof actual.writeFileAtomic,
  }
})

const directory = newDirectory()
afterEach(() => { rmSync(directory, { recursive: true, force: true }); written.calls.length = 0 })

it('writes the brief file of a standing worker through writeFileAtomic, 0600, and replaces it on the next up', async () => {
  const host = floorHost(directory)
  const machine = testMachine(directory, { recipes: { claude: { harness: 'claude', argv: ['claude'], env: {}, passEnv: [], reportsStatus: false, use_when: '', caveat: '' } },
    defaultRecipe: 'claude', standing: [{ name: 'helper', role: 'worker' as const, recipe: 'claude' }] })
  let text = 'first brief'
  const standing = new Standing({ store: host.store, machine, masterId: 'floor-1', hc: new FakeHc(), socket: `${directory}/c.sock`, brief: () => text,
    launch: (launch, run) => run(launch), log: { info: () => {}, warn: () => {} } })
  await standing.up('fresh')
  const briefs = join(machine.stateDir, 'briefs')
  const [name] = readdirSync(briefs)
  const file = join(briefs, name!)
  expect(written.calls).toEqual([{ path: file, mode: 0o600 }])
  expect(statSync(file).mode & 0o777).toBe(0o600)
  expect(readFileSync(file, 'utf8')).toBe('first brief')
  text = 'second brief'
  await standing.down('again')
  await standing.up('fresh')
  expect(readFileSync(file, 'utf8')).toBe('second brief')
  expect(readdirSync(briefs)).toEqual([name])
})
