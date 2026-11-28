// The steering inbox (`mailbox.ts`) over the hc executor on FakeHc: a message is kept before any ring, the worker's terminal is typed
// one constant doorbell line after the ownership check, the worker reads and acknowledges through its tools, and an unacknowledged
// message is a needs-me reason. The message's own text is never typed into a terminal.
import { afterEach, describe, expect, it } from 'vitest'
import { latestAssignment } from '@factory-floor/core'
import { LABEL } from '@factory-floor/hc'
import { KV } from '@factory-floor/store'
import { needsMe } from '../src/app/needs-me.ts'
import { floorTools } from '../src/app/tools/host.ts'
import { Prompts } from '../src/app/prompts.ts'
import { acknowledge, DOORBELL, leave, list, MailRefused, MAILBOX, read, waiting, type MailHost } from '../src/mailbox.ts'
import { runView } from '../src/views-sql.ts'
import { hcFloor, type HcFloor } from './hc-harness.ts'
import type { CallerIdentity } from '../src/runtime-types.ts'

let current: HcFloor | undefined
const start = (): HcFloor => (current = hcFloor())
afterEach(async () => { await current?.stop(); current?.remove(); current = undefined })

const host = (floor: HcFloor): MailHost => ({ store: floor.store, ring: id => floor.executor.ring(id), now: () => new Date(floor.clock.now).toISOString() })
const doorbells = (floor: HcFloor, address: string) => floor.hc.sends(address).filter(call => call.args[1] === DOORBELL)
const identity = (floor: HcFloor, ticketId: string): CallerIdentity => {
  const ticket = floor.get(ticketId)
  return { role: 'worker', worker: floor.binding(ticketId)!.name, ticket: ticketId, assignment: latestAssignment(ticket)!.id }
}

describe('the steering inbox: leaving a message', () => {
  it('keeps the message, then types the doorbell line once, never the message', async () => {
    const f = start()
    const t = await f.ticket('m1')
    const { address } = f.binding(t.id)!
    const kept = leave(host(f), { ticket: t.id, text: 'the key is under the mat' })
    expect(kept).toMatchObject({ state: 'queued', reused: false, message: { id: 'm1', seq: 1, from: 'person' } })
    // The record is there before the effect ran.
    expect(f.store.get(MAILBOX(t.id))!.messages).toHaveLength(1)
    expect(f.hc.sends(address!)).toHaveLength(0)
    await f.settle()
    expect(doorbells(f, address!)).toHaveLength(1)
    expect(doorbells(f, address!)[0]!.args[2]).toEqual({ force: false })
    expect(f.hc.sends(address!).some(call => String(call.args[1]).includes('under the mat'))).toBe(false)
    expect(list(f.store, f.get(t.id))[0]).toMatchObject({ state: 'rung', rungAt: expect.any(String) })
    // A watch pass or a later effect never rings it again.
    await f.advance(60_000, 10_000)
    expect(doorbells(f, address!)).toHaveLength(1)
  })

  it('lets the floor itself leave a message, and rings once for each batch', async () => {
    const f = start()
    const t = await f.ticket('m2')
    const { address } = f.binding(t.id)!
    leave(host(f), { ticket: t.id, text: 'a fact the floor knows', from: 'floor' })
    leave(host(f), { ticket: t.id, text: 'and a second one', from: 'floor' })
    await f.settle()
    expect(doorbells(f, address!)).toHaveLength(1)
    expect(list(f.store, f.get(t.id)).map(message => [message.id, message.from, message.state])).toEqual([['m1', 'floor', 'rung'], ['m2', 'floor', 'rung']])
    leave(host(f), { ticket: t.id, text: 'a later one' })
    await f.settle()
    expect(doorbells(f, address!)).toHaveLength(2)
  })

  it('answers a repeated id with the message kept, and refuses the same id with other text', async () => {
    const f = start()
    const t = await f.ticket('m3')
    const first = leave(host(f), { ticket: t.id, text: 'once', id: 'k1' })
    const again = leave(host(f), { ticket: t.id, text: 'once', id: 'k1' })
    expect(again).toMatchObject({ reused: true, message: { id: 'k1', seq: first.message.seq } })
    expect(() => leave(host(f), { ticket: t.id, text: 'twice', id: 'k1' })).toThrow(MailRefused)
    await f.settle()
    expect(doorbells(f, f.binding(t.id)!.address!)).toHaveLength(1)
    expect(f.store.get(MAILBOX(t.id))!.messages).toHaveLength(1)
  })

  it('gives a message without an id one that no caller\'s own id took', async () => {
    const f = start()
    const t = await f.ticket('m3b')
    leave(host(f), { ticket: t.id, text: 'named like the next', id: 'm2' })
    expect(leave(host(f), { ticket: t.id, text: 'unnamed' }).message).toMatchObject({ id: 'm3', seq: 3 })
    expect(list(f.store, f.get(t.id)).map(message => message.id)).toEqual(['m2', 'm3'])
  })

  it('refuses an unknown Ticket and an ended one, and records nothing', async () => {
    const f = start()
    const t = await f.ticket('m4')
    expect(() => leave(host(f), { ticket: 'nope', text: 'x' })).toThrow(/Unknown ticket/)
    await f.report(t.id, 'ready', 'done')
    f.engine.stopTicket(t.id, 'canceled')
    expect(() => leave(host(f), { ticket: t.id, text: 'x' })).toThrow()
    expect(f.store.get(MAILBOX(t.id))).toBeUndefined()
  })
})

