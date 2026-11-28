// The agency on every Ticket and worker: a Ticket records the agency its Trigger came from (the master agency when it names none),
// whichever executor runs it, and its worker starts in that agency's folder with the agency's id in its hc labels. The master
// agency's worker starts in its Ticket's own folder instead, since the agency's folder is the home folder. A store written
// before the field existed is `packages/store/test/store.spec.ts`'s.
import { mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { latestAssignment, type Trigger } from '@factory-floor/core'
import { FakeHc, reportingAgent } from '@factory-floor/hc/fake'
import { KV, Store } from '@factory-floor/store'
import { FloorComposition, type ExecutorFactory } from '../src/app/composition.ts'
import { HcExecutor } from '../src/executor/hc-executor.ts'
import { DEFAULT_TUNABLES } from '../src/executor/recipes.ts'
import { SettingsSchema } from '../src/policy.ts'
import { directKind, sayTrigger } from '../src/sources/direct.ts'
import { intentDir, IntentReader, intentKind } from '../src/sources/intent.ts'
import { DIRECT_SETTINGS, said, testFloor } from './composition-fixture.ts'
import { AGENT, followFake } from './hc-harness.ts'
import { readRoots } from './intent-agencies.ts'
import { newDirectory, testMachine } from './fixture.ts'

const cleanup: (() => Promise<void>)[] = []
afterEach(async () => { for (const step of cleanup.splice(0)) await step() })

/** The floor of `rule-admission.spec.ts`: the hc executor over FakeHc, admitting by rule, with the direct and intent Sources. */
async function setup() {
  const directory = newDirectory()
  const store = new Store(join(directory, 'orchestrator.sqlite')).useSettings(SettingsSchema)
  store.saveSettings({})
  const hc = new FakeHc()
  hc.program('fake-agent', reportingAgent())
  const machine = testMachine(directory, { recipes: { agent: AGENT }, defaultRecipe: 'agent' })
  const factory: ExecutorFactory = host => new HcExecutor(host, { hc, controlSocket: join(directory, 'control.sock'), tunables: { ...DEFAULT_TUNABLES, stopGraceSeconds: 0 },
    follow: handlers => followFake(hc, handlers, host.masterId), environment: () => ({ PATH: '/usr/bin' }) })
  const floor = new FloorComposition({ store, machine, executor: factory, passMs: 3_600_000 })
  cleanup.push(async () => { await floor.stop(); store.close(); rmSync(directory, { recursive: true, force: true }) })
  await floor.ready
  floor.sources.register(directKind())
  floor.sources.register(intentKind(readRoots([])))
  const settle = async () => { for (let i = 0; i < 6; i++) { await hc.flush(); await floor.idle() } }
  const ticketOf = (trigger: Trigger) => {
    const decision = store.decisions.byThread(`${trigger.threads[0]!.source}:${trigger.threads[0]!.id}`).at(-1)
    return decision?.ticketId ? store.tickets.get(decision.ticketId)! : undefined
  }
  return { floor, store, hc, settle, ticketOf, directory }
}

describe('the agency of a Ticket and its worker', () => {
  it('starts the worker of a Ticket from a file in an agency\'s Intent folder in that agency\'s folder, with the agency in its labels', async () => {
    const { floor, store, hc, settle, directory } = await setup()
    // The agency `design`, as the core's agencies service names it under the home directory `directory`.
    const design = join(directory, 'design')
    mkdirSync(intentDir({ agencyRoot: design }), { recursive: true })
    writeFileSync(join(intentDir({ agencyRoot: design }), 'new-logo.md'), '# New logo\n\nDraw it.\n\n## Done means\n\nThe logo is drawn.\n')
    const intents = new IntentReader(floor.context({ kind: 'intent', health: ['intent'] }), readRoots([design], directory), { info: () => {}, warn: () => {} })
    expect(await intents.poll()).toBe(1)
    await settle()
    const [ticket] = store.tickets.list()
    expect(ticket).toMatchObject({ title: 'New logo', agency: 'design' })
    const binding = store.get(KV.hc.binding(latestAssignment(ticket!)!.id))!
    const terminal = hc.peek(binding.address!)
    expect([binding.cwd, terminal.cwd]).toEqual([design, design])
    expect(terminal.labels['floor.agency']).toBe('design')
    // Its brief (the last argv word, as a recipe with no {brief} gets it) names that folder as where it works.
    const run = hc.calls.filter(call => call.method === 'run').at(-1)!.args[0] as { argv: string[]; cwd: string }
    expect(run.cwd).toBe(design)
    expect(run.argv.at(-1)).toContain(`- Work in ${design}, the directory you were started in.`)
  })

  it('starts the worker of a master agency Intent in its Ticket\'s own folder under the work root, not in the home folder', async () => {
    const { floor, store, hc, settle, directory } = await setup()
    // The master agency is the home directory `directory` itself, which is also the floor's state directory here.
    mkdirSync(intentDir({ agencyRoot: directory }), { recursive: true })
    writeFileSync(join(intentDir({ agencyRoot: directory }), 'tidy-notes.md'), '# Tidy notes\n\nTidy them.\n\n## Done means\n\nThe notes are tidy.\n')
    const intents = new IntentReader(floor.context({ kind: 'intent', health: ['intent'] }), readRoots([directory], directory), { info: () => {}, warn: () => {} })
    expect(await intents.poll()).toBe(1)
    await settle()
    const [ticket] = store.tickets.list()
    expect(ticket).toMatchObject({ title: 'Tidy notes', agency: 'master' })
    // The Ticket's own folder, `<state>/work/<name>`, as a typed request's worker gets.
    const own = ticket!.execution!.directory
    expect(dirname(own)).toBe(join(directory, 'work'))
    const binding = store.get(KV.hc.binding(latestAssignment(ticket!)!.id))!
    const terminal = hc.peek(binding.address!)
    expect([binding.cwd, terminal.cwd]).toEqual([own, own])
    expect(terminal.labels['floor.agency']).toBe('master')
    // Its brief says it works in that folder, and the Intent it quotes says where the agency's folder is.
    const brief = (hc.calls.filter(call => call.method === 'run').at(-1)!.args[0] as { argv: string[] }).argv.at(-1)!
    expect(brief).toContain(`- Work in ${own}, the directory you were started in.`)
    expect(brief).toContain(`> Agency folder: ${directory} (the home folder; you are started in a folder of your own instead)`)
  })

  it('gives a request that names no agency to the master agency, in its label and on its Ticket', async () => {
    const { floor, store, hc, settle, ticketOf } = await setup()
    const trigger = sayTrigger(floor.machine.owner, { text: 'Rename the build job' })
    floor.receive(trigger)
    await settle()
    const ticket = ticketOf(trigger)!
    expect(ticket.agency).toBe('master')
    expect(hc.peek(store.get(KV.hc.binding(latestAssignment(ticket)!.id))!.address!).labels['floor.agency']).toBe('master')
  })

  it('records the agency whichever executor runs the Ticket: the stand-in executor\'s Ticket has it too', async () => {
    const f = await testFloor({ settings: DIRECT_SETTINGS })
    cleanup.push(() => f.remove())
    f.floor.receive({ ...said('logo', 'Draw the logo'), meta: { agency: 'design' } })
    f.floor.receive(said('changelog', 'Tidy the changelog'))
    await f.floor.idle()
    expect(Object.fromEntries(f.store.tickets.list().map(ticket => [ticket.title, ticket.agency])))
      .toEqual({ 'Draw the logo': 'design', 'Tidy the changelog': 'master' })
  })
})
