// Standing workers that take Tickets, and what the floor does at its next start with every terminal that carries an
// Assignment's labels (`app/standing-loan.ts`, `executor/recovery.ts`), over FakeHc and the real Store and Engine.
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { latestAssignment } from '@factory-floor/core'
import { LABEL } from '@factory-floor/hc'
import { KV } from '@factory-floor/store'
import { readToken, verifyToken } from '@agency/rpc'
import { Standing, standingId } from '../src/app/standing.ts'
import { judgeStray } from '../src/executor/recovery.ts'
import { AGENT, MASTER, hcFloor, type HcFloor } from './hc-harness.ts'

let floors: HcFloor[] = []
afterEach(async () => { for (const f of floors) { await f.stop().catch(() => {}); f.remove() } floors = [] })

const HELPER = { name: 'helper', role: 'worker' as const, recipe: 'agent' }

/**
 * A floor whose recipe `agent` has a standing worker `helper` up, taking Tickets unless `takes` is false. The recipe names
 * the floor's directory, so its Tickets run where the standing worker runs, unless `ownDirectories` gives each its own.
 */
async function withStanding(options: { takes?: boolean; ownDirectories?: boolean } = {}) {
  const f = hcFloor({ tunables: { stopGraceSeconds: 0 } })
  floors.push(f)
  if (!options.ownDirectories) f.machine.recipes.agent = { ...AGENT, cwd: f.directory }
  f.machine.standing = [{ ...HELPER, ...options.takes === false ? {} : { takesTickets: true } }]
  const standing = standingOf(f)
  await standing.up('fresh')
  const bound = f.store.get(KV.workers.binding('helper'))!
  return { f, standing, bound }
}
/** The floor's `up`, `down` and `adopt`, over the floor's own store and hc. */
const standingOf = (f: HcFloor) => new Standing({ store: f.store, machine: f.machine, masterId: MASTER, hc: f.hc, socket: join(f.directory, 'control.sock'),
  brief: () => 'brief', launch: (launch, run) => run(launch), log: { info: () => {}, warn: () => {} } })
const runs = (f: HcFloor) => f.hc.calls.filter(call => call.method === 'run')
const tokenOf = (f: HcFloor) => join(f.machine.stateDir, 'tokens', `${standingId('helper')}.token`)

