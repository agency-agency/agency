/**
 * `runtime.workers` and `needs-me` on the composition: workers are read from their bindings (`hc-binding:` per Assignment,
 * `worker-binding:` for standing ones) joined with the live hc terminal (here `FakeHc`), and one predicate says what needs
 * the person: a blocked worker, a report waiting on a person, exhausted nudges, an open question, a fresh `would_accept`.
 */
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { latestAssignment, type Decision } from '@factory-floor/core'
import { floorLabels } from '@factory-floor/hc'
import { FakeHc } from '@factory-floor/hc/fake'
import { KV, type HcBinding, type Store } from '@factory-floor/store'
import { decisionNeedsMe, needsMe, ticketNeedsMe, WOULD_ACCEPT_MS } from '../src/app/needs-me.ts'
import { floorEstate, type Estate } from '../src/estate.ts'
import { intentDir, intentKind } from '../src/sources/intent.ts'
import { runView } from '../src/views-sql.ts'
import { DIRECT_SETTINGS, said, testClock, testFloor } from './composition-fixture.ts'
import { BRAIN_TOOLS, WORKER_TOOLS } from './tools-host.ts'

type Floor = Awaited<ReturnType<typeof testFloor>>

/** Accepts a person's request on `floor` and returns its Ticket id and running Assignment id. */
async function running(floor: Floor, id: string): Promise<{ ticketId: string; assignmentId: string }> {
  const f = floor.floor
  f.receive(said(id, `request ${id}`))
  await f.idle()
  const evalId = f.assessor.pending().find(candidate => candidate.triggers[0]!.id === `direct:${id}`)!.evalId
  const ticketId = f.assessor.decideFromPerson(evalId, { kind: 'accept', title: `Request ${id}`, scope: 'a test', reason: 'asked' }).ticketId!
  await f.idle()
  return { ticketId, assignmentId: latestAssignment(floor.store.tickets.get(ticketId)!)!.id }
}
function bind(store: Store, assignmentId: string, binding: Partial<HcBinding> = {}): HcBinding {
  const value: HcBinding = { executor: 'hc', core: 'fake-core-1', address: 't1', name: 'fl-request-a1', recipe: 'stand-in', harness: 'claude',
    cwd: '/tmp', frozen: { argv: ['claude'], env: [] }, state: 'running', launchedAt: new Date().toISOString(), inputIds: [], ...binding }
  store.set(KV.hc.binding(assignmentId), value)
  return value
}