describe('the doorbell: only after the ownership check, never over a dialog, never twice after a lost answer', () => {
  it('waits while the worker shows a dialog, keeps the message, and rings once it rests', async () => {
    const f = start()
    const t = await f.ticket('d1')
    const { address } = f.binding(t.id)!
    f.hc.terminal(address!).status('blocked', { kind: 'permission' })
    await f.settle()
    leave(host(f), { ticket: t.id, text: 'when you can' })
    await f.settle()
    expect(doorbells(f, address!)).toHaveLength(1) // the attempt, refused by hc: nothing typed
    expect(list(f.store, f.get(t.id))[0]!.state).toBe('queued')
    expect(f.hc.calls.some(call => call.method === 'kill')).toBe(false)
    f.hc.terminal(address!).status('idle')
    await f.advance(10_000, 1_000)
    expect(list(f.store, f.get(t.id))[0]!.state).toBe('rung')
  })

  it('types nothing into a terminal that is no longer the Assignment\'s', async () => {
    const f = start()
    const t = await f.ticket('d2')
    const { address } = f.binding(t.id)!
    f.hc.stallEvents()
    await f.hc.label(address!, { [LABEL.assignment]: 'someone-else', [LABEL.id]: 'another-floor' })
    leave(host(f), { ticket: t.id, text: 'meant for the old holder' })
    await f.settle()
    expect(f.hc.sends(address!)).toHaveLength(0)
    expect(f.store.get(MAILBOX(t.id))!.messages[0]!.rungAt).toBeUndefined()
  })

  it('types nothing into an address the core of a restart no longer knows', async () => {
    const f = start()
    const t = await f.ticket('d3')
    const { address } = f.binding(t.id)!
    f.hc.stallEvents()
    f.hc.restartCore()
    await f.hc.run({ argv: ['stranger'], cwd: f.directory, env: {}, labels: { [LABEL.id]: 'floor-test' }, name: 'stranger', outlive_parent: true, no_parent: true, no_notify: true })
    leave(host(f), { ticket: t.id, text: 'for the lost one' })
    await f.settle()
    expect(f.hc.sends(address!)).toHaveLength(0)
  })

  it('never types the doorbell again after an answer was lost', async () => {
    const f = start()
    const t = await f.ticket('d4')
    const { address } = f.binding(t.id)!
    f.hc.failNext('send', { kind: 'uncertain' })
    leave(host(f), { ticket: t.id, text: 'maybe typed' })
    await f.settle()
    await f.advance(60_000, 10_000)
    expect(doorbells(f, address!)).toHaveLength(1)
    expect(f.store.get(MAILBOX(t.id))!.messages[0]).toMatchObject({ ringUncertain: true, rungAt: expect.any(String) })
    expect(list(f.store, f.get(t.id))[0]!.state).toBe('rung')
  })

  it('after a lost answer, rings for a later message only, and never covers the first again', async () => {
    const f = start()
    const t = await f.ticket('d4b')
    const { address } = f.binding(t.id)!
    f.hc.failNext('send', { kind: 'uncertain' })
    leave(host(f), { ticket: t.id, text: 'maybe typed' })
    await f.settle()
    const first = f.store.get(MAILBOX(t.id))!.messages[0]!
    leave(host(f), { ticket: t.id, text: 'surely typed' })
    await f.settle()
    await f.advance(60_000, 10_000)
    expect(doorbells(f, address!)).toHaveLength(2)
    expect(f.store.get(MAILBOX(t.id))!.messages).toEqual([first, expect.objectContaining({ id: 'm2', rungAt: expect.any(String) })])
    expect(f.store.get(MAILBOX(t.id))!.messages[1]!.ringUncertain).toBeUndefined()
  })

  it('rings a message kept just before the floor stopped once the next floor starts, once', async () => {
    const first = start()
    const t = await first.ticket('d4c')
    const { address } = first.binding(t.id)!
    await first.effects.drain()
    leave(host(first), { ticket: t.id, text: 'kept, not yet rung' })
    expect(doorbells(first, address!)).toHaveLength(0)
    await first.stop()
    const next = current = hcFloor({ directory: first.directory, hc: first.hc, clock: first.clock })
    await next.settle()
    expect(doorbells(next, address!)).toHaveLength(1)
    expect(list(next.store, next.get(t.id))[0]).toMatchObject({ text: 'kept, not yet rung', state: 'rung' })
  })

  it('types nothing for a worker that ended, and leaves the message kept', async () => {
    const f = start()
    const t = await f.ticket('d5')
    const { address } = f.binding(t.id)!
    f.hc.stallEvents()
    f.hc.terminal(address!).exit(0)
    leave(host(f), { ticket: t.id, text: 'too late' })
    await f.settle()
    // hc answered that the terminal finished: nothing was typed, and the message is kept, not rung.
    expect(f.store.get(MAILBOX(t.id))!.messages).toMatchObject([{ id: 'm1' }])
    expect(f.store.get(MAILBOX(t.id))!.messages[0]!.rungAt).toBeUndefined()
  })
})