describe('a standing worker that takes Tickets', () => {
  it('takes two Tickets in a row in the one terminal, and is its own again between them', async () => {
    const { f, bound } = await withStanding()
    const own = f.hc.peek(bound.address).labels
    expect(runs(f)).toHaveLength(1)
    const first = await f.ticket('1')
    const one = f.binding(first.id)!
    expect(one).toMatchObject({ state: 'running', name: 'helper', address: bound.address, ticket: first.id })
    // Its labels carry the Assignment for as long as it works it, and the brief was typed into the same terminal.
    const assignment = latestAssignment(f.get(first.id))!
    expect(f.hc.peek(bound.address).labels).toMatchObject({ [LABEL.id]: MASTER, [LABEL.ticket]: first.id, [LABEL.assignment]: assignment.id, [LABEL.worker]: 'helper' })
    expect(f.hc.sends(bound.address)).toHaveLength(1)
    expect(String(f.hc.sends(bound.address)[0]!.args[1])).toContain(`Ticket ${first.id} (attempt 1)`)
    // Its token file now opens the Assignment, not the helper.
    expect(verifyToken(await readToken(tokenOf(f)), one.tokenSha256)).toBe(true)

    await f.report(first.id, 'ready', 'one done')
    await f.settle()
    const ended = f.binding(first.id)!
    expect(ended).toMatchObject({ state: 'ended', kept: true, ended: { verdict: 'stopped' } })
    expect(f.hc.peek(bound.address)).toMatchObject({ state: 'live' })
    // Exactly the labels it had before the loan: the Assignment's are gone, its own are all there.
    expect(f.hc.peek(bound.address).labels).toEqual(own)
    expect(f.hc.calls.some(call => call.method === 'kill' || call.method === 'rm')).toBe(false)
    // The token the program holds is the standing worker's again.
    const back = f.store.get(KV.workers.binding('helper'))!
    expect(verifyToken(await readToken(tokenOf(f)), back.tokenSha256)).toBe(true)
    expect(verifyToken(await readToken(tokenOf(f)), one.tokenSha256)).toBe(false)

    const second = await f.ticket('2')
    expect(f.binding(second.id)).toMatchObject({ state: 'running', name: 'helper', address: bound.address, ticket: second.id })
    expect(runs(f)).toHaveLength(1)
    expect(f.hc.sends(bound.address)).toHaveLength(2)
    await f.report(second.id, 'ready', 'two done')
    await f.settle()
    expect(f.binding(second.id)).toMatchObject({ state: 'ended', kept: true })
    expect(f.get(second.id).ended).toBeDefined()
    expect(f.hc.peek(bound.address).state).toBe('live')
  })

  it('is given one Assignment at a time: a second Ticket meanwhile gets a terminal of its own', async () => {
    const { f, bound } = await withStanding()
    const first = await f.ticket('1')
    const second = await f.ticket('2')
    expect(f.binding(first.id)!.address).toBe(bound.address)
    expect(f.binding(second.id)!.address).not.toBe(bound.address)
    expect(runs(f)).toHaveLength(2)
  })

  it('is not handed a Ticket unless its entry says takesTickets', async () => {
    const plain = await withStanding({ takes: false })
    const ticket = await plain.f.ticket('1')
    expect(plain.f.binding(ticket.id)!.address).not.toBe(plain.bound.address)
    expect(runs(plain.f)).toHaveLength(2)
  })

  it('is not handed a Ticket that has a directory of its own: that Ticket gets its own terminal there', async () => {
    const { f, bound } = await withStanding({ ownDirectories: true })
    const ticket = await f.ticket('1')
    const binding = f.binding(ticket.id)!
    expect(binding.address).not.toBe(bound.address)
    expect(binding.cwd).toBe(f.get(ticket.id).execution!.directory)
    expect(f.hc.sends(bound.address)).toHaveLength(0)
  })

  it('carries the labels a launched worker would, its Trigger\'s included, and loses them all when given back', async () => {
    const { f, bound } = await withStanding()
    const own = f.hc.peek(bound.address).labels
    const ticket = await f.ticket('1', { meta: { labels: { [LABEL.run]: 'run-1', [LABEL.node]: 'n1' } } })
    expect(f.hc.peek(bound.address).labels).toMatchObject({ [LABEL.run]: 'run-1', [LABEL.node]: 'n1', [LABEL.ticket]: ticket.id, [LABEL.worker]: 'helper' })
    await f.report(ticket.id, 'ready', 'done')
    await f.settle()
    expect(f.hc.peek(bound.address).labels).toEqual(own)
  })

  it('is stopped like any worker when a person stops its Ticket while it is still at work on it, never given back', async () => {
    const { f, bound } = await withStanding()
    const ticket = await f.ticket('1')
    f.hc.reportStatus(bound.address, 'working')
    await f.settle()
    f.engine.stopTicket(ticket.id, 'not needed')
    await f.settle()
    expect(f.binding(ticket.id)).toMatchObject({ state: 'ended', ended: { verdict: 'stopped' } })
    expect(f.binding(ticket.id)!.kept).toBeUndefined()
    expect(f.hc.calls.some(call => call.method === 'kill' && call.args[0] === bound.address)).toBe(true)
    // The next Ticket does not go to a terminal that was at work on a stopped one.
    const next = await f.ticket('2')
    expect(f.binding(next.id)!.address).not.toBe(bound.address)
  })

  it('is given back when its own report ends the Ticket, though the rest of that turn goes on', async () => {
    const { f, bound } = await withStanding()
    const ticket = await f.ticket('1')
    f.hc.reportStatus(bound.address, 'working')
    await f.settle()
    await f.report(ticket.id, 'ready', 'done')
    await f.settle()
    expect(f.binding(ticket.id)).toMatchObject({ state: 'ended', kept: true, ended: { verdict: 'stopped' } })
    expect(f.hc.peek(bound.address)).toMatchObject({ state: 'live' })
    expect(f.hc.calls.some(call => call.method === 'kill')).toBe(false)
  })

  it('stays bound when the send of its brief gets no answer: never typed twice, and the Ticket says to read its screen', async () => {
    const { f, bound } = await withStanding()
    f.hc.failNext('send', { kind: 'uncertain' })
    const ticket = await f.ticket('1')
    await f.advance(60_000)
    expect(f.binding(ticket.id)).toMatchObject({ state: 'running', address: bound.address })
    expect(f.hc.calls.filter(call => call.method === 'send' && call.args[0] === bound.address)).toHaveLength(1)
    expect(f.get(ticket.id).delivery?.error).toContain('read its screen')
  })

  it('gives the terminal back and waits when it cannot take the brief now, then takes it', async () => {
    const { f, bound } = await withStanding()
    f.hc.failNext('send', { kind: 'blocked' })
    const ticket = await f.ticket('1')
    // The guarded send was refused: nothing was typed, the terminal is its own again, and the launch waits.
    expect(f.hc.peek(bound.address).labels[LABEL.assignment]).toBeUndefined()
    expect(f.binding(ticket.id)).toBeUndefined()
    expect(runs(f)).toHaveLength(1)
    await f.advance(60_000)
    expect(f.binding(ticket.id)).toMatchObject({ state: 'running', address: bound.address })
    expect(f.hc.sends(bound.address).length).toBeGreaterThanOrEqual(1)
  })

  it('gives the terminal back and tries again when hc does not answer its labelling, with nothing typed', async () => {
    const { f, bound } = await withStanding()
    f.hc.failNext('label', { kind: 'uncertain' })
    const ticket = await f.ticket('1')
    expect(f.binding(ticket.id)).toBeUndefined()
    expect(f.hc.sends(bound.address)).toHaveLength(0)
    await f.advance(60_000)
    expect(f.binding(ticket.id)).toMatchObject({ state: 'running', address: bound.address })
    expect(f.hc.sends(bound.address)).toHaveLength(1)
    expect(f.get(ticket.id).delivery).toBeUndefined()
  })

  it('keeps the standing token file when other launch tokens are swept', async () => {
    const { f } = await withStanding()
    const ticket = await f.ticket('1')
    await f.report(ticket.id, 'ready', 'done')
    await f.settle()
    expect(existsSync(tokenOf(f))).toBe(true)
  })
})

