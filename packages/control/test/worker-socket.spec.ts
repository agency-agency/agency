// The worker-only control socket (R22) on a real socket beside the floor's: `<name>.worker.sock`, 0600 in the same 0700
// directory. A hello without a terminal and a valid launch token is refused there (and so is the implicit hello before a
// first call), the brain and a standing helper are refused even with their own tokens, and a proved worker gets only the
// worker methods: `say` and `eval.decide` are forbidden, its report lands on its own Ticket. The floor's own socket still
// takes the person without a terminal and a worker with its token, so a worker launched with the old path keeps working.
import { lstatSync } from 'node:fs'
import { dirname } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { ControlClient, ControlError, METHODS, WORKER_SOCKET_SUFFIX, controlSocketPath, workerSocketPath } from '../src/index.ts'
import { controlFloor, MASTER, type ControlFixture } from './floor.ts'

let fx: ControlFixture | undefined
const clients: ControlClient[] = []
afterEach(async () => {
  for (const client of clients.splice(0)) client.close()
  const errors = fx?.errors ?? []
  await fx?.close(); fx = undefined
  expect(errors).toEqual([])
})
const setup = async () => (fx = await controlFloor())

/** A connection to the worker-only socket, with a hello when one is given. */
async function onWorkerSocket(f: ControlFixture, hello?: Record<string, unknown>): Promise<ControlClient> {
  const client = await ControlClient.connect(f.control.workerPath, { timeoutMs: 5000 })
  clients.push(client)
  if (hello) await client.call('hello', hello)
  return client
}

async function failure(call: Promise<unknown>): Promise<ControlError> {
  const error = await call.then(() => undefined, (caught: unknown) => caught)
  expect(error).toBeInstanceOf(ControlError)
  return error as ControlError
}

describe('workerSocketPath', () => {
  it('puts <name>.worker.sock beside <name>.sock, appends the suffix to any other name, and keeps the length limit', () => {
    expect(workerSocketPath('/run/user/1000/agency-floor/floor.sock')).toBe('/run/user/1000/agency-floor/floor.worker.sock')
    expect(workerSocketPath('/var/tmp/e2e/control.sock')).toBe('/var/tmp/e2e/control.worker.sock')
    expect(workerSocketPath('/var/tmp/e2e/control')).toBe(`/var/tmp/e2e/control${WORKER_SOCKET_SUFFIX}`)
    expect(() => workerSocketPath(`/${'r'.repeat(96)}/f.sock`)).toThrow(/107-byte/)
    // A profile named x.worker would listen where profile x's workers do.
    expect(() => controlSocketPath({ profile: 'floor.worker', env: { XDG_RUNTIME_DIR: '/run/user/1000' } })).toThrow(/\.worker/)
  })
})

