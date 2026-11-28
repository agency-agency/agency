// Derived from mecattaf/dsh-superagent-prototype@27e244b (MIT), src/app/runtime.ts
// Changed: the wiring order only, as plain code over an opened Store: no Cordis Service, setup, Sessions, DSH executor or HTTP routes; every DomainEvent is an `event` row; candidates wait for the brain; workers are hc terminals the injected executor runs.
/**
 * The floor's composition root: the domain parts the `orchestrator` service wires, in the donor's order (Store, master id,
 * health, Effects, Sources, Prompts, Settings, Outbox, Assessor, Policy, Executor, Engine, Passes), and the start and stop
 * of the loops that drive them. It holds no Cordis context, so specs build it over a temp Store with a stand-in executor,
 * and the service builds it over the `store` service with the hc executor.
 */
import { randomBytes } from 'node:crypto'
import { Engine, type DomainEvent, type EngineForSettings, type ReceiveResult, type Ticket, type Trigger } from '@factory-floor/core'
import type { HcTerminal } from '@factory-floor/hc'
import { domainEventRow, Effects, HealthBoard, KV, TextCache, type HcBinding, type HealthEntry, type Store, type WorkerBinding } from '@factory-floor/store'
import { triggerAgency } from '../agency.ts'
import { floorEstate } from '../estate.ts'
import { sourceTrigger } from '../executor/brief.ts'
import type { ExecutorPort } from '../executor/port.ts'
import { Commands } from '../infra/commands.ts'
import { RecipeReloadRefused, reloadRecipes } from '../floor-config.ts'
import type { LoadedConfig, Machine, RecipeReload } from '../machine.ts'
import { SettingsSchema, settingsPolicy, type Settings as SettingsValue } from '../policy.ts'
import type { FloorRuntime, FloorTools, WorkerLaunch, WorkerState, WorkerView, Workers } from '../runtime-types.ts'
import type { Health, SourceContext } from '../sources/host.ts'
import { withOwner } from '../sources/direct.ts'
import { SourceRegistry } from '../sources/registry.ts'
import { RuleAssessor, withScheduled } from '../sources/rule-admission.ts'
import { RUN_NODE_RULE, RunNodeAssessor, storedRuns, withRunNodes } from '../sources/workflow-admission.ts'
import { QueueAssessor } from './assessor.ts'
import { BootSummary } from './boot-summary.ts'
import { effectsInbox, type BrainInbox } from './brain-inbox.ts'
import { environmentOf, ticketEnvironment, type Variable } from './execution-environment.ts'
import { needsMe, type NeedsMeItem } from './needs-me.ts'
import { eventNotice, followupNotice } from './notices.ts'
import { Outbox } from './outbox.ts'
import { Passes } from './passes.ts'
import { Prompts, type PromptVersion } from './prompts.ts'
import type { MainResourceHost, PromptStatus } from './resources.ts'
import { Settings } from './settings.ts'
import { sourceContextOf, type SourceContextDeps } from './source-context.ts'
import { floorTools } from './tools/host.ts'
import { evalsHealth } from './views/overview.ts'
import type { LinkTarget } from './views/records.ts'

declare module '@factory-floor/store' {
  interface EffectPayloads {
    /** Prune the event log to its retention; the key is `daily`. */
    'event-prune': Record<string, never>
  }
}

/** Where the floor logs; the service passes its Cordis logger. */
export interface FloorLog {
  info(format: string, ...args: unknown[]): void
  warn(format: string, ...args: unknown[]): void
  error(format: string, ...args: unknown[]): void
}
/** How long the event log keeps its rows: those of the last `days`, and at most `rows` of them. */
export interface EventRetention { days: number; rows: number }
export const EVENT_RETENTION: EventRetention = { days: 30, rows: 200_000 }
const DAY_MS = 86_400_000