describe('recovery: every terminal the floor finds', () => {
  it('binds a loan the floor died in the middle of without typing again, and says on the Ticket that what arrived is unknown', async () => {
    const { f, bound } = await withStanding()
    // hc does not answer the launch's first call, so the launch waits, as it does while hc is down.
    f.hc.failNext('hello', { kind: 'unavailable' })
    const ticket = await f.ticket('1')
    const assignment = latestAssignment(f.get(ticket.id))!
    expect(f.binding(ticket.id)).toBeUndefined()
    // What a floor that died between the loan's labels and its brief's answer leaves: the binding written first, the labels on.
    const lent = { ...f.store.get(KV.workers.binding('helper'))! }
    f.store.set(KV.hc.binding(assignment.id), { executor: 'hc', core: lent.core, name: 'helper', ticket: ticket.id, recipe: 'agent', harness: 'fake',
      cwd: f.directory, frozen: { argv: [], env: [] } as never, state: 'launching', launchedAt: new Date(f.clock.now).toISOString(), inputIds: [],
      tokenSha256: lent.tokenSha256!, address: bound.address })
    await f.hc.label(bound.address, { [LABEL.ticket]: ticket.id, [LABEL.assignment]: assignment.id })
    const { directory, hc, clock } = f
    const launched = runs(f).length
    await f.stop(); floors = []
    const g = hcFloor({ directory, hc, clock, tunables: { stopGraceSeconds: 0, resumeDelaySeconds: 0 } })
    floors.push(g)
    g.machine.recipes.agent = { ...AGENT, cwd: directory }
    g.machine.standing = [{ ...HELPER, takesTickets: true }]
    await g.advance(10_000)
    expect(g.binding(ticket.id)).toMatchObject({ state: 'running', address: bound.address })
    expect(g.hc.sends(bound.address)).toHaveLength(0)
    expect(g.get(ticket.id).delivery?.error).toContain('is unknown; read its screen')
    expect(runs(g)).toHaveLength(launched)
  })

  it('adopts a standing worker the floor died under while it worked a Ticket, and gives it back once that Ticket ends', async () => {
    const { f, bound } = await withStanding()
    const own = f.hc.peek(bound.address).labels
    const ticket = await f.ticket('1')
    const { directory, hc, clock } = f
    await f.stop(); floors = []
    const g = hcFloor({ directory, hc, clock, tunables: { stopGraceSeconds: 0 } })
    floors.push(g)
    g.machine.recipes.agent = { ...AGENT, cwd: directory }
    g.machine.standing = [{ ...HELPER, takesTickets: true }]
    await g.settle()
    expect(g.boot).toContainEqual(expect.objectContaining({ adopted: 1, cut: 0 }))
    expect(g.binding(ticket.id)).toMatchObject({ state: 'running', address: bound.address })
    await g.report(ticket.id, 'ready', 'done')
    await g.settle()
    expect(g.binding(ticket.id)).toMatchObject({ state: 'ended', kept: true })
    expect(g.hc.peek(bound.address)).toMatchObject({ state: 'live', labels: own })
    expect(g.hc.calls.some(call => call.method === 'kill')).toBe(false)
  })

  it('stops a second terminal that carries the labels of a bound Assignment, and says why on the Ticket', async () => {
    const f = hcFloor({ tunables: { stopGraceSeconds: 0 } })
    floors.push(f)
    const ticket = await f.ticket('1')
    const assignment = latestAssignment(f.get(ticket.id))!
    const bound = f.binding(ticket.id)!
    const stray = await f.hc.run({ argv: ['fake-agent'], cwd: f.directory, env: {}, name: 'stray-twin', outlive_parent: true, no_parent: true, no_notify: true,
      labels: { ...f.hc.peek(bound.address!).labels, [LABEL.worker]: 'stray-twin' } })
    const { directory, hc, clock } = f
    await f.stop(); floors = []
    const g = hcFloor({ directory, hc, clock })
    floors.push(g)
    await g.settle()
    expect(await g.hc.get(stray.address)).toBeUndefined()
    expect(g.hc.peek(bound.address!).state).toBe('live')
    expect(g.binding(ticket.id)).toMatchObject({ state: 'running', address: bound.address })
    const fenced = () => g.store.db.prepare('SELECT type, value FROM event WHERE ticket = ? AND type = ?').all(ticket.id, 'terminal.fenced') as { type: string; value: string }[]
    await vi.waitFor(() => { expect(fenced()).toHaveLength(1) })
    const events = fenced()
    const data = JSON.parse(events[0]!.value) as { address: string; assignment: string; action: string; reason: string }
    expect(data).toMatchObject({ address: stray.address, assignment: assignment.id, action: 'stopped' })
    expect(data.reason).toContain(`is bound to terminal ${bound.address}`)
    expect(data.reason).toContain('worked twice')
  })

  it('takes a standing worker back that died holding an Assignment, alive and under its own name', async () => {
    const { f, bound } = await withStanding()
    const ticket = await f.ticket('1')
    const assignment = latestAssignment(f.get(ticket.id))!
    await f.report(ticket.id, 'ready', 'done')
    await f.settle()
    // The floor died after recording the end and before giving the terminal back.
    await f.hc.label(bound.address, { [LABEL.ticket]: ticket.id, [LABEL.assignment]: assignment.id, [LABEL.recipe]: 'agent' })
    const { directory, hc, clock } = f
    await f.stop(); floors = []
    const g = hcFloor({ directory, hc, clock })
    floors.push(g)
    g.machine.standing = [{ ...HELPER, takesTickets: true }]
    await g.settle()
    expect(g.hc.peek(bound.address)).toMatchObject({ state: 'live' })
    expect(g.hc.peek(bound.address).labels[LABEL.assignment]).toBeUndefined()
    // The boot look at the terminals runs on its own: its record comes a moment after the relabel.
    await vi.waitFor(() => {
      const row = g.store.db.prepare('SELECT value FROM event WHERE ticket = ? AND type = ?').get(ticket.id, 'terminal.fenced') as { value: string } | undefined
      expect(JSON.parse(row!.value)).toMatchObject({ action: 'released' })
    })
    expect(g.hc.calls.some(call => call.method === 'kill')).toBe(false)
  })
})