describe('the worker reads and acknowledges', () => {
  it('reads what waits, keeps it until acknowledged, and refuses an ack before a read', async () => {
    const f = start()
    const t = await f.ticket('r1')
    const assignment = latestAssignment(f.get(t.id))!.id
    leave(host(f), { ticket: t.id, text: 'first' })
    leave(host(f), { ticket: t.id, text: 'second' })
    expect(() => acknowledge(host(f), t.id, assignment, ['m1'])).toThrow(/not read yet/)
    expect(() => acknowledge(host(f), t.id, assignment, ['zz'])).toThrow(/not in this worker's inbox/)
    expect(read(host(f), t.id, assignment).map(message => message.text)).toEqual(['first', 'second'])
    expect(list(f.store, f.get(t.id)).map(message => message.state)).toEqual(['read', 'read'])
    expect(read(host(f), t.id, assignment)).toHaveLength(2)
    expect(acknowledge(host(f), t.id, assignment, ['m1'])).toEqual(['m1'])
    expect(waiting(f.store, f.get(t.id)).map(message => message.id)).toEqual(['m2'])
    expect(acknowledge(host(f), t.id, assignment)).toEqual(['m2'])
    expect(list(f.store, f.get(t.id)).map(message => message.state)).toEqual(['delivered', 'delivered'])
    expect(read(host(f), t.id, assignment)).toEqual([])
  })

  it('does the same through the worker tools, and gives another Ticket\'s worker nothing', async () => {
    const f = start()
    const a = await f.ticket('r2a')
    const b = await f.ticket('r2b')
    const prompts = new Prompts(f.store, () => 1000, () => [])
    const tools = floorTools({ engine: f.engine, store: f.store, resources: { store: f.store, sources: new (await import('../src/sources/registry.ts')).SourceRegistry(() => f.store.settings(), f.board), prompts, promptVersion: () => prompts.current(), mayRead: () => true },
      sources: { claim: () => undefined }, sendReplies: async () => {} })
    leave(host(f), { ticket: a.id, text: 'for a only' })
    const call = async (who: CallerIdentity, name: string, args: unknown = {}) => {
      const result = await tools.call(who, name, args, new AbortController().signal)
      return { isError: result.isError, text: result.content[0]!.text, value: result.isError ? {} : JSON.parse(result.content[0]!.text) as Record<string, unknown> }
    }
    expect((await call(identity(f, b.id), 'orchestrator_inbox_read')).value).toEqual({ messages: [] })
    const got = await call(identity(f, a.id), 'orchestrator_inbox_read')
    expect(got.value).toMatchObject({ messages: [{ id: 'm1', from: 'person', text: 'for a only' }] })
    const acked = await call(identity(f, a.id), 'orchestrator_inbox_ack', { ids: ['m1'] })
    expect(acked.value).toEqual({ acknowledged: ['m1'] })
    expect(list(f.store, f.get(a.id))[0]!.state).toBe('delivered')
    expect(await call(identity(f, b.id), 'orchestrator_inbox_ack', { ids: ['m1'] })).toMatchObject({ isError: true, text: expect.stringMatching(/not in this worker's inbox/) })
  })

  it('never lets a message of an obsolete Assignment into its replacement', async () => {
    const f = start()
    const t = await f.ticket('r3')
    const first = latestAssignment(f.get(t.id))!.id
    leave(host(f), { ticket: t.id, text: 'for the first worker' })
    await f.report(t.id, 'failed', 'gave up')
    f.engine.retryTicket(t.id)
    await f.settle()
    const second = latestAssignment(f.get(t.id))!.id
    expect(second).not.toBe(first)
    expect(read(host(f), t.id, second)).toEqual([])
    expect(list(f.store, f.get(t.id))[0]!.state).toBe('superseded')
    expect(waiting(f.store, f.get(t.id))).toEqual([])
    expect(f.hc.sends(f.binding(t.id)!.address!).filter(call => call.args[1] === DOORBELL)).toHaveLength(0)
  })
})

describe('an unacknowledged message needs the person', () => {
  it('shows in needs-me and in the needs-me view until the worker acknowledges it', async () => {
    const f = start()
    const t = await f.ticket('n1')
    const assignment = latestAssignment(f.get(t.id))!.id
    expect(needsMe(f.store, { idleNudgeMax: 99 })).toEqual([])
    leave(host(f), { ticket: t.id, text: 'check the config' })
    await f.settle()
    const item = needsMe(f.store, { idleNudgeMax: 99 })
    expect(item).toMatchObject([{ id: t.id, why: ['mailWaiting'], mail: 1 }])
    const view = runView(f.store.db, 'needs-me', { nudgeMax: 99 }, id => f.get(id))
    const why = view.columns.indexOf('why')
    expect(view.rows.map(row => [row[view.columns.indexOf('id')], row[why]])).toEqual([[t.id, 'mailWaiting']])
    read(host(f), t.id, assignment)
    expect(needsMe(f.store, { idleNudgeMax: 99 })).toHaveLength(1)
    acknowledge(host(f), t.id, assignment)
    expect(needsMe(f.store, { idleNudgeMax: 99 })).toEqual([])
    expect(runView(f.store.db, 'needs-me', { nudgeMax: 99 }, id => f.get(id)).rows).toEqual([])
  })

  it('drops out of needs-me with its Ticket', async () => {
    const f = start()
    const t = await f.ticket('n2')
    leave(host(f), { ticket: t.id, text: 'unread' })
    await f.report(t.id, 'ready', 'done')
    f.engine.stopTicket(t.id, 'canceled')
    expect(needsMe(f.store, { idleNudgeMax: 99 })).toEqual([])
    expect(f.store.get(KV.hc.binding(latestAssignment(f.get(t.id))!.id))).toBeDefined()
  })
})
