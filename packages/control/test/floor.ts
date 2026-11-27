// A control server on a real socket in a temp dir, over the F5 fixture's Store and Engine, F13's tool sets, FakeHc, and the
// direct Source. The test plays the brain (it decides candidates) and stands in for the parts later WPs build: the assessor's
// person path decides through the Engine, the workers are read straight from the hc bindings, and the executor reports CONWIP
// holds the test sets.
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { vi } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import Commands from '@agency/commands'
import * as commandsSocket from '@agency/commands-socket'
import type { Outcome, Ticket } from '@factory-floor/core'
import { KV, type HcBinding, type WorkerBinding } from '@factory-floor/store'
import { FakeHc, reportingAgent } from '@factory-floor/hc/fake'
import { LABEL } from '@factory-floor/hc'
import type { ConwipHold } from '@factory-floor/floor/executor/port'
import type { WorkerView } from '@factory-floor/floor/runtime-types'
import { floorEstate } from '@factory-floor/floor/estate'
import { readFloorConfig, reloadRecipes, type LoadedConfig } from '@factory-floor/floor'
import { directKind } from '../../floor/src/sources/direct.ts'
import { floorHost, newDirectory } from '../../floor/test/fixture.ts'
import { toolsHost } from '../../floor/test/tools-host.ts'
import { ControlClient, issueToken } from '../src/index.ts'
import type { ControlFloor, ControlHc } from '../src/handlers/index.ts'
import { installControl, type ControlOptions } from '../src/plugin.ts'

export const MASTER = 'm-control-test'

/**
 * The core's command table and its socket on `path`, with the floor's rows, identities and worker-only socket installed on
 * them: what the `commands`, `commands-socket` and `control` rows make in a profile, without the rest of a Cordis profile.
 */
async function startControl(options: ControlOptions & { path: string }) {
  const ctx = new Context()
  new Commands(ctx)
  const fiber = ctx.plugin(commandsSocket, { path: options.path })
  await fiber
  const { path: _path, ...rest } = options
  const control = await installControl(ctx, rest)
  return { ...control, close: async () => { await control.close(); await fiber.dispose() } }
}

/** The workers as the bindings say, joined with nothing: the composition's `workers` does the hc join (F8). */
function bindingWorkers(store: ControlFloor['store']): ControlFloor['workers'] {
  const views = (all: boolean): WorkerView[] => [
    ...store.keys(KV.hc.binding).flatMap(key => {
      const binding = store.get(key)
      if (!binding?.address || (!all && binding.state === 'ended')) return []
      const assignment = key.slice(KV.hc.binding.prefix.length)
      const ticket = store.tickets.list().find(item => item.assignments.some(entry => entry.id === assignment))
      return [{ worker: binding.name, role: 'worker' as const, address: binding.address, core: binding.core, recipe: binding.recipe,
        harness: binding.harness ?? 'fake', cwd: binding.cwd ?? '/', assignment, ...ticket ? { ticket: ticket.id } : {},
        state: binding.state === 'ended' ? 'ended' as const : binding.lastStatus === 'blocked' ? 'blocked' as const : 'running' as const }]
    }),
    ...store.keys(KV.workers.binding).flatMap(key => {
      const binding = store.get(key)
      return binding ? [{ worker: binding.worker, role: binding.role, address: binding.address, core: binding.core, recipe: binding.recipe,
        harness: binding.harness ?? 'fake', cwd: binding.cwd ?? '/', state: 'running' as const }] : []
    }),
  ]
  return { list: options => views(!!options?.all), get: name => views(false).find(view => view.worker === name || view.address === name) }
}