describe('agency up: a second terminal that carries a standing worker\'s labels', () => {
  it('is named by --plan and stopped, with its reason recorded, by up', async () => {
    const { f, standing, bound } = await withStanding()
    const twin = await f.hc.run({ argv: ['fake-agent'], cwd: f.directory, env: {}, name: 'helper-twin', outlive_parent: true, no_parent: true, no_notify: true,
      labels: { [LABEL.id]: MASTER, [LABEL.worker]: 'helper', [LABEL.role]: 'worker' } })
    const [planned] = await standing.up('plan')
    expect(planned).toMatchObject({ restore: 'resumed', action: 'planned' })
    expect(planned!.why).toContain(`terminal ${twin.address} carries its labels but ${bound.address} is the one it is bound to`)
    expect(f.hc.peek(twin.address).state).toBe('live')
    const [kept] = await standing.up('existing')
    expect(kept).toMatchObject({ action: 'kept', address: bound.address })
    expect(kept!.why).toContain(`${twin.address} stopped`)
    expect(await f.hc.get(twin.address)).toBeUndefined()
    expect(f.hc.peek(bound.address).state).toBe('live')
    const row = f.store.db.prepare('SELECT value FROM event WHERE type = ?').get('terminal.fenced') as { value: string }
    expect(JSON.parse(row.value)).toMatchObject({ address: twin.address, worker: 'helper', action: 'stopped' })
  })
})

