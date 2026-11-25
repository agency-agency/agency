/** The event log: rows written in the Engine's own transaction, read back in order, and pruned by age and count. */
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { Engine, type Assessor, type Candidate, type DomainEvent, type Policy, type Trigger } from '@factory-floor/core'
import { domainEventRow } from '../src/events.ts'
import { Store } from '../src/store.ts'

let directory: string
let store: Store
beforeEach(() => { directory = mkdtempSync(join(tmpdir(), 'floor-events-')); store = new Store(join(directory, 'orchestrator.sqlite')) })
afterEach(() => { store.close(); rmSync(directory, { recursive: true, force: true }) })

const said = (id: string): Trigger => ({ id, source: 'direct', threads: [{ source: 'direct', id: 'tom' }], actor: { source: 'direct', id: 'tom' },
  human: true, at: '2026-11-26T00:00:00.000Z', text: `please ${id}`, meta: {} })
/** An Engine over the Store whose `emit` hook appends each DomainEvent to the log, as the orchestrator wires it. */
function engine(emit: (event: DomainEvent) => void = event => { store.appendEvent(domainEventRow(event)) }) {
  const candidates: Candidate[] = []
  const assessor: Assessor = { request: candidate => { candidates.push(candidate) } }
  const policy: Policy = { version: 'v1', paused: false, evalTimeoutMs: 60_000, gate: () => ({ admissible: true, strength: 'explicit', basis: { via: 'listed' } }),
    revalidate: () => true, admitsInferred: () => false }
  const engine = new Engine({ repo: store, policy: () => policy, scope: { scope: () => ({ listened: true, observed: false }) }, assessor,
    executor: { start: () => {}, deliver: () => {}, stop: () => {} }, outbox: { send: () => {}, status: () => undefined, withdraw: () => {} }, emit })
  return { engine, candidates }
}
const accept = { kind: 'accept', title: 'Do it', scope: 'small', reason: 'asked' } as const

it('writes the ticket.created event in the transaction that creates the Ticket', () => {
  const { engine: e, candidates } = engine()
  e.receive(said('1'))
  e.evaluateDue()
  const evalId = candidates[0]!.evalId
  // Undo the accept with the transaction around it: the Ticket and its event go together.
  expect(() => store.atomic(() => {
    e.decide('1', { ...accept, evalId })
    expect(store.read.events({ type: 'ticket.created' })).toHaveLength(1)
    throw new Error('undone')
  })).toThrow('undone')
  expect([store.tickets.list(), store.read.events({ type: 'ticket.created' })]).toEqual([[], []])
  const decision = e.decide('1', { ...accept, evalId })
  const [ticket] = store.tickets.list()
  expect(ticket?.decisionId).toBe(decision.id)
  expect(store.read.events({ ticket: ticket!.id }).map(row => row.type)).toEqual(['thread.subscribed', 'ticket.created'])
  expect(store.read.events({ type: 'ticket.created' })).toEqual([expect.objectContaining({ ticket: ticket!.id,
    data: { ticketId: ticket!.id, decisionId: decision.id, strength: 'explicit' } })])
  expect(store.read.events().map(row => row.type)).toEqual(['trigger.received', 'eval.started', 'decision.recorded', 'thread.subscribed',
    'ticket.created'])
})

it('rolls back the command when appending its event fails, so no change goes unrecorded', () => {
  const { engine: e, candidates } = engine(event => {
    if (event.type === 'ticket.created') throw new Error('event log full')
    store.appendEvent(domainEventRow(event))
  })
  e.receive(said('1'))
  e.evaluateDue()
  expect(() => e.decide('1', { ...accept, evalId: candidates[0]!.evalId })).toThrow('event log full')
  expect(store.tickets.list()).toEqual([])
  expect(store.read.events().map(row => row.type)).toEqual(['trigger.received', 'eval.started'])
})

it('keeps each row\'s ids, reads after a seq and newest first, and prunes by age and then by count without reusing a seq', () => {
  const day = 86_400_000, now = Date.parse('2026-11-26T00:00:00.000Z')
  const at = (days: number) => new Date(now - days * day).toISOString()
  const seqs = [
    store.appendEvent({ type: 'hc.cut', at: at(40), ticket: 't1', data: { reason: 'holder_lost' } }),
    store.appendEvent({ type: 'ticket.ended', at: at(10), ticket: 't1', thread: 'direct:tom', data: {} }),
    store.appendEvent({ type: 'hc.nudge', at: at(2), run: 'r1', data: { nudges: 1 } }),
    store.appendEvent({ type: 'hc.nudge', at: at(1), run: 'r1', data: { nudges: 2 } }),
  ]
  expect(seqs).toEqual([1, 2, 3, 4])
  expect(store.read.events({ after: 1, limit: 2 }).map(row => row.seq)).toEqual([2, 3])
  expect(store.read.events({ run: 'r1' }).map(row => row.data)).toEqual([{ nudges: 1 }, { nudges: 2 }])
  expect(store.read.events({ ticket: 't1', type: 'ticket.ended' })).toEqual([{ seq: 2, type: 'ticket.ended', at: at(10), ticket: 't1',
    thread: 'direct:tom', data: {} }])
  expect(store.read.recentEvents(2).map(row => row.seq)).toEqual([4, 3])
  // 30 days drops the oldest; 2 rows then drops the next.
  expect(store.pruneEvents({ days: 30, rows: 2 }, now)).toBe(2)
  expect(store.read.events().map(row => row.seq)).toEqual([3, 4])
  expect(store.appendEvent({ type: 'hc.cut', at: at(0), data: null })).toBe(5)
})
