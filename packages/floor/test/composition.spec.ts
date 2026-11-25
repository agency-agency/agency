// Derived from mecattaf/dsh-superagent-prototype@27e244b (MIT), tests/runtime.spec.ts
// Changed: the composition over a temp Store with a stand-in executor and a test clock: a person's request with no brain, a person's accept, the event rows, a restart, the reserved node rule; no DSH Runtime or Sessions.
/**
 * The composition (`app/composition.ts`) end to end on a real Store and Engine: a person's `direct` request waits for a
 * brain past the Eval timeout, a person accepts it, the stand-in executor runs it to a completed Ticket, every step is an
 * `event` row, a second composition on the same database takes the running Assignment over, and nobody may name the
 * reserved node rule.
 */
import { afterEach, describe, expect, it } from 'vitest'
import { AssessmentRefused, type CandidateCard } from '../src/app/assessor.ts'
import type { ExecutorHost } from '../src/app/composition.ts'
import { RUN_NODE_RULE } from '../src/sources/workflow-admission.ts'
import { DIRECT_SETTINGS, said, testClock, testFloor } from './composition-fixture.ts'

type Floor = Awaited<ReturnType<typeof testFloor>>
const HOUR = 3_600_000

describe('composition', () => {
  let floor: Floor | undefined
  afterEach(async () => { await floor?.remove(); floor = undefined })

  it('keeps a direct request a candidate past the Eval timeout while no brain is attached', async () => {
    const clock = testClock()
    floor = await testFloor({ settings: DIRECT_SETTINGS, clock })
    const { floor: f, store } = floor
    expect(f.receive(said('1', 'tidy the changelog', clock.now()))).toBe('stored')
    await f.idle()
    const [candidate] = f.assessor.pending()
    expect(candidate).toMatchObject({ strength: 'explicit', triggers: [{ id: 'direct:1' }] })
    expect(f.assessor.attached()).toBe(false)
    // The card waits in the assessment effect without a failure: no attempt is counted while no brain takes it.
    const row = store.db.prepare("SELECT attempts, error FROM effect WHERE kind = 'assessment'").get() as { attempts: number; error: string }
    expect(row).toEqual({ attempts: 0, error: '' })

    // Far past evalTimeoutMs (120 s by default): the Eval was never delivered, so it does not expire.
    clock.advance(5 * HOUR)
    await f.pump()
    await f.idle()
    expect(f.assessor.pending().map(item => item.evalId)).toEqual([candidate!.evalId])
    expect(store.read.events({}).map(event => event.type)).toEqual(['trigger.received', 'eval.started'])
  })

  it('lets a person accept a candidate into a Ticket the executor runs to completed, each step an event row', async () => {
    floor = await testFloor({ settings: DIRECT_SETTINGS })
    const { floor: f, store, executor } = floor
    f.receive(said('2', 'rename the build job'))
    await f.idle()
    const [candidate] = f.assessor.pending()
    const decision = f.assessor.decideFromPerson(candidate!.evalId, { kind: 'accept', title: 'Rename the build job', scope: 'the CI job name',
      reason: 'I asked for it', name: 'rename-build-job', recipe: 'stand-in' })
    expect(decision).toMatchObject({ kind: 'accept', audit: { by: 'person', recipe: 'stand-in' } })
    const ticketId = decision.ticketId!
    await f.idle()
    expect(executor.launched).toEqual([ticketId])
    const ticket = store.tickets.get(ticketId)!
    expect(ticket.execution?.name).toMatch(/^rename-build-job-[0-9a-z]{12}$/)
    expect(ticket.assignments.map(item => item.state)).toEqual(['running'])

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
    expect(f.assessor.pending()).toEqual([])
  })

  it('takes a running Assignment over in a second composition on the same database', async () => {
    floor = await testFloor({ settings: DIRECT_SETTINGS })
    floor.floor.receive(said('3', 'update the readme'))
    await floor.floor.idle()
    const ticketId = floor.floor.assessor.decideFromPerson(floor.floor.assessor.pending()[0]!.evalId,
      { kind: 'accept', title: 'Update the readme', scope: 'README.md', reason: 'asked' }).ticketId!
    await floor.floor.idle()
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

  it('refuses the reserved node rule from a person and from the brain', async () => {
    floor = await testFloor({ settings: { ...DIRECT_SETTINGS, eval: { mode: 'auto' } } })
    const { floor: f, store } = floor
    f.receive(said('4', 'fix the typo'))
    await f.idle()
    const [candidate] = f.assessor.pending()
    const refused = (() => {
      try { f.assessor.decideFromPerson(candidate!.evalId, { kind: 'accept', title: 'Typo', scope: 'docs', reason: 'run', rules: [RUN_NODE_RULE] }) }
      catch (error) { return error }
    })()
    expect(refused).toBeInstanceOf(AssessmentRefused)
    expect(refused).toMatchObject({ kind: 'forbidden', message: expect.stringContaining(RUN_NODE_RULE) })
    await expect(f.assessor.decide(candidate!.triggers[0]!.id, { decision: 'accept', title: 'Typo', scope: 'docs', reason: 'run',
      rule_assessments: [{ rule_id: RUN_NODE_RULE, matched: true, reason: 'node' }],
      direction: { implementation_requested: true, target_basis: 'specified', requires_design_decision: false, evidence: 'fix the typo' },
      worktree_name: 'fix-typo', intent_evidence: 'fix the typo' })).rejects.toThrow(AssessmentRefused)
    // Nothing was decided: the candidate still waits and no Decision row exists.
    expect(f.assessor.pending().map(item => item.evalId)).toEqual([candidate!.evalId])
    expect(store.db.prepare('SELECT COUNT(*) AS n FROM decision').get()).toEqual({ n: 0 })
  })

  it('refuses a person decision on an Eval that is not running, and an outcome that does not parse', async () => {
    floor = await testFloor({ settings: DIRECT_SETTINGS })
    const { floor: f } = floor
    expect(() => f.assessor.decideFromPerson('eval-none', { kind: 'ignore', reason: 'x' })).toThrow(expect.objectContaining({ kind: 'not_found' }))
    f.receive(said('5', 'look at this'))
    await f.idle()
    const evalId = f.assessor.pending()[0]!.evalId
    expect(() => f.assessor.decideFromPerson(evalId, { kind: 'accept', title: 'x' })).toThrow(expect.objectContaining({ kind: 'invalid_params' }))
    expect(f.assessor.decideFromPerson(evalId, { kind: 'ignore', reason: 'not now' }).kind).toBe('ignore')
  })

  it('hands a candidate to an attached brain once; its deadline starts then and the Eval expires into a requeue', async () => {
    const clock = testClock()
    floor = await testFloor({ settings: DIRECT_SETTINGS, clock })
    const { floor: f, store } = floor
    const cards: CandidateCard[] = []
    const detach = f.assessor.useDeliver(async (_candidate, card) => { cards.push(card) })
    expect(() => f.assessor.useDeliver(async () => {})).toThrow('A brain already takes the candidates')
    f.receive(said('6', 'bump the version', clock.now()))
    await f.idle()
    const [candidate] = f.assessor.pending()
    expect(cards).toEqual([expect.objectContaining({ kind: 'candidate', eval_id: candidate!.evalId, trigger_id: 'direct:6', strength: 'explicit' })])
    const thread = store.threads.get(candidate!.thread.key)!
    expect(thread.evaluating?.delivered).toBe(clock.now())
    clock.advance(HOUR)
    await f.pump()
    await f.idle()
    // The expired Eval queued its Trigger again (silently, as core does) and a fresh Eval took it to the brain.
    const started = store.read.events({ type: 'eval.started' }).map(event => (event.data as { evalId: string }).evalId)
    expect(started).toHaveLength(2)
    expect(cards.map(card => card.eval_id)).toEqual(started)
    detach()
    expect(f.assessor.attached()).toBe(false)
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

  it('holds evaluation while paused and hands the candidate to the brain once processing resumes', async () => {
    floor = await testFloor({ settings: { ...DIRECT_SETTINGS, paused: true } })
    const { floor: f } = floor
    const delivered: string[] = []
    f.assessor.useDeliver(async candidate => { delivered.push(candidate.triggers[0]!.id) })
    expect(f.paused()).toBe(true)
    expect(f.receive(said('8', 'later please'))).toBe('stored')
    await f.idle()
    expect([delivered, f.assessor.pending()]).toEqual([[], []])
    expect(await f.settings.pause(false, 'panel')).toEqual({ paused: false })
    await f.idle()
    expect(delivered).toEqual(['direct:8'])
  })
})