describe('workers and needs-me', () => {
  let floor: Floor | undefined
  afterEach(async () => { await floor?.remove(); floor = undefined })

  it('says a Ticket whose worker is blocked needs the person, and shows the worker blocked', async () => {
    floor = await testFloor({ settings: DIRECT_SETTINGS })
    const { ticketId, assignmentId } = await running(floor, '1')
    expect(floor.floor.needsMe()).toEqual([])
    bind(floor.store, assignmentId, { lastStatus: 'blocked' })
    expect(floor.floor.needsMe()).toEqual([{ kind: 'ticket', id: ticketId, title: 'Request 1', why: ['blocked'], worker: 'fl-request-a1', address: 't1' }])
    expect(floor.floor.workers.list()).toEqual([expect.objectContaining({ worker: 'fl-request-a1', role: 'worker', state: 'blocked',
      ticket: ticketId, assignment: assignmentId, harness: 'claude' })])
  })

  it('joins bindings with the live hc terminal, and trusts no address of another core', async () => {
    const hc = new FakeHc()
    const peek = (address: string) => { try { return hc.peek(address) } catch { return undefined } }
    floor = await testFloor({ settings: DIRECT_SETTINGS, extra: { terminal: (address, core) => hc.coreId === core ? peek(address) : undefined } })
    const { ticketId, assignmentId } = await running(floor, '2')
    const terminal = await hc.run({ argv: ['claude'], cwd: '/tmp', env: {}, name: 'fl-request-two-a1', outlive_parent: true, no_parent: true,
      no_notify: true, labels: floorLabels({ masterId: floor.floor.masterId, ticket: ticketId, assignment: assignmentId, role: 'worker' }) })
    bind(floor.store, assignmentId, { address: terminal.address, core: hc.coreId, name: 'fl-request-two-a1', lastStatus: 'working' })
    const workers = floor.floor.workers
    expect(workers.get('fl-request-two-a1')?.state).toBe('running')
    hc.reportStatus(terminal.address, 'blocked', { kind: 'permission' })
    expect(workers.get(terminal.address)?.state).toBe('blocked')
    hc.reportStatus(terminal.address, 'idle')
    expect(workers.get(terminal.address)?.state).toBe('idle')
    // A replaced core means the address names nothing: the binding's own last status is all the floor knows.
    hc.restartCore({ coreId: 'fake-core-2' })
    expect(workers.get('fl-request-two-a1')?.state).toBe('running')
    floor.store.set(KV.hc.binding(assignmentId), { ...floor.store.get(KV.hc.binding(assignmentId))!, state: 'ended' })
    expect(workers.list()).toEqual([])
    expect(workers.list({ all: true }).map(view => [view.worker, view.state])).toEqual([['fl-request-two-a1', 'ended']])
    expect(workers.get('fl-request-two-a1')?.state).toBe('ended')
  })

  it('lists standing workers first, with their role, by name and by address', async () => {
    floor = await testFloor({ settings: DIRECT_SETTINGS })
    floor.store.set(KV.workers.binding('brain'), { worker: 'brain', core: 'fake-core-1', address: 't9', recipe: 'claude', harness: 'claude',
      cwd: '/home', role: 'brain', restore: 'fresh', sessionId: 's-1', boundAt: new Date().toISOString() })
    const { assignmentId } = await running(floor, '3')
    bind(floor.store, assignmentId, { address: 't2' })
    expect(floor.floor.workers.list().map(view => [view.worker, view.role])).toEqual([['brain', 'brain'], ['fl-request-a1', 'worker']])
    expect(floor.floor.workers.get('t9')).toEqual({ worker: 'brain', role: 'brain', address: 't9', core: 'fake-core-1', recipe: 'claude',
      harness: 'claude', cwd: '/home', sessionId: 's-1', state: 'running' })
    expect(floor.floor.workers.get('nobody')).toBeUndefined()
  })

  it('says why each Ticket needs the person: a report waiting on them, exhausted nudges, an open question', async () => {
    floor = await testFloor({ settings: DIRECT_SETTINGS })
    const first = await running(floor, '4')
    const second = await running(floor, '5')
    const third = await running(floor, '6')
    const f = floor.floor
    f.engine.report(first.ticketId, { state: 'blocked', summary: 'Needs a login to the registry' })
    bind(floor.store, second.assignmentId, { nudges: 2, address: 't5', name: 'fl-five-a1' })
    f.engine.report(third.ticketId, { state: 'progress', summary: 'Working on it', question: 'Which branch should I use?' })
    const items = new Map(f.needsMe().map(item => [item.id, item.why]))
    expect(items.get(first.ticketId)).toEqual(['waitsForPerson'])
    expect(items.get(second.ticketId)).toEqual(['nudgesExhausted'])
    expect(floor.store.tickets.get(third.ticketId)!.attention?.question).toBe('Which branch should I use?')
    expect(items.get(third.ticketId)).toEqual(['attention'])
    // A third nudge budget counts too: with idleNudgeMax 3 two nudges are not enough.
    expect(ticketNeedsMe(floor.store.tickets.get(second.ticketId)!, floor.store.get(KV.hc.binding(second.assignmentId)), { idleNudgeMax: 3 })).toEqual([])
  })

  it('shows an observe-mode would_accept Decision for a day, unless dismissed', async () => {
    floor = await testFloor({ settings: DIRECT_SETTINGS })
    const now = Date.now()
    const decision = (id: string, at: number, extra: Partial<Decision> = {}): Decision => ({ id, evalId: `e-${id}`, threadKey: `direct:say-${id}`,
      triggerIds: [`direct:${id}`], policyVersion: 'v', at: new Date(at).toISOString(), kind: 'ignore', reason: [{ code: 'observed', values: { text: 'fits' } }],
      strength: 'inferred', audit: { would_accept: true, proposal: { title: `Proposal ${id}` } }, ...extra })
    floor.store.atomic(() => {
      floor!.store.decisions.save(decision('fresh', now - 60_000))
      floor!.store.decisions.save(decision('old', now - WOULD_ACCEPT_MS - 60_000))
      floor!.store.decisions.save(decision('dismissed', now - 60_000, { dismissed: true }))
      floor!.store.decisions.save(decision('plain', now - 60_000, { audit: {} }))
    })
    expect(needsMe(floor.store, { now })).toEqual([{ kind: 'decision', id: 'fresh', thread: 'direct:say-fresh', at: new Date(now - 60_000).toISOString(),
      why: ['wouldAccept'], title: 'Proposal fresh' }])
    expect(decisionNeedsMe(decision('fresh', now - 60_000), { now: now + WOULD_ACCEPT_MS })).toBe(false)
  })

  it('agrees with the needs-me view: the same Tickets and Decisions, for the same reasons, at any idleNudgeMax', async () => {
    // The Engine stamps a report and a Ticket's input with its own clock, not the Trigger's `at`: the test moves that clock, so
    // the person's answer lands strictly after the failed report instead of in the same millisecond on a fast host.
    const clock = testClock(Date.now())
    floor = await testFloor({ settings: DIRECT_SETTINGS, clock })
    const f = floor.floor
    const store = floor.store
    const now = clock.ms
    const blocked = await running(floor, 'b1')
    const answered = await running(floor, 'b2')
    const terminalBlocked = await running(floor, 'b3')
    const nudgedTwice = await running(floor, 'b4')
    const nudgedOnce = await running(floor, 'b5')
    const asked = await running(floor, 'b6')
    const ended = await running(floor, 'b7')
    const plain = await running(floor, 'b8')
    const many = await running(floor, 'b9')
    f.engine.report(blocked.ticketId, { state: 'blocked', summary: 'Needs a login' })
    f.engine.report(answered.ticketId, { state: 'failed', summary: 'The build broke' })
    // The person answers on the Ticket's own Thread after the failed report: it no longer waits for them.
    clock.advance(1000)
    f.receive({ ...said('b2-answer', 'try again on main', clock.now()), threads: [{ source: 'direct', id: 'say-b2' }] })
    await f.idle()
    const answeredTicket = store.tickets.get(answered.ticketId)!
    expect([answeredTicket.ended, latestAssignment(answeredTicket)!.report?.state]).toEqual([undefined, 'failed'])
    expect(answeredTicket.inputs.some(input => input.kind === 'trigger' && input.triggerId === 'direct:b2-answer')).toBe(true)
    bind(store, terminalBlocked.assignmentId, { name: 'fl-b3-a1', address: 't3', lastStatus: 'blocked' })
    bind(store, nudgedTwice.assignmentId, { name: 'fl-b4-a1', address: 't4', nudges: 2 })
    bind(store, nudgedOnce.assignmentId, { name: 'fl-b5-a1', address: 't5', nudges: 1 })
    f.engine.report(asked.ticketId, { state: 'progress', summary: 'Working', question: 'Which branch?' })
    bind(store, ended.assignmentId, { name: 'fl-b7-a1', address: 't7', state: 'ended', lastStatus: 'blocked', nudges: 9 })
    bind(store, plain.assignmentId, { name: 'fl-b8-a1', address: 't8', lastStatus: 'working' })
    f.engine.report(many.ticketId, { state: 'blocked', summary: 'Stuck', question: 'May I push?' })
    bind(store, many.assignmentId, { name: 'fl-b9-a1', address: 't9', lastStatus: 'blocked', nudges: 3 })
    const decision = (id: string, at: number, extra: Partial<Decision> = {}): Decision => ({ id, evalId: `e-${id}`, threadKey: `direct:say-${id}`,
      triggerIds: [`direct:${id}`], policyVersion: 'v', at: new Date(at).toISOString(), kind: 'ignore', reason: [{ code: 'observed', values: { text: 'fits' } }],
      strength: 'inferred', audit: { would_accept: true, proposal: { title: `Proposal ${id}` } }, ...extra })
    store.atomic(() => {
      store.decisions.save(decision('fresh', now - 60_000))
      store.decisions.save(decision('old', now - WOULD_ACCEPT_MS - 60_000))
      store.decisions.save(decision('dismissed', now - 60_000, { dismissed: true }))
      store.decisions.save(decision('plain', now - 60_000, { audit: {} }))
      store.decisions.save(decision('accepted', now - 60_000, { kind: 'accept' }))
    })
    const fromPredicate = (idleNudgeMax: number) => needsMe(store, { now, idleNudgeMax }).map(item => `${item.id} ${item.why.join(',')}`).sort()
    const fromView = (nudgeMax: number) => {
      const view = runView(store.db, 'needs-me', { now, nudgeMax, limit: 1000 }, id => store.tickets.get(id))
      const at = (column: string) => view.columns.indexOf(column)
      return view.rows.map(row => `${String(row[at('id')])} ${String(row[at('why')])}`).sort()
    }
    for (const max of [1, 2, 3, 4]) expect(fromView(max), `idleNudgeMax ${String(max)}`).toEqual(fromPredicate(max))
    // And what both say at the default ladder of two.
    expect(fromPredicate(2)).toEqual([`${blocked.ticketId} waitsForPerson`, `${terminalBlocked.ticketId} blocked`, `${nudgedTwice.ticketId} nudgesExhausted`,
      `${asked.ticketId} attention`, `${many.ticketId} waitsForPerson,attention,blocked,nudgesExhausted`, 'fresh wouldAccept'].sort())
  })

  it('offers the brain set to the brain, the worker set to the current Assignment\'s worker, and none to a person', async () => {
    floor = await testFloor({ settings: DIRECT_SETTINGS })
    const { ticketId, assignmentId } = await running(floor, '7')
    const tools = floor.floor.tools
    expect(tools.list({ role: 'brain', worker: 'brain' }).tools.map(tool => tool.name)).toEqual(BRAIN_TOOLS)
    expect(tools.list({ role: 'worker', worker: 'fl-request-a1', ticket: ticketId, assignment: assignmentId }).tools.map(tool => tool.name))
      .toEqual(WORKER_TOOLS)
    expect(tools.list({ role: 'person' })).toMatchObject({ tools: [], none: expect.stringContaining('A person has no orchestrator tools') })
    // The brain's eval tools reach the composition's QueueAssessor: a person's explicit request is routed, not assessed.
    floor.floor.receive(said('8', 'please fix the typo'))
    await floor.floor.idle()
    const result = await tools.call({ role: 'brain', worker: 'brain' }, 'orchestrator_eval', { trigger_id: 'direct:8' }, new AbortController().signal)
    expect(result).toMatchObject({ isError: true, content: [{ text: expect.stringContaining('orchestrator_route') }] })
  })

  it('answers the brain\'s orchestrator_estate with the floor\'s estate (what agency status --estate reads), and gives it no one else', async () => {
    floor = await testFloor({ settings: DIRECT_SETTINGS })
    const f = floor.floor
    const root = join(floor.directory, 'agency')
    mkdirSync(intentDir({ agencyRoot: root }), { recursive: true })
    writeFileSync(join(intentDir({ agencyRoot: root }), 'tidy-docs.md'), '# Tidy the docs\n\n## Done means\n\nThe docs are tidy.\n')
    f.sources.register(intentKind({ agencies: [root], pollSeconds: 30 }))
    const { ticketId, assignmentId } = await running(floor, '9')
    bind(floor.store, assignmentId)
    const signal = new AbortController().signal
    const answer = await f.tools.call({ role: 'brain', worker: 'brain' }, 'orchestrator_estate', {}, signal)
    expect(answer.isError).toBeUndefined()
    const estate = JSON.parse(answer.content[0]!.text) as Estate
    const { at: _at, ...same } = await floorEstate(f)
    expect({ ...estate, at: undefined }).toEqual({ ...same, at: undefined })
    // The stand-in executor reports no CONWIP, so the work in process is the floor's running worker, and nothing caps it.
    expect(estate.floor).toEqual({ max: null, running: 1, idle: null })
    expect(estate.recipes).toEqual([{ recipe: 'stand-in', harness: 'stand-in', cap: null, running: 1, idle: null, limit: null, use_when: 'tests' }])
    expect(estate.intents).toMatchObject({ source: 'on', directory: intentDir({ agencyRoot: root }), worked: 0, skipped: 0 })
    expect(estate.intents.open.map(row => [row.slug, row.state, row.title])).toEqual([['tidy-docs', 'unread', 'Tidy the docs']])
    // It takes no arguments, and it is the brain's only: a worker and a person are refused.
    expect(await f.tools.call({ role: 'brain', worker: 'brain' }, 'orchestrator_estate', { all: true }, signal)).toMatchObject({ isError: true })
    const worker = { role: 'worker' as const, worker: 'fl-request-a1', ticket: ticketId, assignment: assignmentId }
    expect(f.tools.list(worker).tools.map(tool => tool.name)).not.toContain('orchestrator_estate')
    expect(await f.tools.call(worker, 'orchestrator_estate', {}, signal)).toMatchObject({ isError: true,
      content: [{ text: expect.stringContaining('no tool orchestrator_estate') }] })
    expect(await f.tools.call({ role: 'person' }, 'orchestrator_estate', {}, signal)).toMatchObject({ isError: true })
  })
})
