// Derived from mecattaf/dsh-superagent-prototype@27e244b (MIT), tests/runtime.spec.ts
// Changed: the composition over a temp Store with a stand-in executor and a test clock: a person's request admitted by rule, the event rows, a restart, a pause; no DSH Runtime or Sessions, no brain and no queue.
/**
 * The composition (`app/composition.ts`) end to end on a real Store and Engine: a person's `direct` request is admitted by
 * rule with no agent and no person deciding it, the stand-in executor runs it to a completed Ticket, every step is an
 * `event` row, and a second composition on the same database takes the running Assignment over. A paused floor records a
 * request and admits it once processing resumes.
 */
import { afterEach, describe, expect, it } from 'vitest'
import { reasonText } from '@factory-floor/core'
import type { ExecutorHost } from '../src/app/composition.ts'
import { DIRECT_SETTINGS, said, testFloor } from './composition-fixture.ts'

type Floor = Awaited<ReturnType<typeof testFloor>>

describe('composition', () => {
  let floor: Floor | undefined
  afterEach(async () => { await floor?.remove(); floor = undefined })

  it('admits a direct request by rule into a Ticket the executor runs to completed, each step an event row', async () => {
    floor = await testFloor({ settings: DIRECT_SETTINGS })
    const { floor: f, store, executor } = floor
    expect(f.receive(said('2', 'Rename the build job\n\nThe CI job name.'))).toBe('stored')
    await f.idle()
    const [ticket] = store.tickets.list()
    expect(ticket).toMatchObject({ title: 'Rename the build job' })
    const ticketId = ticket!.id
    expect(executor.launched).toEqual([ticketId])
    expect(ticket!.execution?.name).toMatch(/^rename-the-build-job-[0-9a-z]{12}$/)
    expect(ticket!.assignments.map(item => item.state)).toEqual(['running'])
    // The Decision says a rule admitted it, and why.
    const [decision] = store.decisions.byThread('direct:say-2')
    expect(decision).toMatchObject({ kind: 'accept', ticketId })
    expect(reasonText(decision!.reason)).toMatch(/Typed by the owner/)

    const ended = f.engine.report(ticketId, { state: 'ready', summary: 'Renamed.' })
    expect(ended.ended?.outcome).toBe('completed')
    const events = store.read.events({})
    // A ready report that ends the Ticket ends its Assignment with it: core records the one `ticket.ended`.
    expect(events.map(event => event.type)).toEqual(['trigger.received', 'eval.started', 'decision.recorded', 'thread.subscribed',
      'ticket.created', 'assignment.started', 'ticket.ended'])
    // Every row from the accept on names its Ticket, and the log reads by Ticket.
    expect(events.slice(4).every(event => event.ticket === ticketId)).toBe(true)
    expect(store.read.events({ ticket: ticketId }).map(event => event.type)).toEqual(['thread.subscribed', 'ticket.created',
      'assignment.started', 'ticket.ended'])
  })

  it('ignores a request from anyone but the owner, and records why in the Decision', async () => {
    floor = await testFloor({ settings: DIRECT_SETTINGS })
    const { floor: f, store, executor } = floor
    f.receive({ ...said('3', 'do it'), actor: { source: 'direct', id: 'someone-else' } })
    await f.idle()
    expect(executor.launched).toEqual([])
    expect(store.tickets.list()).toEqual([])
    const [decision] = store.decisions.byThread('direct:say-3')
    expect(decision).toMatchObject({ kind: 'ignore' })
    expect(reasonText(decision!.reason)).toMatch(/not_a_member/)
  })

  it('takes a running Assignment over in a second composition on the same database', async () => {
    floor = await testFloor({ settings: DIRECT_SETTINGS })
    floor.floor.receive(said('4', 'Update the readme'))
    await floor.floor.idle()
    const ticketId = floor.store.tickets.list()[0]!.id
    const masterId = floor.floor.masterId
    expect(floor.store.tickets.get(ticketId)!.assignments.at(-1)!.state).toBe('running')

    await floor.restart()
    const { floor: f, store, executor } = floor
    expect(f.masterId).toBe(masterId)
    expect(executor.running()).toEqual([ticketId])
    expect(executor.launched).toEqual([])
    expect(floor.lines.at(-1)).toMatch(/^boot adopted=1 relaunched=0 cut=0 swept=0 runs_resumed=0 effects_due=\S+ open_tickets=1 evals=0$/)
    const ended = f.engine.report(ticketId, { state: 'ready', summary: 'Updated.' })
    expect(ended.ended?.outcome).toBe('completed')
    expect(store.read.events({ ticket: ticketId }).at(-1)?.type).toBe('ticket.ended')
  })

  it('runs the worker-launch waterfall before the executor runs a worker, and a listener that does not go on stops it', async () => {
    const seen: string[] = []
    floor = await testFloor({ extra: { waterfall: async (launch, next) => {
      seen.push(launch.worker)
      if (launch.worker === 'vetoed') return
      launch.argv.push('--session-id', 'abc'); launch.binding.sessionId = 'abc'
      await next()
    } } })
    const host: ExecutorHost = floor.executor.host
    const base = { env: {}, cwd: '/tmp', recipe: 'stand-in', harness: 'claude', binding: {} }
    const ran = await host.launch({ ...base, argv: ['claude'], worker: 'fl-one-a1' }, async launch => [...launch.argv, launch.binding.sessionId])
    expect(ran).toEqual(['claude', '--session-id', 'abc', 'abc'])
    await expect(host.launch({ ...base, argv: ['claude'], worker: 'vetoed' }, async () => 'ran')).rejects.toThrow('stopped the launch of vetoed')
    expect(seen).toEqual(['fl-one-a1', 'vetoed'])
  })

  it('prunes the event log at start through the event-prune effect, and stops idempotently', async () => {
    floor = await testFloor({ extra: { eventRetention: { days: 30, rows: 2 } } })
    const { store } = floor
    for (const type of ['a', 'b', 'c', 'd']) store.appendEvent({ type, at: new Date().toISOString(), data: {} })
    await floor.restart()
    await floor.floor.idle()
    expect(floor.store.read.events({}).map(event => event.type)).toEqual(['c', 'd'])
    const stopping = floor.floor.stop()
    expect(floor.floor.stop()).toBe(stopping)
    await stopping
    expect(floor.floor.closing()).toBe(true)
    expect(() => floor!.floor.receive(said('7', 'late'))).toThrow('Orchestrator is stopping')
  })

  it('holds admission while paused and admits the request once processing resumes', async () => {
    floor = await testFloor({ settings: { ...DIRECT_SETTINGS, paused: true } })
    const { floor: f, store, executor } = floor
    expect(f.paused()).toBe(true)
    expect(f.receive(said('8', 'Later please'))).toBe('stored')
    await f.idle()
    expect([store.tickets.list(), executor.launched]).toEqual([[], []])
    expect(await f.settings.pause(false, 'panel')).toEqual({ paused: false })
    await f.idle()
    expect(store.tickets.list().map(ticket => ticket.title)).toEqual(['Later please'])
    expect(executor.launched).toHaveLength(1)
  })
})
