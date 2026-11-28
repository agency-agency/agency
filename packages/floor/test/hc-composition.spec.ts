// The hc executor inside F8's composition, as the service wires it (`executor: host => new HcExecutor(host, …)`): a request
// admitted by rule that names a recipe runs as an hc terminal on FakeHc, the worker's report ends the Ticket, and its terminal goes.
import { rmSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { latestAssignment } from '@factory-floor/core'
import { LABEL } from '@factory-floor/hc'
import { FakeHc, reportingAgent } from '@factory-floor/hc/fake'
import { KV, Store } from '@factory-floor/store'
import { FloorComposition, type ExecutorFactory } from '../src/app/composition.ts'
import { HcExecutor } from '../src/executor/hc-executor.ts'
import { DEFAULT_TUNABLES } from '../src/executor/recipes.ts'
import { SettingsSchema } from '../src/policy.ts'
import { DIRECT_SETTINGS, said } from './composition-fixture.ts'
import { newDirectory, testMachine } from './fixture.ts'
import { AGENT, followFake } from './hc-harness.ts'

describe('hc executor in the composition', () => {
  const cleanup: (() => Promise<void>)[] = []
  afterEach(async () => { for (const step of cleanup.splice(0)) await step() })

  it('runs a rule-admitted Ticket under the recipe its request named, to completed, and removes its terminal', async () => {
    const directory = newDirectory()
    const store = new Store(join(directory, 'orchestrator.sqlite')).useSettings(SettingsSchema)
    store.saveSettings(DIRECT_SETTINGS)
    const hc = new FakeHc()
    hc.program('fake-agent', reportingAgent())
    const machine = testMachine(directory, { recipes: { 'stand-in': { ...AGENT, argv: ['other-agent'] }, agent: AGENT } })
    // No stop grace: the report's stop runs at once, so the spec needs no clock.
    const factory: ExecutorFactory = host => new HcExecutor(host, { hc, controlSocket: join(directory, 'control.sock'), tunables: { ...DEFAULT_TUNABLES, stopGraceSeconds: 0 },
      follow: handlers => followFake(hc, handlers, host.masterId), environment: () => ({ PATH: '/usr/bin' }) })
    const floor = new FloorComposition({ store, machine, executor: factory, passMs: 3_600_000 })
    cleanup.push(async () => { await floor.stop(); store.close(); rmSync(directory, { recursive: true, force: true }) })
    await floor.ready

    floor.receive({ ...said('1', 'Rename the build job'), meta: { recipe: 'agent' } })
    await floor.idle()
    const ticketId = store.tickets.list()[0]!.id
    for (let i = 0; i < 5; i++) { await hc.flush(); await floor.idle() }
    const assignment = latestAssignment(store.tickets.get(ticketId)!)!
    const binding = store.get(KV.hc.binding(assignment.id))!
    expect(binding).toMatchObject({ state: 'running', recipe: 'agent', ticket: ticketId })
    expect(hc.peek(binding.address!).argv[0]).toBe('fake-agent')
    expect(hc.peek(binding.address!).labels[LABEL.id]).toBe(floor.masterId)
    expect(floor.workers.list().map(worker => worker.worker)).toEqual([binding.name])
    // A turn reaches the Engine from the event stream, well before the 30 s poll.
    hc.terminal(binding.address!).status('working').status('done')
    for (let i = 0; i < 5; i++) { await hc.flush(); await floor.idle() }
    expect(latestAssignment(store.tickets.get(ticketId)!)!.idleAt).toBeDefined()

    floor.engine.report(ticketId, { state: 'ready', summary: 'Renamed.' })
    for (let i = 0; i < 5; i++) { await hc.flush(); await floor.idle() }
    expect(store.tickets.get(ticketId)!.ended?.outcome).toBe('completed')
    expect(store.get(KV.hc.binding(assignment.id))).toMatchObject({ state: 'ended', ended: { verdict: 'stopped' } })
    expect(store.get(KV.hc.binding(assignment.id))!.removedAt).toBeDefined()
    expect(floor.workers.list()).toEqual([])
  })

  it('gives a worker the floor\'s standing instructions in its brief, and records the prompt revision it works under', async () => {
    const directory = newDirectory()
    const store = new Store(join(directory, 'orchestrator.sqlite')).useSettings(SettingsSchema)
    store.saveSettings(DIRECT_SETTINGS)
    const hc = new FakeHc()
    hc.program('fake-agent', reportingAgent())
    const machine = testMachine(directory, { recipes: { agent: AGENT } })
    const factory: ExecutorFactory = host => new HcExecutor(host, { hc, controlSocket: join(directory, 'control.sock'),
      follow: handlers => followFake(hc, handlers, host.masterId), environment: () => ({ PATH: '/usr/bin' }) })
    const floor = new FloorComposition({ store, machine, executor: factory, passMs: 3_600_000 })
    cleanup.push(async () => { await floor.stop(); store.close(); rmSync(directory, { recursive: true, force: true }) })
    await floor.ready
    const saved = floor.prompts.save({ ...floor.prompts.current().config, communication: 'Say it in one line.' }, 0, 'tool')

    floor.receive({ ...said('2', 'Rename the build job'), meta: { recipe: 'agent' } })
    await floor.idle()
    const ticketId = store.tickets.list()[0]!.id
    for (let i = 0; i < 5; i++) { await hc.flush(); await floor.idle() }
    const binding = store.get(KV.hc.binding(latestAssignment(store.tickets.get(ticketId)!)!.id))!
    // The recipe takes its brief as its last argument; the standing instructions close it.
    const brief = hc.peek(binding.address!).argv.at(-1)!
    expect(brief).toContain(`# Standing instructions (prompt revision ${String(saved.revision)})\n`)
    expect(brief).toContain('## Communication\nSay it in one line.')
    // The sections the worker tools' descriptions point at, and the Ticket's own execution environment.
    for (const section of ['## replies\n', '## work\n', 'orchestrator_thread_unrelated', `AGENCY_TICKET = "${ticketId}"`]) expect(brief).toContain(section)
    expect(brief.toLowerCase()).not.toContain('candidate cards')
    // The worker works under the revision its brief carried, also once a later revision is saved.
    expect(store.get(KV.sessions.prompts(`worker-${ticketId}`))).toEqual([saved.revision])
    floor.prompts.save({ ...saved.config, communication: 'Say less.' }, saved.revision, 'tool')
    expect(floor.promptVersion(`worker-${ticketId}`).revision).toBe(saved.revision)
  })
})