/** What the floor gives its executor. */
export interface ExecutorHost {
  /** The Engine, which is built after the executor: read it when the executor runs, not when it is constructed. */
  readonly engine: Engine
  readonly store: Store
  readonly effects: Effects
  /** The executor's own health entry (`worker`). */
  readonly health: HealthEntry
  readonly machine: Machine
  /** The `floor.id` label of every terminal this floor runs. */
  readonly masterId: string
  readonly lifetime: AbortSignal
  readonly brain: BrainInbox
  /** Where `resume` notes what it did with the workers it found, for the boot line. */
  readonly boot: Pick<BootSummary, 'note'>
  readonly log: FloorLog
  settings(): SettingsValue
  closing(): boolean
  paused(): boolean
  /** The execution environment variables of a Ticket. */
  ticketEnvironment(ticket: Ticket): Variable[]
  /**
   * Runs the `floor/worker-launch` waterfall over `launch` (listeners decorate it in place: argv, env, the binding's session
   * facts), then `run` with it. A listener that does not go on vetoes the launch, which throws.
   */
  launch<T>(launch: WorkerLaunch, run: (launch: WorkerLaunch) => Promise<T>): Promise<T>
  /** Tells listeners a worker's terminal runs (`floor/worker-started`). */
  workerStarted(worker: WorkerView): void
  /** Tells listeners a worker ended (`floor/worker-ended`). */
  workerEnded(worker: WorkerView): void
}
/** Builds the executor the Engine starts Assignments with: the hc executor in the service, a stand-in in specs. */
export type ExecutorFactory = (host: ExecutorHost) => ExecutorPort

/** What the composition is built from. */
export interface FloorOptions {
  /** The opened Store; its owner (the `store` service, or a spec) closes it after `stop`. */
  store: Store
  machine: Machine
  executor: ExecutorFactory
  log?: FloorLog
  /** The Engine's clock, as ISO text; defaults to now. */
  now?: () => string
  /** Repeats `callback` every `ms` until the returned disposer runs; the service passes `ctx.interval`. */
  interval?: (callback: () => void, ms: number) => () => void
  /** How often the due-Eval pass runs, in milliseconds. */
  passMs?: number
  /** The environment Source commands run with. */
  environment?: Record<string, string | undefined>
  /** The `floor/worker-launch` waterfall: each listener decorates `launch`, then calls `next`. The service passes `ctx.waterfall`. */
  waterfall?: (launch: WorkerLaunch, next: () => Promise<void>) => Promise<void>
  /** Tells `floor/worker-started` and `floor/worker-ended` listeners; the service passes `ctx.emit`. */
  events?: { started(worker: WorkerView): void; ended(worker: WorkerView): void }
  /** The live hc terminal at `address` on core `core`, when the floor follows that core; the service passes the `hc` service's view. */
  terminal?: (address: string, core: string) => HcTerminal | undefined
  /** The executor's `idleNudgeMax`, which `needsMe` reads. */
  idleNudgeMax?: number
  eventRetention?: EventRetention
  /**
   * Who decides a candidate: `rules` (the default) admits a typed request from the owner, an Intent and a scheduled
   * occurrence and ignores the rest, with no agent and no person in front of it (`sources/rule-admission.ts`); `queue`
   * is the donor's queue, where every candidate waits for the brain or for `agency eval decide`, the path the eval
   * commands, the brain and the shell proofs that drive them still exercise.
   */
  admission?: 'rules' | 'queue'
  /** The `floor.jsonc` the machine came from, which `reloadRecipes` reads again; absent: there is nothing to reload. */
  config?: LoadedConfig
}

const QUIET_LOG: FloorLog = { info: () => {}, warn: () => {}, error: () => {} }
const isoNow = (): string => new Date().toISOString()
const everyMs = (callback: () => void, ms: number): (() => void) => {
  const timer = setInterval(callback, ms)
  timer.unref?.()
  return () => { clearInterval(timer) }
}

/**
 * The floor: implements `FloorRuntime` over the Store it is given. Construction wires the parts and registers their
 * effect handlers; `ready` resolves once the start ran (source policies synced, the executor resumed, the passes and
 * effects started, the boot line logged). `stop` stops the loops and the executor's work; the workers outlive it.
 */
export class FloorComposition implements FloorRuntime {
  readonly machine: Machine
  readonly stateDir: string
  readonly masterId: string
  readonly store: Store
  readonly effects: Effects
  readonly settings: Settings
  readonly prompts: Prompts
  readonly sources: SourceRegistry
  readonly commands: Commands
  readonly outbox: Outbox
  readonly engine: Engine
  readonly executor: ExecutorPort
  readonly assessor: QueueAssessor
  readonly passes: Passes
  readonly brain: BrainInbox
  readonly workers: FloorWorkers
  readonly tools: FloorTools
  readonly boot = new BootSummary()
  readonly ready: Promise<void>
  private readonly board = new HealthBoard()
  private readonly runtimeHealth = this.board.claim('runtime', { state: 'starting', detail: '' })
  private readonly stopped = new AbortController()
  private readonly log: FloorLog
  private readonly sourceDeps: SourceContextDeps
  private readonly disposers: (() => void)[] = []
  private closingFlag = false
  private stopping?: Promise<void>
  /** Non-zero while a brain tool runs an Engine command, which then tells the brain nothing of what it did itself. */
  private quiet = 0

