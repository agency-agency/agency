// Admission by rule (`sources/rule-admission.ts`) on the composition as the service wires it: the hc executor over FakeHc and the
// default admission. A typed request from the owner, an Intent and a scheduled occurrence become Assignments with no
// decision call; any other candidate is ignored with its reason; more Tickets than the old ceiling all launch.
import { rmSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { z } from 'zod'
import { latestAssignment, reasonText, type AssessmentOutcome, type Reason, type Strength, type Trigger } from '@factory-floor/core'
import { LABEL } from '@factory-floor/hc'
import { FakeHc, reportingAgent } from '@factory-floor/hc/fake'
import { KV, Store } from '@factory-floor/store'
import { FloorComposition, type ExecutorFactory } from '../src/app/composition.ts'
import { HcExecutor } from '../src/executor/hc-executor.ts'
import { DEFAULT_TUNABLES } from '../src/executor/recipes.ts'
import { SettingsSchema } from '../src/policy.ts'
import { directKind, say, sayTrigger } from '../src/sources/direct.ts'
import { intentKind, intentTrigger, type IntentFile } from '../src/sources/intent.ts'
import { admitByRule, requestTicketName } from '../src/sources/rule-admission.ts'
import { scheduledKind, scheduledTrigger, type OccurrenceRecord } from '../src/sources/scheduled.ts'
import { readRoots } from './intent-agencies.ts'
import { ALICE, SOURCE, message, newDirectory, testMachine } from './fixture.ts'
import { AGENT, followFake } from './hc-harness.ts'

const OWNER = { id: 'test-owner' }
const RECORD: OccurrenceRecord = { v: 1, kind: 'schedule', namespace: 'master', item: 'nightly-notes', name: 'Nightly notes', cwd: '/tmp', due: '2026-11-27T02:00:00.000Z',
  missed: 0, revision: 'abcdef012345', text: 'Summarise the day.', by: 'heartbeat', at: '2026-11-27T02:00:01.000Z' }
/** A scoped Intent file of the agency `agency`, at `/agency`, as the intent Source reads it. */
const INTENT_FILE: IntentFile = { slug: 'say-hello', path: '/agency/.agency/intent/say-hello.md', text: '# Say hello\n\nWrite one line.\n\n## Done means\n\nOne line.',
  sha256: 'a'.repeat(64), modified: '2026-11-27T00:00:00Z', agency: 'agency', agencyRoot: '/agency' }
const reasonOf = (outcome: AssessmentOutcome) => outcome.reason as Reason
/** A candidate of `triggers` as the gate judged it: explicit unless said. */
const candidate = (triggers: Trigger[], strength: Strength = 'explicit') => ({ triggers, strength })
const occurrence = (extra: Partial<OccurrenceRecord> = {}, name = 'master~nightly-notes@2026-11-27T02:00:00Z') =>
  scheduledTrigger({ ...RECORD, ...extra }, name, { missed: 0 })

describe('the rule', () => {
  it('accepts the owner\'s typed request, titled by its first line, and says why', () => {
    const outcome = admitByRule(candidate([sayTrigger(OWNER, { text: '# Tidy the changelog\n\nOne line per release.' }, '2026-11-27T00:00:00Z')]), OWNER)
    expect(outcome).toMatchObject({ kind: 'accept', title: 'Tidy the changelog', name: 'tidy-the-changelog' })
    expect(reasonText(reasonOf(outcome))).toMatch(/Typed by the owner test-owner on direct/)
  })

  it('names the worktree by up to four words of the title, from the first all-letters one, within 32 characters', () => {
    expect(requestTicketName('Tidy the changelog for 2026 and more')).toBe('tidy-the-changelog-for')
    expect(requestTicketName('2026: rename the build job')).toBe('rename-the-build-job')
    expect(requestTicketName('Internationalization localization')).toBe('internationalization')
    expect(requestTicketName('x'.repeat(40))).toBe('x'.repeat(32))
    expect(requestTicketName('42 / 1999')).toBe('work')
  })

  it('accepts a scoped Intent the owner wrote, titled by its heading, and a scheduled occurrence, titled by namespace and item', () => {
    expect(admitByRule(candidate([intentTrigger(OWNER, INTENT_FILE)]), OWNER)).toMatchObject({ kind: 'accept', title: 'Say hello', name: 'say-hello' })
    const outcome = admitByRule(candidate([occurrence()]), OWNER)
    expect(outcome).toMatchObject({ kind: 'accept', title: 'master:nightly-notes' })
    expect(reasonText(reasonOf(outcome))).toMatch(/scheduled occurrence is due/)
  })

  it('titles an Intent with no heading by its slug', () => {
    const outcome = admitByRule(candidate([intentTrigger(OWNER, { ...INTENT_FILE, text: 'Write one line.\n\n## Done means\n\nOne line.' })]), OWNER)
    expect(outcome).toMatchObject({ kind: 'accept', title: 'say-hello' })
  })

  it('ignores an Intent version its Source did not mark scoped, and says it waits for a Done means section', () => {
    const scoped = intentTrigger(OWNER, INTENT_FILE)
    const outcome = admitByRule(candidate([{ ...scoped, meta: { ...scoped.meta, scoped: false } }]), OWNER)
    expect(outcome).toMatchObject({ kind: 'ignore' })
    expect(reasonText(reasonOf(outcome))).toMatch(/^Not admitted by rule: an Intent is admitted once it is scoped.*this came from intent\./)
  })

  it('ignores anything else and names where it came from: another sender, a bot, a message of a listed person', () => {
    const stranger = { ...sayTrigger(OWNER, { text: 'do it' }), actor: { source: 'direct', id: 'someone-else' } }
    const bot: Trigger = { ...message('b', 'build failed'), human: false, actor: { source: SOURCE, id: 'ci-bot' } }
    for (const trigger of [stranger, bot, message('a', '@floor please')]) {
      const outcome = admitByRule(candidate([trigger]), OWNER)
      expect(outcome).toMatchObject({ kind: 'ignore' })
      expect(reasonText(reasonOf(outcome))).toMatch(/^Not admitted by rule: .*this came from (direct|test)\./)
    }
  })

  it('ignores the owner\'s own words on a candidate the Policy judged inferred, which the Engine would refuse to accept', () => {
    const outcome = admitByRule(candidate([sayTrigger(OWNER, { text: 'do it' })], 'inferred'), OWNER)
    expect(outcome).toMatchObject({ kind: 'ignore' })
    expect(reasonText(reasonOf(outcome))).toMatch(/^Not admitted by rule: the Policy judged this request inferred.*this came from direct\./)
  })

  it('takes the latest admitted Trigger of a batch', () => {
    const first = sayTrigger(OWNER, { text: 'first thing', id: 'one' }, '2026-11-27T00:00:00Z')
    const second = sayTrigger(OWNER, { text: 'second thing', id: 'two' }, '2026-11-27T00:01:00Z')
    expect(admitByRule(candidate([first, message('x', 'noise'), second]), OWNER)).toMatchObject({ kind: 'accept', title: 'second thing' })
  })
})

describe('the composition admits by rule', () => {
  const cleanup: (() => Promise<void>)[] = []
  afterEach(async () => { for (const step of cleanup.splice(0)) await step() })

  /**
   * The floor of `hc-composition.spec.ts`, with the default admission and no sender listed in the settings. `programs` runs
   * first, so a program it registers wins over the reporting agent.
   */
  async function setup(settings: unknown = {}, programs?: (hc: FakeHc) => void) {
    const directory = newDirectory()
    const store = new Store(join(directory, 'orchestrator.sqlite')).useSettings(SettingsSchema)
    store.saveSettings(settings)
    const hc = new FakeHc()
    programs?.(hc)
    hc.program('fake-agent', reportingAgent())
    const machine = testMachine(directory, { recipes: { agent: AGENT, other: { ...AGENT, use_when: 'a request that names it' } }, defaultRecipe: 'agent' })
    const factory: ExecutorFactory = host => new HcExecutor(host, { hc, controlSocket: join(directory, 'control.sock'), tunables: { ...DEFAULT_TUNABLES, stopGraceSeconds: 0 },
      follow: handlers => followFake(hc, handlers, host.masterId), environment: () => ({ PATH: '/usr/bin' }) })
    const floor = new FloorComposition({ store, machine, executor: factory, passMs: 3_600_000 })
    cleanup.push(async () => { await floor.stop(); store.close(); rmSync(directory, { recursive: true, force: true }) })
    await floor.ready
    floor.sources.register(directKind())
    floor.sources.register(intentKind(readRoots([directory])))
    floor.sources.register(scheduledKind({ inbox: '', doneMaxAgeDays: 0, doneMaxCount: 0 }))
    const settle = async () => { for (let i = 0; i < 6; i++) { await hc.flush(); await floor.idle() } }
    const ticketOf = (trigger: Trigger) => {
      const decision = store.decisions.byThread(`${trigger.threads[0]!.source}:${trigger.threads[0]!.id}`).at(-1)
      return { decision, ticket: decision?.ticketId ? store.tickets.get(decision.ticketId) : undefined }
    }
    return { floor, store, hc, settle, ticketOf, directory }
  }

  it('turns the owner\'s typed request into a running Assignment with no decision call and no candidate waiting', async () => {
    const { floor, store, hc, settle, ticketOf } = await setup()
    const trigger = sayTrigger(floor.machine.owner, { text: 'Rename the build job' })
    floor.receive(trigger)
    await settle()
    const { decision, ticket } = ticketOf(trigger)
    expect(decision).toMatchObject({ kind: 'accept', strength: 'explicit' })
    expect(reasonText(decision!.reason)).toMatch(/Typed by the owner/)
    expect(ticket).toMatchObject({ title: 'Rename the build job' })
    expect(store.threads.get(`${trigger.threads[0]!.source}:${trigger.threads[0]!.id}`)).not.toHaveProperty('evaluating')
    const binding = store.get(KV.hc.binding(latestAssignment(ticket!)!.id))!
    expect(binding).toMatchObject({ state: 'running', recipe: 'agent', ticket: ticket!.id })
    expect(hc.peek(binding.address!).labels[LABEL.id]).toBe(floor.masterId)
  })

  it('admits a scoped Intent the owner wrote the same way, titled by its heading, and starts its worker in the agency\'s root', async () => {
    const { floor, store, hc, settle, ticketOf, directory } = await setup()
    const trigger = intentTrigger(floor.machine.owner, { ...INTENT_FILE, agencyRoot: directory, sha256: 'b'.repeat(64), modified: new Date().toISOString() })
    floor.receive(trigger)
    await settle()
    const { decision, ticket } = ticketOf(trigger)
    expect(decision).toMatchObject({ kind: 'accept', strength: 'explicit' })
    expect(ticket).toMatchObject({ title: 'Say hello' })
    expect(latestAssignment(ticket!)!.state).toBe('running')
    const binding = store.get(KV.hc.binding(latestAssignment(ticket!)!.id))!
    expect([binding.cwd, hc.peek(binding.address!).cwd]).toEqual([directory, directory])
  })

  it('admits a scheduled occurrence although the Policy lists nobody and the mode is observe, and keeps its Mandate while its Source listens', async () => {
    const { floor, store, settle, ticketOf } = await setup()
    expect(store.settings().eval.mode).toBe('observe')
    const trigger = occurrence({ recipe: 'agent' })
    expect(floor.receive(trigger)).not.toBe('filtered')
    await settle()
    const { decision, ticket } = ticketOf(trigger)
    expect(decision).toMatchObject({ kind: 'accept', strength: 'explicit' })
    expect(ticket).toMatchObject({ title: 'master:nightly-notes' })
    expect(latestAssignment(ticket!)!.state).toBe('running')
    expect(floor.policy().revalidate(ticket!.mandate)).toBe(true)
  })

  it('ignores a message of a person the Policy lists, who is not the owner, and says why', async () => {
    const { floor, settle, ticketOf } = await setup({ policy: { sources: { [SOURCE]: { allowed: [ALICE] } } } })
    floor.sources.register({ kind: SOURCE, title: { en: 'Test', zh: 'Test' }, description: { en: 'test', zh: 'test' }, schema: z.object({}),
      fields: [], health: [], scope: () => ({ listened: true, observed: false, row: 'test' }) })
    const trigger = message('1', '@floor please do it')
    floor.receive(trigger)
    await settle()
    const { decision, ticket } = ticketOf(trigger)
    expect(decision).toMatchObject({ kind: 'ignore', strength: 'explicit' })
    expect(reasonText(decision!.reason)).toMatch(/^Not admitted by rule: .*this came from test\./)
    expect(ticket).toBeUndefined()
  })

  it('launches every admitted Ticket, however many: more than the old ceiling of 16 all run on the one recipe', async () => {
    const { floor, store, hc, settle } = await setup()
    const triggers = Array.from({ length: 24 }, (_, n) => sayTrigger(floor.machine.owner, { text: `Job number ${n}`, id: `job${n}` }))
    for (const trigger of triggers) floor.receive(trigger)
    await settle()
    const bindings = store.tickets.list().map(ticket => store.get(KV.hc.binding(latestAssignment(ticket)!.id)))
    expect(bindings).toHaveLength(24)
    expect(bindings.every(binding => binding?.state === 'running')).toBe(true)
    expect(hc.calls.filter(call => call.method === 'run')).toHaveLength(24)
    expect(floor.executor.workers?.()).toMatchObject({ running: 24, held: [] })
    expect(floor.workers.list()).toHaveLength(24)
  })

  it('runs a request under the recipe it names, and one that names none under the default', async () => {
    const { floor, store, settle, ticketOf } = await setup()
    const named = sayTrigger(floor.machine.owner, { text: 'Run this one elsewhere', id: 'named', recipe: 'other' })
    const plain = sayTrigger(floor.machine.owner, { text: 'Run this one as usual', id: 'plain' })
    floor.receive(named)
    floor.receive(plain)
    await settle()
    const recipeOf = (trigger: Trigger) => store.get(KV.hc.binding(latestAssignment(ticketOf(trigger).ticket!)!.id))?.recipe
    expect([recipeOf(named), recipeOf(plain)]).toEqual(['other', 'agent'])
  })

  it('keeps first come, first served: requests that arrive together are admitted in the order they arrived, and each launches', async () => {
    const { floor, store, hc, settle } = await setup()
    const words = ['alpha', 'bravo', 'charlie', 'delta', 'echo', 'foxtrot']
    for (const word of words) floor.receive(sayTrigger(floor.machine.owner, { text: `Task ${word}`, id: word }))
    await settle()
    const accepted = store.db.prepare(`SELECT value ->> '$.ticketId' AS ticket FROM decision WHERE value ->> '$.kind' = 'accept' ORDER BY rowid`).all() as { ticket: string }[]
    expect(accepted.map(row => store.tickets.get(row.ticket)!.title)).toEqual(words.map(word => `Task ${word}`))
    // Launches are taken in that order too, a few in flight at once, so their terminals may start in any order among those.
    const briefs = hc.calls.filter(call => call.method === 'run').map(call => /Task (\w+)/.exec(String((call.args[0] as { argv: string[] }).argv.at(-1)))?.[1])
    expect(briefs.toSorted()).toEqual(words)
  })

  it('gives what the owner says to a Ticket to that Ticket, and admits no second one for it', async () => {
    const { floor, store, settle, ticketOf } = await setup()
    const first = sayTrigger(floor.machine.owner, { text: 'Rename the build job', id: 'first' })
    floor.receive(first)
    await settle()
    const { ticket } = ticketOf(first)
    const sent = say(floor, { text: 'and the deploy job too', to: ticket!.id, id: 'second' })
    await settle()
    expect(store.tickets.list()).toHaveLength(1)
    expect(store.tickets.get(ticket!.id)!.inputs.some(input => input.kind === 'trigger' && input.triggerId === sent.trigger)).toBe(true)
    expect(store.decisions.byThread(sent.thread).map(decision => decision.kind)).toEqual(['ignore'])
  })

  it('admits no new Ticket for what the owner said to a Ticket a person stopped before its worker took it', async () => {
    // The worker of tests/e2e/lifecycle.sh's block step (`FAKE:silent hold`): idle, and it never takes up what is typed into it.
    const { floor, store, settle, ticketOf } = await setup({}, hc => hc.program('fake-agent', { start: terminal => terminal.status('idle', { app: 'fake-agent' }) }))
    const first = sayTrigger(floor.machine.owner, { text: 'Rename the build job', id: 'first' })
    floor.receive(first)
    await settle()
    const { ticket } = ticketOf(first)
    // tests/e2e/lifecycle.sh: a person answers a Ticket (`ticket resolve`, a say to it) and closes it once the answer is
    // typed into the worker, before the worker takes it up. The stopped Ticket lets the message go to Eval (a routed
    // Decision is not a settled one), and the rule must not read it as a new request.
    const sent = say(floor, { text: 'approved: go ahead with the migration', to: ticket!.id, id: 'answer' })
    await settle()
    floor.engine.stopTicket(ticket!.id, 'canceled')
    // The floor's next pass starts the Eval of the Thread whose Trigger waits again.
    floor.engine.evaluateDue()
    await settle()
    expect(store.tickets.list().map(item => item.title)).toEqual(['Rename the build job'])
    const last = store.decisions.byThread(sent.thread).at(-1)!
    expect(last.kind).toBe('ignore')
    expect(reasonText(last.reason)).toMatch(new RegExp(`said to Ticket ${ticket!.id}`))
  })
})
