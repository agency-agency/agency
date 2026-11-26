/**
 * The hc executor on a real Store and Engine over `FakeHc`, with one clock for the Engine, the effect queue and the
 * executor, so a spec can let hours pass. The test is the brain (it accepts candidates) and the worker's control client (it
 * reports through the Engine, as `agency report` does over the control socket).
 */
import { rmSync } from 'node:fs'
import { join } from 'node:path'
import { Engine, latestAssignment, type Candidate, type Ticket, type Trigger, type WorkerReport } from '@factory-floor/core'
import { floorFilter, type HcFeedHandlers } from '@factory-floor/hc'
import { FakeHc } from '@factory-floor/hc/fake'
import { Effects, HealthBoard, KV, Store, type HcBinding } from '@factory-floor/store'
import { HcExecutor, type HcExecutorOptions, type ResumeCounts } from '../src/executor/hc-executor.ts'
import { DEFAULT_TUNABLES, type ExecutorTunables } from '../src/executor/recipes.ts'
import type { Recipe } from '../src/machine.ts'
import { SettingsSchema, settingsPolicy } from '../src/policy.ts'
import type { WorkerLaunch, WorkerView } from '../src/runtime-types.ts'
import { SourceRegistry } from '../src/sources/registry.ts'
import { ALICE, SOURCE, message, newDirectory, testMachine } from './fixture.ts'

export const MASTER = 'floor-test'
export const START = Date.parse('2026-11-26T01:00:00.000Z')
/** The recipe every spec's worker runs unless it names another: a fake agent that takes its brief as its last argument. */
export const AGENT: Recipe = { harness: 'fake', argv: ['fake-agent', '--print'], env: { AGENT_MODE: 'test' }, passEnv: ['HOME', 'PATH', 'LANG'], reportsStatus: true,
  use_when: 'specs', caveat: '' }

export interface HcFloorOptions {
  maxWorkers?: number
  recipes?: Record<string, Recipe>
  defaultRecipe?: string
  tunables?: Partial<ExecutorTunables>
  hc?: FakeHc
  directory?: string
  clock?: { now: number }
  /** A `floor/worker-launch` listener: decorates the launch in place. */
  onLaunch?: (launch: WorkerLaunch) => void
  extra?: Partial<HcExecutorOptions>
}

/** A FakeHc subscription as the `hc` service's `subscribe` hands it to a consumer (snapshot, events, lost). */
export function followFake(hc: FakeHc, handlers: HcFeedHandlers, masterId = MASTER): () => void {
  let close: (() => void) | undefined
  let gone = false
  void hc.subscribe({ labels: floorFilter(masterId) }, item => {
    if (gone || item.type === 'heartbeat') return
    if (item.type === 'missed') handlers.snapshot(item.terminals, item.seq)
    else if (item.type === 'closed') handlers.lost?.(item.why)
    else handlers.event(item)
  }).then(sub => { close = sub.close; if (!gone) handlers.snapshot(sub.terminals, sub.seq) })
  return () => { gone = true; close?.() }
}