  constructor(private readonly options: FloorOptions) {
    const runtime = this
    const { machine } = options
    const log = this.log = options.log ?? QUIET_LOG
    this.machine = machine
    this.stateDir = machine.stateDir
    const store = this.store = options.store.useSettings(SettingsSchema)
    const masterId = this.masterId = store.get(KV.runtime.masterId) ?? `floor-${randomBytes(6).toString('hex')}`
    store.set(KV.runtime.masterId, masterId)
    const board = this.board
    const effects = this.effects = new Effects(store, board)
    const brain = this.brain = effectsInbox(effects)
    const commands = this.commands = new Commands(options.environment ?? process.env, this.lifetime)
    const sources = this.sources = new SourceRegistry(() => store.settings(), board, kind => {
      // A Source kind that loads after the start syncs its Policy part once the floor is ready.
      if (kind.policy?.sync) void this.ready.then(() => this.settings.syncable().includes(kind.kind) ? this.settings.sync(kind.kind) : undefined)
        .catch(() => { /* sync() records its failure in health. */ })
      return () => {}
    })
    this.prompts = new Prompts(store, () => machine.promptMaxChars, () => environmentOf({ machine, sources, settings: store.settings() }))
    const policyChanged: EngineForSettings['policyChanged'] = (from, to, changes) => { this.engine.policyChanged(from, to, changes) }
    this.settings = new Settings({ store, sources, engine: { policyChanged }, health: board, lifetime: this.lifetime, brain,
      sourceHost: this, requestPass: () => { this.passes.request() } })
    const outbox = this.outbox = new Outbox({ store, effects, sources, commands, paused: () => this.paused() })
    const assessor = this.assessor = new QueueAssessor({ get engine() { return runtime.engine }, store, sources, effects, commands, machine,
      paused: () => this.paused() })
    const runs = storedRuns(store)
    // Rules decide every candidate, with no agent and no person in front of it; `admission: 'queue'` hands them to the
    // QueueAssessor above instead, where they wait for the brain or `agency eval decide`.
    const decides = options.admission === 'queue' ? assessor : new RuleAssessor(effects, () => this.engine, machine.owner)
    const nodes = new RunNodeAssessor(decides, effects, () => this.engine, runs)
    // The owner's own words (agency say, the intent directory) and due scheduled occurrences are explicit requests whatever the settings list.
    const policy = () => withRunNodes(withScheduled(withOwner(settingsPolicy(store.settings(), sources), machine.owner, sources), sources), runs, nodes)
    this.policy = policy
    const waterfall = options.waterfall ?? ((_launch, next) => next())
    const executor = this.executor = options.executor({
      get engine() { return runtime.engine }, store, effects, health: board.claim('worker'), machine, masterId, lifetime: this.lifetime, brain,
      boot: this.boot, log, settings: () => store.settings(), closing: () => this.closing(), paused: () => this.paused(),
      ticketEnvironment: ticket => this.ticketEnvironment(ticket),
      async launch<T>(launch: WorkerLaunch, run: (launch: WorkerLaunch) => Promise<T>): Promise<T> {
        let ran: { value: T } | undefined
        await waterfall(launch, async () => { ran = { value: await run(launch) } })
        if (!ran) throw new Error(`A floor/worker-launch listener stopped the launch of ${launch.worker}`)
        return ran.value
      },
      workerStarted: worker => { options.events?.started(worker) },
      workerEnded: worker => { options.events?.ended(worker) },
    })
    // A new Ticket belongs to the agency its origin Trigger names, whichever executor runs it; the executor then adds its own attributes.
    const engine = this.engine = new Engine({ repo: store, scope: sources, policy, assessor: nodes, executor, outbox,
      prepareTicket: (ticket, outcome) => executor.prepare({ ...ticket, agency: triggerAgency(sourceTrigger({ store }, ticket)) }, outcome),
      ...options.now ? { now: options.now } : {},
      emit: event => { this.emitted(event) } })
    // Mark the `evals` health entry on every pass while an Eval ended unavailable within the last hour.
    const evals = board.claim('evals', { state: 'ready', detail: 'No unavailable Eval in the last hour' })
    const evaluateDue = () => { engine.evaluateDue(); evals.set(evalsHealth(store)) }
    const passes = this.passes = new Passes({ engine: { receive: trigger => engine.receive(trigger), evaluateDue }, effects,
      health: this.runtimeHealth, lifetime: this.lifetime, closing: () => this.closing() })
    this.sourceDeps = { store, engine, outbox, commands, sources, machine, get ready() { return runtime.ready },
      receive: trigger => passes.receive(trigger) }
    const retention = options.eventRetention ?? EVENT_RETENTION
    effects.handle('event-prune', async () => {
      const removed = store.pruneEvents(retention)
      if (removed) log.info('event log pruned: %d rows older than %d days or beyond %d rows', removed, retention.days, retention.rows)
    }, { retry: [60_000, 3_600_000] })
    this.workers = new FloorWorkers(store, options.terminal)
    const prompts = this.prompts
    const resources: MainResourceHost = { store, pages: new TextCache(4_000_000), sources, prompts, masterId, settings: this.settings,
      promptVersion: reader => this.promptVersion(reader), mayRead: (reader, revision) => this.mayRead(reader, revision),
      promptStatus: () => this.promptStatus() }
    this.tools = floorTools({ engine, store, prompts, brain, settings: this.settings, assessor, resources, sources, reservedRules: [RUN_NODE_RULE],
      requestPass: () => { passes.request() }, sendReplies: () => this.sendReplies(), quietly: work => this.quietly(work),
      takesInput: () => executor.takesInput, warn: message => { log.warn('%s', message) }, estate: () => floorEstate(runtime) })
    this.ready = this.initialize()
  }