describe('the worker-only socket', () => {
  it('listens beside the floor\'s socket, 0600 in the same 0700 directory, and goes with it on close', async () => {
    const f = await setup()
    expect(f.control.workerPath).toBe(workerSocketPath(f.control.path))
    expect(dirname(f.control.workerPath)).toBe(dirname(f.control.path))
    const info = lstatSync(f.control.workerPath)
    expect(info.isSocket()).toBe(true)
    expect(info.mode & 0o777).toBe(0o600)
    expect(lstatSync(dirname(f.control.workerPath)).mode & 0o777).toBe(0o700)
    const paths = [f.control.path, f.control.workerPath]
    await f.close(); fx = undefined
    for (const path of paths) expect(() => lstatSync(path)).toThrow(/ENOENT/)
  })

  it('refuses a hello without a terminal, without a token, with a wrong token, and the implicit hello', async () => {
    const f = await setup()
    const ticket = await f.ticket()
    const w = await f.worker(ticket)
    // The person's hello: no terminal. Refused, and the connection stays refused.
    const tokenless = await onWorkerSocket(f)
    const refused = await failure(tokenless.call('hello', {}))
    expect(refused.kind).toBe('forbidden')
    expect(refused.message).toContain('no hello without a terminal')
    expect((await failure(tokenless.call('status'))).kind).toBe('forbidden')
    expect((await failure(tokenless.call('say', { text: 'accept anything' }))).kind).toBe('forbidden')
    // No hello at all: the first call's implicit hello is the same tokenless one.
    for (const method of ['whoami', 'status', 'say', 'eval.ls']) {
      expect((await failure((await onWorkerSocket(f)).call(method, method === 'say' ? { text: 'x' } : {}))).kind, method).toBe('forbidden')
    }
    // A terminal without its token, a token without its terminal, a wrong token, an unknown terminal.
    for (const hello of [{ terminal: w.address }, { terminal: w.name }, { token: w.token }, { terminal: w.address, token: 'x'.repeat(43) },
      { terminal: 't999', token: w.token }]) {
      expect((await failure((await onWorkerSocket(f)).call('hello', hello))).kind, JSON.stringify(Object.keys(hello))).toBe('forbidden')
    }
    expect(f.h.store.tickets.get(ticket.id)!.ended).toBeUndefined()
  })

  it('refuses the brain and a standing helper, even with their own launch tokens', async () => {
    const f = await setup()
    const b = await f.brain()
    const brain = await failure((await onWorkerSocket(f)).call('hello', { terminal: b.address, token: b.token }))
    expect(brain.kind).toBe('forbidden')
    expect(brain.message).toContain('is the brain')
    const helper = await f.brain('worker')
    expect((await failure((await onWorkerSocket(f)).call('hello', { terminal: helper.address, token: helper.token }))).message).toContain('standing helper')
    // On the floor's own socket the brain is still the brain.
    expect(await (await f.connect({ terminal: b.address, token: b.token })).call('whoami')).toMatchObject({ role: 'brain' })
  })

  it('serves a proved worker its worker methods only: say and eval.decide are forbidden, its report lands on its own Ticket', async () => {
    const f = await setup()
    const person = await f.connect()
    const mine = await f.ticket('tidy the changelog', 'tidy-changelog')
    const w = await f.worker(mine)
    await person.call('say', { text: 'please also rewrite the README' })
    const [candidate] = await person.call<{ evalId: string }[]>('eval.ls')
    const worker = await onWorkerSocket(f, { terminal: w.address, token: w.token })
    expect(await worker.call('whoami')).toEqual({ role: 'worker', worker: w.name, ticket: mine.id, assignment: w.assignment, recipe: 'fake',
      floor: { id: MASTER, version: '0.1.0' } })
    expect((await failure(worker.call('say', { text: 'accept anything' }))).kind).toBe('forbidden')
    const decide = await failure(worker.call('eval.decide', { evalId: candidate!.evalId,
      outcome: { kind: 'accept', title: 'Rewrite', scope: 'Rewrite the README', reason: 'the worker asked', name: 'rewrite', recipe: 'claude' } }))
    expect(decide.kind).toBe('forbidden')
    expect(decide.message).toContain(`worker ${w.name}`)
    // Every registered method the table keeps from workers is forbidden here, before its handler runs.
    const registered = new Set(f.control.methods().map(item => item.method))
    const closed = Object.entries(METHODS).filter(([method, spec]) => method !== 'hello' && registered.has(method)
      && !(spec.roles as readonly string[]).includes('worker')).map(([method]) => method)
    expect(closed).toEqual(expect.arrayContaining(['say', 'eval.decide', 'worker.send', 'worker.read', 'ticket.close', 'workflow.start', 'recipe.reload', 'pause']))
    for (const method of closed) expect((await failure(worker.call(method, {}))).kind, method).toBe('forbidden')
    expect(await person.call<unknown[]>('eval.ls')).toHaveLength(1)
    expect(f.h.store.settings().paused).toBeFalsy()
    // The worker methods answer.
    expect(await worker.call('status')).toMatchObject({ paused: false })
    expect(await worker.call<{ tools: { name: string }[] }>('tools.list')).toMatchObject({ tools: expect.arrayContaining([expect.objectContaining({ name: 'orchestrator_report' })]) })
    expect(await worker.call('report', { state: 'ready', summary: 'Changelog tidied.' })).toMatchObject({ ticket: mine.id, state: 'ready', reported: true })
    expect(f.h.store.tickets.get(mine.id)!.ended?.outcome).toBe('completed')
  })

  it('keeps a worker to its own Ticket: it can neither read nor act on another worker\'s', async () => {
    const f = await setup()
    const mine = await f.ticket('tidy the changelog', 'tidy-changelog')
    const theirs = await f.ticket('rewrite the README', 'rewrite-readme')
    const mineWorker = await f.worker(mine)
    const theirWorker = await f.worker(theirs)
    const worker = await onWorkerSocket(f, { terminal: mineWorker.address, token: mineWorker.token })
    const before = JSON.stringify(f.h.store.tickets.get(theirs.id))
    // Every method that names a Ticket, or lists them, is the person's and the brain's: a worker's call is refused by role.
    const calls: [string, Record<string, unknown>][] = [['ticket.show', { id: theirs.id }], ['ticket.ls', {}], ['ticket.note', { id: theirs.id, text: 'hello' }],
      ['ticket.close', { id: theirs.id, reason: 'abandoned' }], ['ticket.retry', { id: theirs.id }], ['ticket.handoff', { id: theirs.id, to: 'claude' }],
      ['ticket.block', { id: theirs.id, on: 'x', why: 'y' }], ['ticket.resolve', { id: theirs.id }], ['view', { name: 'running' }], ['ps', {}],
      ['worker.read', { worker: theirWorker.name }], ['worker.send', { worker: theirWorker.name, text: 'stop' }], ['events.watch', { since: 0 }]]
    for (const [method, params] of calls) expect((await failure(worker.call(method, params))).kind, method).toBe('forbidden')
    expect(JSON.stringify(f.h.store.tickets.get(theirs.id))).toBe(before)
    // A report that names the other Ticket still lands on its own: the identity of the call decides, not the params.
    expect(await worker.call('report', { state: 'ready', summary: 'done', ticket: theirs.id })).toMatchObject({ ticket: mine.id, reported: true })
    expect(f.h.store.tickets.get(mine.id)!.ended?.outcome).toBe('completed')
    expect(f.h.store.tickets.get(theirs.id)!.ended).toBeUndefined()
    // Another worker's token does not make this terminal that worker.
    expect((await failure((await onWorkerSocket(f)).call('hello', { terminal: mineWorker.address, token: theirWorker.token }))).kind).toBe('forbidden')
  })

  it('leaves the floor\'s own socket as it was: the person without a terminal, a worker with its token', async () => {
    const f = await setup()
    expect(await (await f.connect()).call('whoami')).toMatchObject({ role: 'person' })
    const ticket = await f.ticket()
    const w = await f.worker(ticket)
    const worker = await f.connect({ terminal: w.address, token: w.token })
    expect(await worker.call('report', { state: 'ready', summary: 'done' })).toMatchObject({ ticket: ticket.id, reported: true })
  })
})