export async function controlFloor() {
  const directory = newDirectory()
  const h = floorHost(directory)
  h.sources.register(directKind())
  // The brain's `orchestrator_estate` reads this control floor, as the composition's reads the composition (`floorEstate`).
  const tools = toolsHost(h, { estate: () => floorEstate(floor) })
  const fake = new FakeHc({ templates: [{ name: 'claude', description: 'Claude', command: 'claude' }] })
  fake.program(() => true, reportingAgent())
  const hc: ControlHc = {
    port: fake,
    state: { get connected() { return true }, get core() { return { id: fake.coreId, version: fake.version } }, why: null },
    terminal: address => { try { return fake.peek(address) } catch { return undefined } },
  }
  const holds: ConwipHold[] = []
  const reroute = vi.fn<(ticketId: string, recipe: string) => void>()
  // The floor.jsonc this floor started from, which `recipe.reload` reads again: the fixture's recipes, the stand-in with an argv.
  const configPath = join(directory, 'floor.jsonc')
  const configValue = { owner: h.machine.owner, defaultRecipe: h.machine.defaultRecipe, recipes: {
    'stand-in': { harness: 'stand-in', argv: ['stand-in'], reportsStatus: true, use_when: 'tests' },
    fake: { harness: 'fake', argv: ['node', 'fake-worker.mjs'], reportsStatus: true, use_when: 'tests', maxWorkers: 1 },
    claude: { harness: 'claude', template: 'claude', reportsStatus: true, use_when: 'real work' },
    ghost: { harness: 'ghost', template: 'ghost', use_when: 'never', cwd: '/nonexistent/ghost' } } }
  const writeConfig = (value: unknown) => { writeFileSync(configPath, typeof value === 'string' ? value : JSON.stringify(value, null, 2)) }
  writeConfig(configValue)
  const loaded = readFloorConfig(configPath, h.machine.stateDir)
  const config: LoadedConfig = { path: configPath, raw: loaded.raw }
  const machine = { ...h.machine, recipes: loaded.machine.recipes }
  const floor: ControlFloor = {
    masterId: MASTER,
    machine,
    reloadRecipes: () => reloadRecipes(machine, config),
    store: h.store, engine: h.engine, health: h.board.all as ControlFloor['health'], tools: tools.tools, settings: tools.host.settings,
    paused: () => h.store.settings().paused, receive: h.receive, sources: h.sources,
    executor: { activeCount: () => h.running().length, conwip: () => ({ max: 4, used: h.running().length, held: holds }), reroute },
    workers: bindingWorkers(h.store),
    assessor: {
      decideFromPerson: (evalId, outcome) => {
        const candidate = h.offered().find(item => item.evalId === evalId)
        if (!candidate) throw Object.assign(new Error(`no candidate under ${evalId}`), { kind: 'not_found' })
        const decision = h.engine.decide(candidate.triggers[0]!.id, outcome as Outcome)
        h.launch()
        return decision
      },
    },
  }
  const socketDir = mkdtempSync(join(tmpdir(), 'ctl-'))
  /** Internal failures the server saw: a spec expects none. */
  const errors: unknown[] = []
  const control = await startControl({ floor, hc, path: join(socketDir, 'floor.sock'), idleNudgeMax: 2, watchPollMs: 50, webPort: () => 4321,
    onError: error => { errors.push(error) } })
  const clients: ControlClient[] = []
  const connect = async (hello?: Record<string, unknown>) => {
    const client = await ControlClient.connect(control.path, { timeoutMs: 5000 })
    clients.push(client)
    if (hello) await client.call('hello', hello)
    return client
  }

  /** An accepted Ticket from a person's `say`, launched on the stand-in executor. */
  const ticket = async (text = 'tidy the changelog', name = 'tidy-changelog'): Promise<Ticket> => {
    const person = await connect()
    const said = await person.call<{ trigger: string }>('say', { text })
    const accepted = h.accept(said.trigger, { name, title: text })
    return h.store.tickets.get(accepted.id)!
  }
  /** Runs a fake terminal for `ticket`'s latest Assignment and writes its hc binding with a launch token. */
  const worker = async (of: Ticket, extra: Partial<HcBinding> = {}) => {
    const assignment = of.assignments.at(-1)!.id
    const name = `fl-${of.id.slice(0, 12)}-a${of.assignments.length}`
    const terminal = await fake.run({ argv: ['node', 'fake-worker.mjs'], cwd: '/', env: {}, outlive_parent: true, no_parent: true, no_notify: true, labels: { [LABEL.id]: MASTER, [LABEL.ticket]: of.id }, name })
    const token = await issueToken(join(directory, 'tokens'), assignment)
    h.store.set(KV.hc.binding(assignment), { executor: 'hc', core: fake.coreId, address: terminal.address, name, recipe: 'fake', frozen: { argv: [], env: [] },
      state: 'running', launchedAt: new Date().toISOString(), inputIds: [], tokenSha256: token.sha256, ...extra })
    return { name, address: terminal.address, assignment, token: token.token }
  }
  /** A standing brain worker with its own token. */
  const brain = async (role: WorkerBinding['role'] = 'brain') => {
    const terminal = await fake.run({ argv: ['claude'], cwd: '/', env: {}, outlive_parent: true, no_parent: true, no_notify: true, labels: { [LABEL.id]: MASTER, [LABEL.role]: role }, name: `fl-${role}` })
    const token = await issueToken(join(directory, 'tokens'), `standing-${role}`)
    h.store.set(KV.workers.binding(`fl-${role}`), { worker: `fl-${role}`, core: fake.coreId, address: terminal.address, recipe: 'claude', role,
      restore: 'fresh', boundAt: new Date().toISOString(), tokenSha256: token.sha256 })
    return { name: `fl-${role}`, address: terminal.address, token: token.token }
  }
  const close = async () => {
    for (const client of clients) client.close()
    await control.close()
    tools.stop()
    await h.stop()
    rmSync(directory, { recursive: true, force: true })
    rmSync(socketDir, { recursive: true, force: true })
  }
  return { h, fake, hc, floor, control, holds, reroute, errors, connect, ticket, worker, brain, close, directory, configPath, configValue, writeConfig }
}
export type ControlFixture = Awaited<ReturnType<typeof controlFloor>>