  /** The Policy the Engine gates by: the settings' Policy, with the nodes of running workflow runs admitted without an Eval. */
  readonly policy: () => ReturnType<typeof settingsPolicy>
  /**
   * The prompt revision `reader` (the brain's master id, or a worker's Session id) works under: the last one its launch
   * recorded (`session-prompts:`), else the current one.
   */
  promptVersion(reader: string): PromptVersion {
    const revision = this.store.get(KV.sessions.prompts(reader))?.at(-1)
    return revision === undefined ? this.prompts.current() : this.prompts.version(revision)
  }
  /** Whether `reader` may read `revision`: the one it works under, or one it worked under before. */
  mayRead(reader: string, revision: number): boolean {
    return revision === this.promptVersion(reader).revision || (this.store.get(KV.sessions.prompts(reader)) ?? []).includes(revision)
  }
  /** The current prompt revision, the one each recorded reader works under, and whether the brain's `prompts` notice still waits. */
  promptStatus(): PromptStatus {
    const prefix = KV.sessions.prompts.prefix
    const sessions = this.store.keys(KV.sessions.prompts).flatMap(name => {
      const revision = this.store.get(name)?.at(-1)
      return revision === undefined ? [] : [{ sessionId: name.slice(prefix.length), revision }]
    })
    return { revision: this.prompts.current().revision, sessions, notificationPending: this.effects.pending('notice', 'prompts') }
  }
  /** Every health entry by name; the floor's parts report only the codes `sources/host.ts` names. */
  get health(): Readonly<Record<string, Health>> { return this.board.all as Readonly<Record<string, Health>> }
  /** Aborted when the floor stops. */
  get lifetime(): AbortSignal { return this.stopped.signal }
  context(kind: { kind: string; health: readonly string[] }): SourceContext { return sourceContextOf(this.sourceDeps, kind) }
  links(): LinkTarget { return channel => this.sources.link(channel) }
  ticketEnvironment(ticket: Ticket): Variable[] {
    const trigger = sourceTrigger(this, ticket)
    return ticketEnvironment({ machine: this.machine, sources: this.sources, settings: this.store.settings(), ticket, ...trigger ? { trigger } : {} })
  }
  reloadRecipes(): RecipeReload {
    if (!this.options.config) throw new RecipeReloadRefused('unavailable', 'this floor was started without a floor.jsonc, so it has no recipes to read again', { problems: [] })
    const reload = reloadRecipes(this.machine, this.options.config)
    const list = (names: string[]) => names.join(',') || '-'
    this.log.info('recipes reloaded from %s: %d recipes, default %s, added %s, removed %s, changed %s%s', reload.path, reload.recipes.length,
      reload.defaultRecipe, list(reload.added), list(reload.removed), list(reload.changed),
      reload.notReloaded.length ? `; not reloaded until a restart: ${reload.notReloaded.join(', ')}` : '')
    return reload
  }
  receive(trigger: Trigger): ReceiveResult { return this.passes.receive(trigger) }
  idle(): Promise<void> { return this.passes.idle() }
  pump(): Promise<void> { return this.passes.pump() }
  sendReplies(): Promise<void> { return this.outbox.sent() }
  closing(): boolean { return this.closingFlag }
  /** Evaluation, launches and replies wait while paused; Sources still record Triggers. */
  paused(): boolean { return this.store.settings().paused }
  /** Everything that needs the person now (`needs-me.ts`). */
  needsMe(): NeedsMeItem[] {
    return needsMe(this.store, this.options.idleNudgeMax === undefined ? {} : { idleNudgeMax: this.options.idleNudgeMax })
  }
  /** Runs `work` (a brain tool's Engine command) without telling the brain of the events it causes. */
  quietly<T>(work: () => T): T {
    this.quiet++
    try { return work() } finally { this.quiet-- }
  }
  /** Idempotent stop; concurrent or repeated calls share one shutdown. */
  stop(): Promise<void> { return this.stopping ??= this.shutdown() }

