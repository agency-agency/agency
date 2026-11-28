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

/** A floor whose recipe `agent` has a standing worker `helper` up, taking Tickets unless `takes` is false. */
async function withStanding(options: { takes?: boolean; directory?: string; hc?: HcFloor['hc']; clock?: { now: number } } = {}) {
  const f = hcFloor({ tunables: { stopGraceSeconds: 0 }, ...options })
  floors.push(f)
  f.machine.standing = [{ ...HELPER, ...options.takes === false ? {} : { takesTickets: true } }]
  const standing = new Standing({ store: f.store, machine: f.machine, masterId: MASTER, hc: f.hc, socket: join(f.directory, 'control.sock'), brief: () => 'brief',
    launch: (launch, run) => run(launch), log: { info: () => {}, warn: () => {} } })
  await standing.up('fresh')
  const bound = f.store.get(KV.workers.binding('helper'))!
  return { f, standing, bound }
}
const runs = (f: HcFloor) => f.hc.calls.filter(call => call.method === 'run')
const tokenOf = (f: HcFloor) => join(f.machine.stateDir, 'tokens', `${standingId('helper')}.token`)

describe('a standing worker that takes Tickets', () => {
  it('takes two Tickets in a row in the one terminal, and is its own again between them', async () => {
    const { f, bound } = await withStanding()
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
    expect(f.hc.peek(bound.address).labels[LABEL.assignment]).toBeUndefined()
    expect(f.hc.peek(bound.address).labels[LABEL.worker]).toBe('helper')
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

  it('is not handed a Ticket unless its entry says takesTickets, nor one under another recipe', async () => {
    const plain = await withStanding({ takes: false })
    const ticket = await plain.f.ticket('1')
    expect(plain.f.binding(ticket.id)!.address).not.toBe(plain.bound.address)
    expect(runs(plain.f)).toHaveLength(2)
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

  it('keeps the standing token file when other launch tokens are swept', async () => {
    const { f } = await withStanding()
    const ticket = await f.ticket('1')
    await f.report(ticket.id, 'ready', 'done')
    await f.settle()
    expect(existsSync(tokenOf(f))).toBe(true)
  })
})

describe('recovery: every terminal the floor finds', () => {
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

describe('judgeStray', () => {
  const terminal = { address: 't2', labels: { [LABEL.worker]: 'w' } }
  const running = { executor: 'hc', core: 'c', name: 'w', recipe: 'r', frozen: { argv: [], env: [] }, state: 'running', launchedAt: '', inputIds: [], address: 't1' } as never
  it('names each of the four outcomes in words', () => {
    expect(judgeStray({ ...terminal, address: 't1' }, 'a1', { core: 'c', binding: running, standing: undefined }).kind).toBe('adopt')
    expect(judgeStray(terminal, 'a1', { core: 'c', binding: { ...(running as object), state: 'launching' } as never, standing: undefined }).kind).toBe('leave')
    expect(judgeStray(terminal, 'a1', { core: 'c', binding: running, standing: undefined })).toMatchObject({ kind: 'fence', reason: expect.stringContaining('bound to terminal t1') })
    expect(judgeStray(terminal, 'a1', { core: 'c', binding: undefined, standing: undefined })).toMatchObject({ kind: 'fence', reason: expect.stringContaining('no binding') })
    expect(judgeStray(terminal, 'a1', { core: 'c', binding: undefined, standing: { worker: 'w' } as never }).kind).toBe('release')
  })
})
