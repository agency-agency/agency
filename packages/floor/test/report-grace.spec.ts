/**
 * The report grace of the hc executor (CHECKIN-2 G1, on F25's `executor.stopGraceSeconds`): the stop that follows a
 * worker's own report waits, at most `stopGraceSeconds`, for the turn that made the report to end, so the harness finishes
 * it (Claude writes the report's result and its last line) before the floor kills the terminal; a worker between turns is
 * stopped at once. A program that never reported a 7501 status (`dsh headless`) is not killed when it exits inside the
 * grace (I1). Every other stop is at once, as before.
 */
import { afterEach, describe, expect, it } from 'vitest'
import { latestAssignment } from '@factory-floor/core'
import { KV } from '@factory-floor/store'
import { hcFloor, type HcFloor, type HcFloorOptions } from './hc-harness.ts'

let floors: HcFloor[] = []
const floor = (options: HcFloorOptions = {}): HcFloor => { const f = hcFloor(options); floors.push(f); return f }
afterEach(async () => {
  for (const f of floors) { await f.stop().catch(() => {}); f.remove() }
  floors = []
})
const kills = (f: HcFloor) => f.hc.calls.filter(call => call.method === 'kill')

/** A Ticket whose worker is in the middle of a turn (status `working`), with its terminal's address. */
async function working(f: HcFloor, id: string): Promise<{ ticketId: string; address: string }> {
  const ticket = await f.ticket(id)
  const address = f.binding(ticket.id)!.address!
  f.hc.terminal(address).status('working', { app: 'claude-code' })
  await f.settle()
  return { ticketId: ticket.id, address }
}