  /** Records `event` in the transaction that caused it, and tells the brain and the Source kinds what they should hear of it. */
  private emitted(event: DomainEvent): void {
    const { store, sources, brain } = this
    const run = this.runOf(event)
    store.appendEvent(run ? { ...domainEventRow(event), run } : domainEventRow(event))
    // Tell the brain only of events it did not cause itself.
    const notice = this.quiet ? undefined : eventNotice(event, id => store.tickets.get(id))
    if (notice) brain.notify(...notice)
    // A person's message that reached an open ticket is the ticket's; the brain hears of it in the same transaction, and of one
    // for an ended ticket once it resumes, unless it routed the message there itself.
    const followed = !this.quiet && (event.type === 'trigger.received' || event.type === 'ticket.resumed' || event.type === 'trigger.followup')
    const followup = followed ? followupNotice(store, sources, event.data.triggerId) : undefined
    if (followup) brain.relay(followup.id, followup.text)
    // Tell the Source kinds that a ticket ended once the transaction that ended it commits: an end a rollback undoes reaches
    // no kind, and a kind that throws fails no end.
    if (event.type === 'ticket.ended') {
      const id = event.data.ticketId
      store.afterCommit(() => { const ended = store.tickets.get(id); if (ended) sources.ticketEnded(ended) })
    }
  }
  /** The workflow run an event is about: that of the node Trigger it names, or of the Ticket or Decision such a Trigger started. */
  private runOf(event: DomainEvent): string | undefined {
    const { store } = this
    const data = event.data as { triggerId?: string; triggerIds?: string[]; ticketId?: string; decisionId?: string }
    const triggerId = data.triggerId ?? data.triggerIds?.[0]
      ?? (data.ticketId ? store.tickets.get(data.ticketId)?.origin.triggerIds[0] : undefined)
      ?? (data.decisionId ? store.decisions.get(data.decisionId)?.triggerIds[0] : undefined)
    const meta = triggerId ? store.triggers.get(triggerId)?.meta : undefined
    return meta?.kind === 'workflow-node' && typeof meta.run === 'string' ? meta.run : undefined
  }
  private async initialize(): Promise<void> {
    this.executor.install()
    for (const id of this.settings.syncable()) await this.settings.sync(id).catch(() => { /* sync() records its failure in health. */ })
    // A stop during the policy syncs starts no loop.
    if (this.closing()) return
    this.executor.resume()
    const every = this.options.interval ?? everyMs
    this.disposers.push(every(() => { this.passes.request() }, this.options.passMs ?? 2000))
    // The event log is pruned once at every start and then once a day.
    this.effects.enqueue('event-prune', 'daily', {})
    this.disposers.push(every(() => { this.effects.enqueue('event-prune', 'daily', {}) }, DAY_MS))
    this.log.info('%s', this.boot.line(this.store))
    this.effects.start()
    this.passes.request()
    this.runtimeHealth.set({ state: 'ready', detail: 'The floor is ready', at: isoNow() })
  }
  private async shutdown(): Promise<void> {
    this.closingFlag = true
    for (const dispose of this.disposers.splice(0).reverse()) dispose()
    const passes = this.passes.stop()
    this.stopped.abort()
    this.assessor.stop()
    await Promise.allSettled([this.ready, passes, this.effects.drain()])
    // The executor stops what this process runs for its workers; the workers themselves outlive the floor.
    await this.executor.shutdown()
    this.executor.dispose()
  }
}

