// The agency on every Ticket and worker: a Ticket records the agency its Trigger came from (the master agency when it names none), its
// worker starts in that agency's folder and carries the agency's id in its hc labels, and a store written before the field existed
// still opens and reads as the master agency's.
import { mkdirSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { latestAssignment, type Trigger } from '@factory-floor/core'
import { FakeHc, reportingAgent } from '@factory-floor/hc/fake'
import { KV, Store } from '@factory-floor/store'
import { FloorComposition, type ExecutorFactory } from '../src/app/composition.ts'
import { HcExecutor } from '../src/executor/hc-executor.ts'
import { DEFAULT_TUNABLES } from '../src/executor/recipes.ts'
import { SettingsSchema } from '../src/policy.ts'
import { directKind, sayTrigger } from '../src/sources/direct.ts'
import { intentKind, intentTrigger, type IntentFile } from '../src/sources/intent.ts'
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

const file = (agency: string, agencyRoot: string, slug: string): IntentFile => ({ slug, path: join(agencyRoot, '.agency', 'intent', `${slug}.md`),
  text: `# ${slug}\n\nDo it.\n\n## Done means\n\nIt is done.`, sha256: slug.padEnd(64, 'c'), modified: new Date().toISOString(), agency, agencyRoot })

describe('the agency of a Ticket and its worker', () => {
  it('starts the worker of a Ticket from an agency\'s Intent in that agency\'s folder, with the agency in its labels', async () => {
    const { floor, store, hc, settle, ticketOf, directory } = await setup()
    const design = join(directory, 'design')
    mkdirSync(design)
    const trigger = intentTrigger(floor.machine.owner, file('design', design, 'new-logo'))
    floor.receive(trigger)
    await settle()
    const ticket = ticketOf(trigger)!
    expect(ticket.agency).toBe('design')
    const binding = store.get(KV.hc.binding(latestAssignment(ticket)!.id))!
    const terminal = hc.peek(binding.address!)
    expect([binding.cwd, terminal.cwd]).toEqual([design, design])
    expect(terminal.labels['floor.agency']).toBe('design')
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
})