describe('hc executor: report grace', () => {
  it('waits at most 5 seconds by default', () => {
    expect(floor().tunables.stopGraceSeconds).toBe(5)
  })

  it.each(['idle', 'done'] as const)('kills no worker that works inside the grace, and stops it once its turn ends %s', async word => {
    const f = floor()
    const { ticketId, address } = await working(f, `g-${word}`)
    const ended = await f.report(ticketId, 'ready', 'Done.')
    expect(ended.ended?.outcome).toBe('completed')
    await f.advance(4_000, 1_000)
    expect(kills(f)).toHaveLength(0)
    expect(f.hc.peek(address).state).toBe('live')
    // The worker counts as running while its stop waits, as it does for any stop not yet recorded.
    expect(f.executor.workers().running).toBe(1)
    expect(f.binding(ticketId)!.state).toBe('running')

    // The status event looks again at once: no clock moves.
    f.hc.terminal(address).status(word, { app: 'claude-code' })
    await f.settle()
    expect(kills(f)).toHaveLength(1)
    expect(f.binding(ticketId)!.ended?.verdict).toBe('stopped')
    expect(f.binding(ticketId)!.removedAt).toBeDefined()
    expect(f.executor.workers().running).toBe(0)
    expect(f.effects.pending('hc-stop')).toBe(false)
  })

  it('stops a worker whose status cleared on a later turn', async () => {
    const f = floor()
    const { ticketId, address } = await working(f, 'g-clear')
    await f.report(ticketId, 'ready', 'Done.')
    expect(kills(f)).toHaveLength(0)
    f.hc.terminal(address).status('clear')
    expect(f.hc.peek(address)).toMatchObject({ status: null, turn: 1 })
    await f.settle()
    expect(kills(f)).toHaveLength(1)
    expect(f.binding(ticketId)!.ended?.verdict).toBe('stopped')
  })

  it('kills a worker still working when the grace ends', async () => {
    const f = floor({ tunables: { stopGraceSeconds: 8 } })
    const { ticketId, address } = await working(f, 'g-expiry')
    await f.report(ticketId, 'ready', 'Done.')
    await f.advance(7_000, 1_000)
    expect(kills(f)).toHaveLength(0)
    // Within one retry of the stop (2 s) after the grace's end.
    await f.advance(3_000, 1_000)
    expect(kills(f)).toHaveLength(1)
    expect(kills(f)[0]!.args[0]).toBe(address)
    expect(f.binding(ticketId)!.ended?.verdict).toBe('stopped')
  })

  it('kills at once with stopGraceSeconds 0 (the behaviour before the grace)', async () => {
    const f = floor({ tunables: { stopGraceSeconds: 0 } })
    const { ticketId } = await working(f, 'g-zero')
    await f.report(ticketId, 'ready', 'Done.')
    expect(kills(f)).toHaveLength(1)
    expect(f.binding(ticketId)!.ended?.verdict).toBe('stopped')
  })

  it("waits as long for a dropped report, the worker's own end of its Ticket", async () => {
    const f = floor()
    const { ticketId, address } = await working(f, 'g-dropped')
    const ended = await f.report(ticketId, 'dropped', 'Not mine.')
    expect(ended.ended?.outcome).toBe('dropped')
    expect(kills(f)).toHaveLength(0)
    f.hc.terminal(address).status('idle')
    await f.settle()
    expect(kills(f)).toHaveLength(1)
  })

  it("stops at once on a person's closure, while the worker works", async () => {
    const f = floor()
    const { ticketId } = await working(f, 'g-person')
    f.engine.stopTicket(ticketId, 'not needed')
    await f.settle()
    expect(kills(f)).toHaveLength(1)
    expect(f.binding(ticketId)!.ended?.verdict).toBe('stopped')
  })

  // A program with no OSC 7501 (I1: `dsh headless` writes its report's result and its turn's end after the report, then
  // exits by itself; H1 defect A measured the kill before that).
  it('never kills a worker with no 7501 status that exits inside the grace', async () => {
    const f = floor()
    const ticket = await f.ticket('g-silent-exit')
    const address = f.binding(ticket.id)!.address!
    expect(f.hc.peek(address).reported).toBe(false)
    const ended = await f.report(ticket.id, 'ready', 'Done.')
    expect(ended.ended?.outcome).toBe('completed')
    await f.advance(3_000, 1_000)
    expect(kills(f)).toHaveLength(0)
    expect(f.hc.peek(address).state).toBe('live')
    expect(f.executor.workers().running).toBe(1)
    expect(f.binding(ticket.id)!.state).toBe('running')

    // hc's finished event looks again at once: no clock moves, and the worker's own exit is what the binding records.
    f.hc.terminal(address).exit(0)
    await f.settle()
    expect(kills(f)).toHaveLength(0)
    expect(f.binding(ticket.id)!.state).toBe('ended')
    expect(f.binding(ticket.id)!.ended).toMatchObject({ exitCode: 0 })
    expect(f.binding(ticket.id)!.ended?.verdict).not.toBe('stopped')
    expect(f.executor.workers().running).toBe(0)
    expect(f.effects.pending('hc-stop')).toBe(false)
    expect(f.get(ticket.id).ended?.outcome).toBe('completed')
  })

  it('kills a worker with no 7501 status that is still running when the grace ends', async () => {
    const f = floor()
    const ticket = await f.ticket('g-silent-stays')
    const address = f.binding(ticket.id)!.address!
    await f.report(ticket.id, 'ready', 'Done.')
    await f.advance(4_000, 1_000)
    expect(kills(f)).toHaveLength(0)
    // Within one retry of the stop (2 s) after the grace's end.
    await f.advance(3_000, 1_000)
    expect(kills(f)).toHaveLength(1)
    expect(kills(f)[0]!.args[0]).toBe(address)
    expect(f.binding(ticket.id)!.ended?.verdict).toBe('stopped')
  })

  it('kills a worker with no 7501 status at once with stopGraceSeconds 0', async () => {
    const f = floor({ tunables: { stopGraceSeconds: 0 } })
    const ticket = await f.ticket('g-silent-zero')
    await f.report(ticket.id, 'ready', 'Done.')
    expect(kills(f)).toHaveLength(1)
  })

  it("stops at once on a person's closure of a worker with no 7501 status", async () => {
    const f = floor()
    const ticket = await f.ticket('g-silent-person')
    f.engine.stopTicket(ticket.id, 'not needed')
    await f.settle()
    expect(kills(f)).toHaveLength(1)
  })

  it('stops at once a worker that reported between turns, or that shows a dialog', async () => {
    const f = floor()
    const resting = await working(f, 'g-resting')
    f.hc.terminal(resting.address).status('idle')
    await f.settle()
    await f.report(resting.ticketId, 'ready', 'Done.')
    expect(kills(f)).toHaveLength(1)

    const dialog = await working(f, 'g-dialog')
    f.hc.terminal(dialog.address).status('blocked', { kind: 'permission' })
    await f.settle()
    await f.report(dialog.ticketId, 'ready', 'Done.')
    expect(kills(f)).toHaveLength(2)
  })

  it('keeps the grace in the queued stop, and a ready report never fails the Ticket meanwhile', async () => {
    const f = floor()
    const { ticketId } = await working(f, 'g-durable')
    await f.report(ticketId, 'ready', 'Done.')
    const assignmentId = latestAssignment(f.get(ticketId))!.id
    const row = f.store.db.prepare("SELECT value FROM effect WHERE kind = 'hc-stop' AND key = ?").get(assignmentId) as { value: string }
    const payload = JSON.parse(row.value) as { grace?: { until: string; turn: number } }
    expect(payload.grace).toEqual({ until: new Date(f.clock.now + 5_000).toISOString(), turn: 0 })
    expect(f.get(ticketId).ended).toMatchObject({ by: 'executor', outcome: 'completed' })
    expect(f.store.get(KV.hc.binding(assignmentId))!.state).toBe('running')
  })
})