/** The worker state a terminal's OSC 7501 status word (or the binding's last one) shows. */
function stateOf(terminal: HcTerminal | undefined, lastStatus: string | undefined): WorkerState {
  if (terminal?.state === 'finished') return 'ended'
  const word = terminal?.status?.state ?? lastStatus
  return word === 'blocked' ? 'blocked' : word === 'idle' || word === 'done' ? 'idle' : 'running'
}
const sessionFacts = (binding: Pick<HcBinding, 'sessionId' | 'transcriptPath' | 'configDir'>) => ({
  ...binding.sessionId ? { sessionId: binding.sessionId } : {}, ...binding.transcriptPath ? { transcriptPath: binding.transcriptPath } : {},
  ...binding.configDir ? { configDir: binding.configDir } : {} })

/** The floor's workers, by binding: the hc bindings of Assignments (`hc-binding:`) and the standing ones (`worker-binding:`). */
export class FloorWorkers implements Workers {
  constructor(private readonly store: Pick<Store, 'get' | 'keys' | 'tickets'>,
    private readonly terminal?: (address: string, core: string) => HcTerminal | undefined) {}
  /** The workers with a terminal (launching or running), and with `all` the ended ones too; standing workers first. */
  list(options: { all?: boolean } = {}): WorkerView[] {
    const { store } = this
    const live = (address: string | undefined, core: string) => address ? this.terminal?.(address, core) : undefined
    const standing = store.keys(KV.workers.binding).flatMap(key => {
      const binding = store.get(key)
      return binding ? [standingView(binding, live(binding.address, binding.core))] : []
    })
    const keys = store.keys(KV.hc.binding)
    const ticketOf = keys.length ? assignmentTickets(store) : new Map<string, string>()
    const assigned = keys.flatMap(key => {
      const binding = store.get(key)
      if (!binding) return []
      const assignment = key.slice(KV.hc.binding.prefix.length)
      const ticket = ticketOf.get(assignment)
      const state: WorkerState = binding.state === 'launching' ? 'launching' : binding.state === 'ended' ? 'ended'
        : stateOf(live(binding.address, binding.core), binding.lastStatus)
      const view: WorkerView = { worker: binding.name, role: 'worker', address: binding.address ?? '', core: binding.core, recipe: binding.recipe,
        harness: binding.harness ?? '', cwd: binding.cwd ?? '', ...ticket ? { ticket } : {}, assignment, ...sessionFacts(binding), state }
      return [view]
    })
    const views = [...standing, ...assigned]
    return options.all ? views : views.filter(view => view.state !== 'ended')
  }
  /** A worker by its name or its hc terminal id; one that still runs wins over an ended one of the same name. */
  get(nameOrAddress: string): WorkerView | undefined {
    const matches = this.list({ all: true }).filter(view => view.worker === nameOrAddress || (view.address !== '' && view.address === nameOrAddress))
    return matches.find(view => view.state !== 'ended') ?? matches.at(-1)
  }
}
function standingView(binding: WorkerBinding, terminal: HcTerminal | undefined): WorkerView {
  return { worker: binding.worker, role: binding.role, address: binding.address, core: binding.core, recipe: binding.recipe,
    harness: binding.harness ?? '', cwd: binding.cwd ?? '', ...sessionFacts(binding), state: stateOf(terminal, undefined) }
}
/** Each Assignment's Ticket, by Assignment id. */
function assignmentTickets(store: Pick<Store, 'tickets'>): Map<string, string> {
  const tickets = new Map<string, string>()
  for (const ticket of store.tickets.list()) for (const assignment of ticket.assignments) tickets.set(assignment.id, ticket.id)
  return tickets
}