describe('agency down on a standing worker that holds a Ticket', () => {
  it('releases an adopted one of every floor label, the Assignment\'s included, and leaves it running', async () => {
    const f = hcFloor({ tunables: { stopGraceSeconds: 0 } })
    floors.push(f)
    f.machine.recipes.agent = { ...AGENT, cwd: f.directory }
    f.machine.standing = [{ ...HELPER, takesTickets: true }]
    const mine = await f.hc.run({ argv: ['fake-agent'], cwd: f.directory, env: {}, labels: {}, name: 'mine', outlive_parent: true, no_parent: true, no_notify: true })
    const standing = standingOf(f)
    await standing.adopt(mine.address, 'helper')
    const ticket = await f.ticket('1')
    expect(f.binding(ticket.id)!.address).toBe(mine.address)
    expect((await standing.down('over'))[0]).toMatchObject({ worker: 'helper', action: 'released' })
    expect(Object.keys(f.hc.peek(mine.address).labels).filter(label => label.startsWith('floor.'))).toEqual([])
    expect(f.hc.peek(mine.address).state).toBe('live')
  })
})

describe('judgeStray', () => {
  const terminal = { address: 't2', labels: { [LABEL.worker]: 'w' }, status: null }
  const running = { executor: 'hc', core: 'c', name: 'w', recipe: 'r', frozen: { argv: [], env: [] }, state: 'running', launchedAt: '', inputIds: [], address: 't1' } as never
  it('names each of the four outcomes in words', () => {
    expect(judgeStray({ ...terminal, address: 't1' }, 'a1', { core: 'c', binding: running, standing: undefined }).kind).toBe('adopt')
    expect(judgeStray(terminal, 'a1', { core: 'c', binding: { ...(running as object), state: 'launching' } as never, standing: undefined }).kind).toBe('leave')
    expect(judgeStray(terminal, 'a1', { core: 'c', binding: running, standing: undefined })).toMatchObject({ kind: 'fence', reason: expect.stringContaining('bound to terminal t1') })
    expect(judgeStray(terminal, 'a1', { core: 'c', binding: undefined, standing: undefined })).toMatchObject({ kind: 'fence', reason: expect.stringContaining('no binding') })
    expect(judgeStray(terminal, 'a1', { core: 'c', binding: undefined, standing: { worker: 'w' } as never }).kind).toBe('release')
  })
  it('stops a standing worker still at work on an Assignment no binding owns, rather than give it back mid-turn', () => {
    const working = { ...terminal, status: { state: 'working' } }
    expect(judgeStray(working, 'a1', { core: 'c', binding: undefined, standing: { worker: 'w' } as never }))
      .toMatchObject({ kind: 'fence', reason: expect.stringContaining('still at work') })
  })
})
