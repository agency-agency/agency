// The standing-worker methods (F18) on a real socket: `worker.adopt`, `up` and `down` answer the person with the floor's
// `Standing`; an adopted helper has no control identity, whatever its token; workers may not call `up`; the cut methods
// (`worker.discover`, `worker.handover`) answer not_found.
import { afterEach, describe, expect, it } from 'vitest'
import { KV } from '@factory-floor/store'
import { Standing } from '../../floor/src/app/standing.ts'
import { ControlClient, ControlError, readToken } from '../src/index.ts'
import { installStanding } from '../src/handlers/standing.ts'
import { controlFloor, MASTER, type ControlFixture } from './floor.ts'

let fx: ControlFixture | undefined
let uninstall: (() => void) | undefined
afterEach(async () => {
  const errors = fx?.errors ?? []
  uninstall?.(); uninstall = undefined
  await fx?.close(); fx = undefined
  expect(errors).toEqual([])
})

async function failure(call: Promise<unknown>): Promise<ControlError> {
  const error = await call.then(() => undefined, (caught: unknown) => caught)
  expect(error).toBeInstanceOf(ControlError)
  return error as ControlError
}

async function setup() {
  const f = fx = await controlFloor()
  const standing = new Standing({
    store: f.h.store, machine: { ...f.floor.machine, standing: [{ name: 'helper', role: 'worker', recipe: 'claude' }] }, masterId: MASTER,
    hc: f.fake, socket: f.control.path, workerSocket: f.control.workerPath, brief: () => 'brief', launch: (launch, run) => run(launch), log: { info: () => {}, warn: () => {} },
  })
  uninstall = installStanding(f.control, standing)
  const terminal = await f.fake.run({ argv: ['claude'], cwd: '/', env: {}, labels: {}, name: 'by-hand', outlive_parent: true, no_parent: true, no_notify: true })
  return { f, standing, terminal }
}

describe('standing methods', () => {
  it('adopts a terminal as a helper for the person, whose token gets no control identity', async () => {
    const { f, terminal } = await setup()
    const person = await f.connect()
    const adopted = await person.call<{ worker: string; role: string; tokenFile: string; env: Record<string, string> }>('worker.adopt',
      { terminal: terminal.address, as: 'helper' })
    expect(adopted).toMatchObject({ worker: 'helper', role: 'worker', recipe: 'claude', address: terminal.address })
    expect(adopted.env).toMatchObject({ AGENCY_FLOOR_SOCKET: f.control.workerPath, AGENCY_WORKER: 'helper', AGENCY_FLOOR_TOKEN_FILE: adopted.tokenFile })
    const helper = await f.connect()
    expect((await failure(helper.call('hello', { terminal: terminal.address, token: await readToken(adopted.tokenFile) }))).message).toContain('standing helper')
    expect(await person.call('status')).not.toHaveProperty('brain')
    expect(await person.call('up', { mode: 'plan' })).toEqual([expect.objectContaining({ worker: 'helper', restore: 'resumed', action: 'planned' })])
  })

  it('hands an adopted helper the worker-only socket, where its token proves nothing (R22), and refuses the role brain', async () => {
    const { f, terminal } = await setup()
    const person = await f.connect()
    expect((await failure(person.call('worker.adopt', { terminal: terminal.address, as: 'helper', role: 'brain' }))).kind).toBe('invalid_params')
    const adopted = await person.call<{ role: string; tokenFile: string; env: Record<string, string> }>('worker.adopt',
      { terminal: terminal.address, as: 'helper', role: 'worker' })
    expect(adopted.role).toBe('worker')
    expect(adopted.env.AGENCY_FLOOR_SOCKET).toBe(f.control.workerPath)
    const helper = await ControlClient.connect(f.control.workerPath, { timeoutMs: 5000 })
    try {
      expect((await failure(helper.call('hello', { terminal: terminal.address, token: await readToken(adopted.tokenFile) }))).message).toContain('standing helper')
    } finally { helper.close() }
  })

  it('refuses malformed params and a person\'s terminal without force, and answers not_found for the cut methods', async () => {
    const { f } = await setup()
    const person = await f.connect()
    const toms = await f.fake.run({ argv: ['fish'], cwd: '/', env: {}, labels: { owner: 'tom' }, name: 'toms', outlive_parent: true, no_parent: true, no_notify: true })
    expect((await failure(person.call('worker.adopt', { terminal: toms.address, as: 'helper' }))).kind).toBe('forbidden')
    expect((await failure(person.call('worker.adopt', { terminal: 't404', as: 'helper' }))).kind).toBe('not_found')
    expect((await failure(person.call('up', { mode: 'sideways' }))).kind).toBe('invalid_params')
    expect((await failure(person.call('down', {}))).kind).toBe('invalid_params')
    expect((await failure(person.call('worker.discover'))).kind).toBe('not_found')
    expect((await failure(person.call('worker.handover', { worker: 'helper', to: 'x' }))).kind).toBe('not_found')
    expect(await person.call('worker.adopt', { terminal: toms.address, as: 'helper', force: true })).toMatchObject({ worker: 'helper' })
  })

  it('takes the standing workers down for the person: an adopted helper is released, its binding removed', async () => {
    const { f, terminal } = await setup()
    const person = await f.connect()
    await person.call('worker.adopt', { terminal: terminal.address, as: 'helper' })
    expect(await person.call('down', { reason: 'night over' })).toEqual([{ worker: 'helper', role: 'worker', action: 'released', address: terminal.address }])
    expect(f.h.store.get(KV.workers.binding('helper'))).toBeUndefined()
    expect(f.fake.peek(terminal.address).state).toBe('live')
  })

  it('does not let a worker bring the standing workers up', async () => {
    const { f } = await setup()
    const ticket = await f.ticket()
    const w = await f.worker(ticket)
    const worker = await f.connect({ terminal: w.address, token: w.token })
    expect((await failure(worker.call('up', { mode: 'plan' }))).kind).toBe('forbidden')
  })
})