export function hcFloor(options: HcFloorOptions = {}) {
  const directory = options.directory ?? newDirectory()
  const clock = options.clock ?? { now: START }
  const now = () => clock.now
  const store = new Store(join(directory, 'floor.sqlite')).useSettings(SettingsSchema)
  if (!options.directory) {
    store.saveSettings({ eval: { mode: 'auto' }, policy: { sources: { [SOURCE]: { allowed: [ALICE] } } },
      executor: { maxWorkers: options.maxWorkers ?? 3 } })
  }
  const board = new HealthBoard()
  const effects = new Effects(store, board, now)
  const sources = new SourceRegistry(() => store.settings(), board)
  const recipes = options.recipes ?? { agent: AGENT }
  const machine = testMachine(directory, { recipes, defaultRecipe: options.defaultRecipe ?? Object.keys(recipes)[0]! })
  const hc = options.hc ?? new FakeHc({ now })
  const candidates: Candidate[] = []
  const relays: string[] = [], warnings: string[] = [], infos: string[] = [], launches: WorkerLaunch[] = []
  const started: WorkerView[] = [], ended: WorkerView[] = []
  const boot: Partial<ResumeCounts>[] = []
  const lifetime = new AbortController()
  const tunables: ExecutorTunables = { ...DEFAULT_TUNABLES, ...options.tunables }
  // The Engine is built after the executor, which reads it only when it runs.
  const late: { engine?: Engine } = {}
  const executor = new HcExecutor({
    get engine() { return late.engine! }, store, effects, health: board.claim('worker'), machine, masterId: MASTER, lifetime: lifetime.signal,
    brain: { relay: (_id, text) => { relays.push(text) } }, boot: { note: counts => { boot.push(counts) } },
    log: { info: (format, ...args) => { infos.push([format, ...args].join(' ')) }, warn: (format, ...args) => { warnings.push([format, ...args].join(' ')) }, error: (format, ...args) => { warnings.push([format, ...args].join(' ')) } },
    settings: () => store.settings(), closing: () => false, paused: () => store.settings().paused,
    ticketEnvironment: ticket => [{ key: 'AGENCY_TICKET_DIR', value: ticket.execution?.directory ?? '' }],
    launch: async (launch, run) => { options.onLaunch?.(launch); launches.push(structuredClone(launch)); return run(launch) },
    workerStarted: worker => { started.push(worker) }, workerEnded: worker => { ended.push(worker) },
  }, { hc, tunables, controlSocket: join(directory, 'control.sock'), follow: handlers => followFake(hc, handlers),
    environment: () => ({ HOME: directory, PATH: '/run/current-system/sw/bin:/nix/store/abc-node/bin', LANG: 'C.UTF-8' }), now, ...options.extra })
  const engine = late.engine = new Engine({ repo: store, scope: sources, policy: () => settingsPolicy(store.settings(), sources),
    assessor: { request: candidate => { candidates.push(candidate) } }, executor,
    outbox: { send: () => {}, status: () => undefined, withdraw: () => {} },
    prepareTicket: (ticket, outcome) => executor.prepare(ticket, outcome), now: () => new Date(clock.now).toISOString() })
  executor.install()
  executor.resume()
  effects.start()

  /** Lets every queued stream item and every runnable effect run, until nothing more moves. */
  async function settle(): Promise<void> {
    for (let i = 0; i < 4; i++) {
      await hc.flush()
      await effects.idle()
      await new Promise(resolve => setImmediate(resolve))
      await hc.flush()
      await effects.idle()
    }
  }
  /** Moves the clock on by `ms` in steps of at most `step`, letting due effects run at each. */
  async function advance(ms: number, step = 5_000): Promise<void> {
    for (let left = ms; left > 0; left -= step) {
      clock.now += Math.min(step, left)
      effects.kick()
      await settle()
    }
  }
  /** A person's request on its own Thread, accepted at once as the brain would; returns its Ticket. */
  async function ticket(id: string, options: { name?: string; meta?: Trigger['meta'] } = {}): Promise<Ticket> {
    const trigger = message(id, `@floor please do ${id}`, { at: new Date(clock.now).toISOString(), ...options.meta ? { meta: options.meta } : {} })
    engine.receive(trigger)
    engine.evaluateDue()
    const candidate = candidates.find(item => item.triggers.some(entry => entry.id === trigger.id))
    if (!candidate) throw new Error(`no candidate for ${trigger.id}`)
    const decision = engine.decide(trigger.id, { kind: 'accept', title: `Do ${id}`, scope: `Do ${id}`, reason: 'spec accept', rules: [],
      name: options.name ?? `do-${id}` })
    await settle()
    return store.tickets.get(decision.ticketId!)!
  }
  const get = (ticketId: string): Ticket => store.tickets.get(ticketId)!
  const binding = (ticketId: string, k?: number): HcBinding | undefined => {
    const t = get(ticketId)
    const assignment = k === undefined ? latestAssignment(t) : t.assignments[k - 1]
    return assignment && store.get(KV.hc.binding(assignment.id))
  }
  /** The worker's own report, as `agency report` makes it through the control socket. */
  async function report(ticketId: string, state: WorkerReport['state'], summary: string): Promise<Ticket> {
    const result = engine.report(ticketId, { state, summary })
    await settle()
    return result
  }
  async function stop(): Promise<void> {
    lifetime.abort(); executor.dispose(); await effects.drain(); store.close()
  }
  function remove(): void { rmSync(directory, { recursive: true, force: true }) }
  return { store, engine, effects, executor, hc, board, machine, directory, clock, candidates, relays, warnings, infos, launches, started, ended, boot,
    tunables, settle, advance, ticket, get, binding, report, stop, remove }
}
export type HcFloor = ReturnType<typeof hcFloor>
