// What a scheduled item did (`agency scheduled outcomes`): each occurrence with the Ticket or run it became and how that ended,
// read over the records of a real floor host: the workflow Source's runs, and Tickets decided as a rule decides them.
import { copyFileSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { key, threadKey } from '@factory-floor/core'
import { SettingsSchema } from '../../src/policy.ts'
import { occurrenceRef, scheduledOutcomes } from '../../src/scheduled-outcomes.ts'
import { Config, readInbox, scheduledKind, workflowStarter } from '../../src/sources/scheduled.ts'
import { newDirectory } from '../fixture.ts'
import { FIXTURE, until, workflowHost, type WorkflowHost } from './workflow-host.ts'

const directories: string[] = [], hosts: WorkflowHost[] = [], lifetimes: AbortController[] = []
afterEach(async () => {
  for (const lifetime of lifetimes.splice(0)) lifetime.abort()
  for (const host of hosts.splice(0)) await host.stop().catch(() => {})
  for (const directory of directories.splice(0)) rmSync(directory, { recursive: true, force: true })
})

/** Settings of a floor that offers each occurrence as a candidate, where the composition's rule decides it; here the test does. */
const OFFERED = SettingsSchema.parse({ eval: { mode: 'auto' },
  policy: { rules: [{ id: 'scheduled-work', name: 'Scheduled work', enabled: true, instruction: 'A due occurrence runs.' }], sources: { scheduled: { admission: { occurrence: { unlistedUnaddressed: 'inferred' } } } } } })
const NAMESPACE = 'agency/communications'
/** An occurrence record of the heartbeat's dialect; `due` is also what its file name carries. */
const record = (cwd: string, item: string, due: string, rest: Record<string, unknown>) => ({ v: 1, kind: 'schedule', namespace: NAMESPACE, item, name: item,
  cwd, due: `${due}:00.000Z`, missed: 0, revision: '5a1c7e9b3d20', by: 'scheduled-heartbeat', at: `${due}:04.000Z`, ...rest })
const nameOf = (item: string, due: string) => `agency+communications~${item}@${due.replace(/[-:]/g, '')}Z.json`
const triggerOf = (cwd: string, item: string, due: string) => key('scheduled', NAMESPACE, cwd, item, `${due}:00.000Z`)

async function floor() {
  const directory = newDirectory(); directories.push(directory)
  const work = join(directory, 'agency'), inbox = join(directory, 'inbox', 'scheduled')
  mkdirSync(join(work, 'flows'), { recursive: true }); mkdirSync(inbox, { recursive: true, mode: 0o700 })
  copyFileSync(FIXTURE, join(work, 'flows', 'fixture-3.workflow.js'))
  const h = workflowHost(directory, { settings: OFFERED }); hosts.push(h)
  await h.started
  h.sources.register(scheduledKind(Config({})))
  const lifetime = new AbortController(); lifetimes.push(lifetime)
  /** Drops the records, as the heartbeat does, and reads one round of the inbox. */
  const drop = (...records: ReturnType<typeof record>[]) => {
    for (const item of records) writeFileSync(join(inbox, nameOf(item.item, item.due.slice(0, 16))), JSON.stringify(item))
    return readInbox(h.context, inbox, { startWorkflow: workflowStarter(h.sources, lifetime.signal) })
  }
  return { h, work, drop }
}

describe('scheduled outcomes', () => {
  it('shows an occurrence that became a Ticket, an open one, a refused one, a queued one and a run, each with how it ended', async () => {
    const { h, work, drop } = await floor()
    const text = { text: 'Do the nightly work.' }
    const due = (day: string) => `2026-11-${day}T02:00`
    await drop(record(work, 'nightly', due('24'), text), record(work, 'tidy', due('25'), text), record(work, 'audit', due('26'), text), record(work, 'sweep', due('27'), text),
      record(work, 'nightly-flow', due('28'), { workflow: { script: 'flows/fixture-3.workflow.js', args: { tag: 't' } } }))

    // The rule's decisions, made here by the test: nightly's Ticket completes, tidy's stays open, audit is turned away, sweep waits.
    const nightly = h.accept(triggerOf(work, 'nightly', due('24')), { title: `${NAMESPACE}:nightly`, rules: ['scheduled-work'] })
    h.engine.report(nightly.id, { state: 'ready', summary: 'the nightly ran' })
    const tidy = h.accept(triggerOf(work, 'tidy', due('25')), { title: `${NAMESPACE}:tidy`, rules: ['scheduled-work'] })
    h.ignore(triggerOf(work, 'audit', due('26')), 'not now')
    await h.report('a1', 'alpha'); await h.report('a2', 'beta'); await h.report('b1', '{"a1":"alpha","a2":"beta"}')
    await until(() => h.runs.status()[0]!.state === 'completed')
    const [run] = h.runs.status()

    const answer = scheduledOutcomes(h.store, { now: () => new Date('2026-11-29T00:00:00Z') })
    expect(answer).toMatchObject({ at: '2026-11-29T00:00:00.000Z', more: false })
    expect(answer.occurrences.map(row => [row.item, row.state, row.outcome])).toEqual([
      ['nightly-flow', 'ended', 'completed'], ['sweep', 'queued', undefined], ['audit', 'refused', undefined], ['tidy', 'open', undefined], ['nightly', 'ended', 'completed']])
    const by = Object.fromEntries(answer.occurrences.map(row => [row.item, row]))
    expect(by['nightly']).toMatchObject({ agency: NAMESPACE, kind: 'schedule', due: '2026-11-24T02:00:00.000Z', missed: 0, became: { kind: 'ticket', id: nightly.id, title: `${NAMESPACE}:nightly` } })
    expect(by['nightly']!.ended_at).toBe(h.store.tickets.get(nightly.id)!.ended!.at)
    expect(by['tidy']).toMatchObject({ became: { kind: 'ticket', id: tidy.id } })
    expect(by['audit']!.reason).toContain('not now')
    expect(by['audit']!.became).toBeUndefined()
    expect(by['sweep']).toMatchObject({ reason: 'no Decision on it yet' })
    expect(by['nightly-flow']).toMatchObject({ became: { kind: 'run', id: run!.run_id, name: run!.name }, ended_at: run!.ended_at })
    // The run's own status names the occurrence, so the two meet from either side.
    expect(run!.occurrence).toEqual({ occurrence: by['nightly-flow']!.occurrence, trigger_id: by['nightly-flow']!.trigger_id, agency: NAMESPACE, item: 'nightly-flow',
      kind: 'schedule', due: '2026-11-28T02:00:00.000Z' })
  })

  it('lists one item\'s occurrences newest first, with the older ones counted, and an agency\'s items only', async () => {
    const { h, work, drop } = await floor()
    for (const day of ['24', '25', '26']) await drop(record(work, 'nightly', `2026-11-${day}T02:00`, { text: 'x' }))
    await drop(record(work, 'other', '2026-11-27T02:00', { text: 'x' }))
    const some = scheduledOutcomes(h.store, { item: 'nightly', limit: 2 })
    expect(some).toMatchObject({ item: 'nightly', more: true })
    expect(some.occurrences.map(row => row.due)).toEqual(['2026-11-26T02:00:00.000Z', '2026-11-25T02:00:00.000Z'])
    expect(scheduledOutcomes(h.store, { item: 'missing' }).occurrences).toEqual([])
    expect(scheduledOutcomes(h.store, { agency: 'agency/other' }).occurrences).toEqual([])
    expect(scheduledOutcomes(h.store, { agency: NAMESPACE }).occurrences).toHaveLength(4)
  })

  it('says an older record read with a later due one of its item was superseded, and a workflow whose run has not started is queued', async () => {
    const { h, work, drop } = await floor()
    await drop(record(work, 'nightly', '2026-11-24T02:00', { text: 'x' }), record(work, 'nightly', '2026-11-25T02:00', { text: 'x' }))
    const rows = scheduledOutcomes(h.store, { item: 'nightly' }).occurrences
    expect(rows.map(row => [row.due, row.state])).toEqual([['2026-11-25T02:00:00.000Z', 'queued'], ['2026-11-24T02:00:00.000Z', 'superseded']])
    expect(rows[0]!.missed).toBe(1)
    // A run that cannot start leaves its record in the inbox, to be tried again each round, so the occurrence is queued.
    await drop(record(work, 'flow', '2026-11-26T02:00', { workflow: { script: 'flows/none.workflow.js' } }))
    expect(scheduledOutcomes(h.store, { item: 'flow' }).occurrences.map(row => [row.state, row.reason])).toEqual([['queued', 'its workflow run has not started']])
    // A later due record of the item is read with the waiting one, which then never starts: the later one's run stands for both.
    await drop(record(work, 'flow', '2026-11-27T02:00', { workflow: { script: 'flows/fixture-3.workflow.js' } }))
    const flows = scheduledOutcomes(h.store, { item: 'flow' }).occurrences
    expect(flows.map(row => [row.due, row.state, row.became?.kind])).toEqual([['2026-11-27T02:00:00.000Z', 'open', 'run'], ['2026-11-26T02:00:00.000Z', 'superseded', undefined]])
    expect(flows[0]!.missed).toBe(1)
  })

  it('says a run that failed ended failed, with its error, and not that it completed', async () => {
    const { h, work, drop } = await floor()
    await drop(record(work, 'nightly-flow', '2026-11-24T02:00', { workflow: { script: 'flows/fixture-3.workflow.js' } }))
    const [started] = scheduledOutcomes(h.store, { item: 'nightly-flow' }).occurrences
    expect(started).toMatchObject({ state: 'open', became: { kind: 'run' } })
    h.runs.abort(started!.became!.id, 'stopped by hand')
    expect(scheduledOutcomes(h.store, { item: 'nightly-flow' }).occurrences).toMatchObject([
      { state: 'ended', outcome: 'failed', reason: 'aborted: stopped by hand', ended_at: expect.any(String), became: { kind: 'run', id: started!.became!.id } }])
  })

  it('never calls a manual run superseded: a later due record of its item does not stand for it', async () => {
    const { h, work, drop } = await floor()
    // A manual run whose script cannot be read waits in the inbox; a later due record of its item starts a run of its own.
    const manual = { kind: 'manual', run: '01JDZ8Q6V0ABCDEFGHJKMNPQRS', workflow: { script: 'flows/none.workflow.js' } }
    await drop(record(work, 'flow', '2026-11-26T03:00', manual))
    await drop(record(work, 'flow', '2026-11-27T02:00', { workflow: { script: 'flows/fixture-3.workflow.js' } }))
    expect(scheduledOutcomes(h.store, { item: 'flow' }).occurrences.map(row => [row.kind, row.state])).toEqual([['schedule', 'open'], ['manual', 'queued']])
  })

  it('keeps the Ticket an occurrence was accepted into when a later Decision on its Trigger ignores it as having started one', async () => {
    const { h, work, drop } = await floor()
    await drop(record(work, 'nightly', '2026-11-24T02:00', { text: 'x' }))
    const trigger = triggerOf(work, 'nightly', '2026-11-24T02:00')
    const ticket = h.accept(trigger, { title: `${NAMESPACE}:nightly`, rules: ['scheduled-work'] })
    h.engine.report(ticket.id, { state: 'ready', summary: 'ran' })
    // Requeued, the Trigger is ignored at once for having started a Ticket: that Decision is the newest on it, not what it became.
    expect(h.engine.reevaluate(trigger)).toBe(true)
    h.engine.evaluateDue()
    expect(h.store.decisions.byThread(threadKey(h.store.triggers.get(trigger)!.threads[0]!)).at(-1)?.kind).toBe('ignore')
    expect(scheduledOutcomes(h.store, { item: 'nightly' }).occurrences).toMatchObject([{ state: 'ended', outcome: 'completed', became: { kind: 'ticket', id: ticket.id } }])
  })

  it('names no occurrence for a run a person started', async () => {
    const { h, work } = await floor()
    const started = h.runs.startRun({ script: join(work, 'flows', 'fixture-3.workflow.js'), cwd: work })
    expect(h.runs.status(started.run_id)[0]!.occurrence).toBeUndefined()
    expect(occurrenceRef(h.store, undefined)).toBeUndefined()
    expect(occurrenceRef(h.store, 'no-such-trigger')).toBeUndefined()
  })
})
