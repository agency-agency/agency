// `Standing.down` on a floor-started worker: the terminal is killed and removed from hc; a removal hc refuses is said in the log
// instead of swallowed, and a terminal already gone is not a failure.
import { rmSync } from 'node:fs'
import { FakeHc } from '@factory-floor/hc/fake'
import { afterEach, expect, it, vi } from 'vitest'
import { Standing } from '../src/app/standing.ts'
import { floorHost, newDirectory, testMachine } from './fixture.ts'

const directory = newDirectory()
afterEach(() => { rmSync(directory, { recursive: true, force: true }) })

async function standingUp() {
  const host = floorHost(directory)
  const hc = new FakeHc()
  const warn = vi.fn()
  const machine = testMachine(directory, { recipes: { claude: { harness: 'claude', argv: ['claude'], env: {}, passEnv: [], reportsStatus: false, use_when: '', caveat: '' } },
    defaultRecipe: 'claude', standing: [{ name: 'helper', role: 'worker', recipe: 'claude' }] })
  const standing = new Standing({ store: host.store, machine, masterId: 'floor-1', hc, socket: `${directory}/c.sock`, brief: () => 'brief',
    launch: (launch, run) => run(launch), log: { info: () => {}, warn } })
  await standing.up('fresh')
  return { standing, hc, warn, host }
}

it('says a removal hc refused instead of swallowing it, and still reports the worker stopped', async () => {
  const { standing, hc, warn, host } = await standingUp()
  hc.failNext('rm', { kind: 'unavailable', message: 'hc is busy' })
  expect(await standing.down('night over')).toEqual([expect.objectContaining({ worker: 'helper', action: 'stopped' })])
  expect(warn).toHaveBeenCalledWith(expect.stringContaining('could not remove'), 'helper', expect.any(String), expect.stringContaining('hc is busy'))
  host.close?.()
})

it('does not warn when the terminal is gone already', async () => {
  const { standing, hc, warn, host } = await standingUp()
  hc.failNext('rm', { kind: 'not_found' })
  await standing.down('night over')
  expect(warn).not.toHaveBeenCalled()
  host.close?.()
})
