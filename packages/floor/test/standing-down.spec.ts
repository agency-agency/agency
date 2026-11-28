// `Standing.down` on a floor-started worker: the terminal is killed and removed from hc. A terminal hc keeps (a removal it
// refuses, a program still ending after its kill) is said in the log; a terminal already gone is not a failure.
import { rmSync } from 'node:fs'
import { FakeHc } from '@factory-floor/hc/fake'
import { afterEach, expect, it, vi } from 'vitest'
import { KV } from '@factory-floor/store'
import { Standing } from '../src/app/standing.ts'
import { floorHost, newDirectory, testMachine } from './fixture.ts'

const directory = newDirectory()
afterEach(() => { rmSync(directory, { recursive: true, force: true }) })

async function standingUp(names = ['helper']) {
  const host = floorHost(directory)
  const hc = new FakeHc()
  const warn = vi.fn()
  const machine = testMachine(directory, { recipes: { claude: { harness: 'claude', argv: ['claude'], env: {}, passEnv: [], reportsStatus: false, use_when: '', caveat: '' } },
    defaultRecipe: 'claude', standing: names.map(name => ({ name, role: 'worker' as const, recipe: 'claude' })) })
  const standing = new Standing({ store: host.store, machine, masterId: 'floor-1', hc, socket: `${directory}/c.sock`, brief: () => 'brief',
    launch: (launch, run) => run(launch), log: { info: () => {}, warn } })
  await standing.up('fresh')
  return { standing, hc, warn, host }
}

it('says a removal hc refused instead of swallowing it, and still reports the worker stopped', async () => {
  const { standing, hc, warn } = await standingUp()
  hc.failNext('rm', { kind: 'unavailable', message: 'hc is busy' })
  expect(await standing.down('night over')).toEqual([expect.objectContaining({ worker: 'helper', action: 'stopped' })])
  expect(warn).toHaveBeenCalledWith(expect.stringContaining('could not remove'), 'helper', expect.any(String), expect.stringContaining('hc is busy'))
})

it('does not warn when the terminal is gone already', async () => {
  const { standing, hc, warn } = await standingUp()
  hc.failNext('rm', { kind: 'not_found' })
  await standing.down('night over')
  expect(warn).not.toHaveBeenCalled()
})

it('says a terminal still ending after its kill, which hc would refuse to remove, and leaves it in hc', async () => {
  const { standing, hc, warn } = await standingUp()
  const kill = hc.kill.bind(hc)
  // `terminal.kill` answered before the program ended: the terminal it reports is still live.
  vi.spyOn(hc, 'kill').mockImplementation(async address => ({ ...await kill(address), state: 'live' }))
  expect(await standing.down('night over')).toEqual([expect.objectContaining({ worker: 'helper', action: 'stopped' })])
  expect(hc.calls.some(call => call.method === 'rm')).toBe(false)
  expect(warn).toHaveBeenCalledWith(expect.stringContaining('stays in hc'), 'helper', expect.any(String), expect.stringContaining('still ending after its kill'))
})

it('carries the warning of a terminal hc still holds in the worker\'s own row', async () => {
  const { standing, hc } = await standingUp()
  const kill = hc.kill.bind(hc)
  vi.spyOn(hc, 'kill').mockImplementation(async address => ({ ...await kill(address), state: 'live' }))
  expect(await standing.down('night over')).toEqual([expect.objectContaining({ worker: 'helper', action: 'stopped', warning: expect.stringContaining('still ending after its kill') })])
})

it('finishes the loop when one kill fails: that worker\'s row says failed and it keeps its binding and token, the other is taken down', async () => {
  const { standing, hc, warn, host } = await standingUp(['alpha', 'beta'])
  hc.failNext('kill', { kind: 'unavailable', message: 'hc is busy' })
  const rows = await standing.down('night over')
  expect(rows.map(row => row.action).sort()).toEqual(['failed', 'stopped'])
  const failed = rows.find(row => row.action === 'failed')!
  const stopped = rows.find(row => row.action === 'stopped')!
  expect(failed.warning).toContain('hc is busy')
  expect(stopped.warning).toBeUndefined()
  expect(warn).toHaveBeenCalledWith(expect.stringContaining('could not take the standing worker'), failed.worker, failed.address, expect.stringContaining('hc is busy'))
  // The worker hc still runs keeps its way to the floor; the stopped one's is revoked.
  expect(host.store.get(KV.workers.binding(failed.worker))?.tokenSha256).toEqual(expect.any(String))
  expect(host.store.get(KV.workers.binding(stopped.worker))).not.toHaveProperty('tokenSha256')
  expect((await hc.get(failed.address))?.state).toBe('live')
})
