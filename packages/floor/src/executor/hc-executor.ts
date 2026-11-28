// Derived from mecattaf/dsh-superagent-prototype@27e244b (MIT), src/executor/dshd.ts
// Changed: each Assignment runs as one hc terminal on HcPort instead of a dshd unit: it takes Inputs (guarded sends), ends
// on the worker's own report, watches from hc events with a terminal.get poll as fallback, nudges an idle worker, admits
// launches with no count of workers (a launch waits only while hc is unreachable), spends a separate infrastructure budget, and sweeps at boot; a
// step recipe's worker (`step.ts`) ends on its exit instead, with its output tail as the report; a worker's exit after its
// last word to a person (DSH's `handedOff`, from src/executor/dsh.ts) leaves that report standing.
/**
 * The hc executor: every Assignment is one worker, an hc terminal that runs a recipe's harness in the Ticket's directory
 * with the brief as its first message. Launches, deliveries, watches, nudges, stops and removals are durable effects, so a
 * restart picks each one up; the terminals outlive this process, and `resume` adopts the ones that still run.
 *
 * The normal end is the worker's report (`agency report`): the Engine ends the Assignment, and `stop` then queues the
 * terminal's stop and removal. A terminal that ends first is settled by the verdict table (`verdict.ts`): a task failure
 * is a `failed` report (the agent budget), while a cut, lost or never-started worker is interrupted and relaunched
 * (the infrastructure budget, counted per Ticket in `hc-infra:`), never the other way round. A step recipe's worker is the
 * exception: it never reports, so its own exit is its report (`step.ts`), read with the tail of what it printed.
 *
 * No number limits how many workers run: every admitted Assignment launches, first come, first served. A launch waits
 * (`Later`, never expiring) only while hc is unreachable, and `held` says why; a paused floor and a relaunch after a
 * restart (`resumeDelaySeconds`) wait too, and say so. The effects' `limit`s below bound short hc calls in flight, never workers.
 */
import { mkdir, readdir, rm, stat, writeFile } from 'node:fs/promises'
import { isAbsolute, join } from 'node:path'
import { tmpdir } from 'node:os'
import { key, latestAssignment, liveTicket, runningAssignment, waitsForPerson, type AssessmentOutcome, type Assignment,
  type EngineForExecutor, type Ticket, type TicketInput, type WorkerReport } from '@factory-floor/core'
import { issueToken, revokeToken, workerEnv } from '@agency/rpc'
import { floorLabels, HcBlocked, HcFinished, HcNameTaken, HcNoCore, HcNotFound, HcPortError, HcStatusMismatch, HcUnavailable,
  LABEL, type HcFeedHandlers, type HcEvent, type HcPort, type HcRunRequest, type HcTerminal, type HcWorktrees } from '@factory-floor/hc'
import { KV, Later, type EffectPayloads, type Effects, type HcBinding, type HcVerdict, type HealthEntry, type StepRecord, type Store } from '@factory-floor/store'
import { ticketAgency } from '../agency.ts'
import { atWork, freeStandingWorker, giveBack, lenderOf, lentBinding, type FreeWorker } from '../app/standing-loan.ts'
import { standingId, standingToken } from '../app/standing.ts'
import { NO_RESUME, type ResumeCounts } from '../app/boot-summary.ts'
import { executionRoot } from '../app/execution-environment.ts'
import type { Machine, Recipe } from '../machine.ts'
import type { Settings } from '../policy.ts'
import type { WorkerLaunch, WorkerView } from '../runtime-types.ts'
import { batchOf, composeBrief, inherited, inputMessage, sourceTrigger, ticketExecution } from './brief.ts'
import { DOORBELL, rung, unrung } from '../mailbox.ts'
import { workerName } from './names.ts'
import { IDLE_NUDGE, nudgeStep, resting } from './nudge.ts'
import type { ExecutorPort, HeldLaunch, WipCount } from './port.ts'
import { DEFAULT_TUNABLES, finishArgv, passEnvOf, placeholdersOf, recipeArgv, snapshotOf, type BriefArg,
  type ExecutorTunables } from './recipes.ts'
import { judgeStray } from './recovery.ts'
import { removeKilled } from './removal.ts'
import { selectRecipe } from './route.ts'
import { DEFAULT_TAIL_LINES, isStep, outputTail, stepFile, stepLabel, stepReport, type StepOutput } from './step.ts'
import { endFacts, infraSummary, settlementOf, verdictOf, type EndFacts } from './verdict.ts'
import { askOf, workerViewOf } from './view.ts'

/**
 * How long the stop of a worker whose own report ended its Ticket waits for the turn that holds the report to end: until
 * `until`, or once hc's turn count passes `turn` (the count when the report came) with no status word (see `holdForTurn`).
 */
export interface ReportGrace { until: string; turn: number }

declare module '@factory-floor/store' {
  interface EffectPayloads {
    /** Follow a worker's terminal until it ends and settle its Assignment; the key is the Assignment ID. */
    'hc-watch': { ticketId: string; assignmentId: string }
    /** Remind a worker that sits idle without a report; the key is the Assignment ID. */
    'hc-nudge': { ticketId: string; assignmentId: string }
    /** Stop the terminal of an Assignment the domain ended; the key is the Assignment ID. */
    'hc-stop': { ticketId: string; assignmentId: string; reason: string; grace?: ReportGrace }
    /** Remove the ended terminal of an Assignment whose Ticket ended; the key is the Assignment ID. */
    'hc-rm': { ticketId: string; assignmentId: string }
    /** Remove the git checkout of a Ticket that ended (`worktree: true` recipes), once its workers ended; the key is the Ticket ID. */
    'hc-worktree-rm': { ticketId: string }
    /** Type the doorbell line into a worker whose inbox holds messages it was not told of; the key is the Ticket ID. */
    'hc-ring': { ticketId: string }
  }
}

/** The hc binding of each Assignment this executor launched, by Assignment ID. */
export const BINDING = KV.hc.binding
/** The infrastructure budget each Ticket spent, by Ticket ID. */
export const INFRA = KV.hc.infra
/** The recipe a person moved each Ticket to, by Ticket ID (`reroute`). */
export const REROUTED = KV.hc.recipe
/** The git checkout of each Ticket whose recipe asks for one, by Ticket ID. */
export const WORKTREE = KV.hc.worktree
/** Most `hc-rm` effects one start queues for ended workers whose removal never ran; later starts take the rest. */
const SWEEP_TERMINALS = 64
/** hc event types after which a bound worker is looked at again at once, ahead of its poll. */
const WATCHED: ReadonlySet<HcEvent['type']> = new Set(['status', 'turn', 'finished', 'lost', 'restarted', 'removed', 'labels'])
/** hc error kinds that say the launch cannot succeed as configured: it is recorded failed, not retried. */
const REFUSED_KINDS = new Set(['invalid_params', 'invalid_template', 'config', 'machine_unknown'])
/** Extra labels a Trigger may ask for: the floor's own namespace, never a key the floor sets itself. */
const EXTRA_LABEL = /^floor\.[a-z0-9._-]+$/
const OWN_LABELS = new Set<string>([LABEL.id, LABEL.ticket, LABEL.assignment, LABEL.recipe, LABEL.worker, LABEL.role, LABEL.agency])
/** Ends a step reaches by itself, which its output tail reports (`step.ts`). */
const STEP_ENDS: ReadonlySet<HcVerdict> = new Set<HcVerdict>(['completed', 'task-failed', 'killed'])

/** A launch that cannot succeed as configured, such as an unknown recipe or a missing directory: recorded failed, not retried. */
export class LaunchRefused extends Error {}
/** A launch the infrastructure failed (the brief was never typed, the spawn failed): retried on the infrastructure budget. */
export class InfraFailure extends Error {}

/** What the floor gives its hc executor; F8's `ExecutorHost` is one. */
export interface HcExecutorHost {
  /** The Engine, built after the executor: read when the executor runs, never at construction. */
  readonly engine: EngineForExecutor
  readonly store: Pick<Store, 'tickets' | 'triggers' | 'get' | 'set' | 'delete' | 'keys' | 'atomic' | 'afterCommit' | 'appendEvent'>
  readonly effects: Pick<Effects, 'enqueue' | 'handle' | 'pending'>
  /** The `worker` health entry. */
  readonly health: HealthEntry
  readonly machine: Machine
  /** The `floor.id` label of every terminal this floor runs. */
  readonly masterId: string
  readonly lifetime: AbortSignal
  readonly boot?: { note(counts: Partial<ResumeCounts>): void }
  readonly log: { info(format: string, ...args: unknown[]): void; warn(format: string, ...args: unknown[]): void; error(format: string, ...args: unknown[]): void }
  settings(): Settings
  closing(): boolean
  paused(): boolean
  /** A Ticket's execution environment variables (`AGENCY_TICKET_DIR`, …), added to its worker's environment. */
  ticketEnvironment?(ticket: Ticket): readonly { key: string; value: string }[]
  /** The standing instructions an agent worker's brief carries for `ticket` (`BriefFacts.instructions`); a step gets none. */
  workerInstructions?(ticket: Ticket): { revision: number; text: string }
  /** Runs the `floor/worker-launch` waterfall over `launch`, then `run` with the decorated launch. */
  launch<T>(launch: WorkerLaunch, run: (launch: WorkerLaunch) => Promise<T>): Promise<T>
  workerStarted?(worker: WorkerView): void
  workerEnded?(worker: WorkerView): void
}

/** What the hc executor is built with besides its host. */
export interface HcExecutorOptions {
  /** The floor's view of hc: the `hc` service's `port` in the service, `FakeHc` in specs. */
  hc: HcPort
  /** The `executor` block of floor.jsonc (`executorTunables`); the defaults when absent. */
  tunables?: ExecutorTunables
  /**
   * The socket every worker reaches the floor on (`AGENCY_FLOOR_SOCKET`): in the service, the worker-only one
   * (`workerSocketPath`, R22), which takes only a hello with the worker's terminal and launch token.
   */
  controlSocket: string
  /** Makes and removes the git checkouts of recipes with `worktree: true` (the `hc` service's `worktrees`); without it such a launch is refused. */
  worktrees?: HcWorktrees
  /** The folder checkouts are made under, as `<root>/<repository>/<Ticket's name>`; default `${TMPDIR:-/tmp}/agency-worktrees`. */
  worktreeRoot?: string
  /** One consumer of the shared hc event stream (`ctx.hc.subscribe`); without it, the executor only polls. */
  follow?: (handlers: HcFeedHandlers) => () => void
  /** Writes the MCP config of one worker and returns its path, for a recipe whose argv reads `{mcpConfig}` (F13). */
  mcpConfig?: (worker: { worker: string; ticket: string; assignment: string; tokenFile: string }) => Promise<string>
  /** Removes what `mcpConfig` wrote for an Assignment; called wherever its launch token is revoked. */
  forgetMcpConfig?: (assignment: string) => Promise<void>
  /** The environment `passEnv` names are read from; this process's by default. */
  environment?: () => NodeJS.ProcessEnv
  /** The clock, in ms since the epoch; the Engine's clock must agree with it. */
  now?: () => number
}

/**
 * How many effects of one kind run at once: bounds on hc calls in flight, never on how many workers exist. A launch is in
 * flight while it readies the worker's directory and brief and hc answers its `terminal.run`; then its worker runs, held by
 * nothing here. A watch is one `terminal.get`, after which it waits for its next turn.
 */
const LAUNCH_CALLS = 4
const WATCH_CALLS = 8
const SHORT_CALLS = 4

/** Whether `assignmentId` is the live Ticket's latest Assignment and the only one running, so its worker's end may settle it. */
const current = (ticket: Ticket, assignmentId: string): boolean => {
  const latest = latestAssignment(ticket)
  return liveTicket(ticket) && latest?.id === assignmentId && latest.state === 'running'
    && ticket.assignments.filter(assignment => assignment.state === 'running').length === 1
}
/** Whether the Assignment's worker ended its Ticket with its own report (`ready`, or `dropped`), at that report's instant. */
const endedByReport = (ticket: Ticket, assignment: Assignment): boolean =>
  ticket.ended?.by === 'executor' && !!assignment.report && assignment.report.at === ticket.ended.at
/**
 * Whether the Assignment's worker handed off with its last word, as DSH's `handedOff` reads it: its result (`ready`) or a
 * question for a person, with no Input delivered after it, or a blocked or failed report no person has answered
 * (`waitsForPerson`). Its exit after that is no failure of its own.
 */
const handedOff = (ticket: Ticket, assignmentId: string): boolean => {
  const assignment = ticket.assignments.find(item => item.id === assignmentId)
  const report = assignment?.report
  const since = !!assignment?.deliveredAt && !!report && assignment.deliveredAt >= report.at
  return ((report?.state === 'ready' || !!ticket.attention) && !since) || waitsForPerson(ticket)
}
const message = (error: unknown): string => error instanceof Error ? error.message : String(error)
/** Why a loan to standing worker `name` did not go through, nothing typed: a launch that waits (`Later`), or the error itself. */
const unlent = (name: string, error: unknown): unknown => {
  if (error instanceof HcBlocked || error instanceof HcStatusMismatch) return new Later(`standing worker ${name} cannot take input now: ${error.message}`)
  if (error instanceof HcNoCore || error instanceof HcUnavailable || (error instanceof HcPortError && error.uncertain)) return new Later(`hc is not reachable: ${error.message}`)
  if (error instanceof HcFinished || error instanceof HcNotFound) return new Later(`standing worker ${name} has ended: ${error.message}`)
  return error
}

export class HcExecutor implements ExecutorPort {
  /** An interactive worker reads Inputs that arrive while it runs: `deliver` types them into its terminal. */
  readonly takesInput = true
  readonly tunables: ExecutorTunables
  private readonly hc: HcPort
  private readonly now: () => number
  /** The standing workers an Assignment is being given to now, by name (`freeStandingWorker`). */
  private readonly lending = new Set<string>()
  /** Launches under way, by Assignment ID, with their recipe. */
  private readonly launching = new Map<string, string>()
  /** Workers whose Assignment the domain ended and whose stop has not recorded their end, by Assignment ID. */
  private readonly stopping = new Map<string, { ticketId: string; recipe: string }>()
  /** Stops that wait for their worker's turn to end (`holdForTurn`), by Assignment ID: an event of that worker looks again at once. */
  private readonly graceful = new Map<string, EffectPayloads['hc-stop']>()
  /** Launches waiting for hc now, by Assignment ID, with why: `status` shows them. */
  private readonly held = new Map<string, { ticketId: string; reason: string }>()
  /** Launches of work from before the start, or after a cut, that wait for `resumeDelaySeconds`. */
  private readonly resumeHeld = new Set<string>()
  /** Looks in a row that found a terminal still `spawn_pending`, by Assignment ID. */
  private readonly pendingLooks = new Map<string, number>()
  /** Running workers by their terminal address, for the event stream; rebuilt from the bindings on first use. */
  private byAddress: Map<string, { ticketId: string; assignmentId: string }> | undefined
  private startedAt: number
  private unfollow: (() => void) | undefined
  private warnedStore = false

  constructor(private readonly host: HcExecutorHost, private readonly options: HcExecutorOptions) {
    this.hc = options.hc
    this.tunables = options.tunables ?? DEFAULT_TUNABLES
    this.now = options.now ?? Date.now
    this.startedAt = this.now()
    const { effects } = host
    const watchMs = this.tunables.watchSeconds * 1000
    // A launch that waits (hc is unreachable, the floor is paused) throws Later and is looked at again.
    effects.handle('launch', payload => this.launchQueued(payload), { limit: () => host.paused() ? 0 : LAUNCH_CALLS, retry: [5000, 300_000] })
    // One row per Ticket keeps each Ticket's Inputs in order; unordered across Tickets, so one blocked worker holds back no other.
    effects.handle('delivery', payload => this.deliverQueued(payload), { limit: () => SHORT_CALLS, retry: [2000, 60_000] })
    effects.handle('hc-watch', payload => this.watch(payload), { limit: () => WATCH_CALLS, retry: [watchMs, Math.max(watchMs, 60_000)] })
    effects.handle('hc-nudge', payload => this.nudge(payload), { limit: () => SHORT_CALLS, retry: [Math.min(watchMs, this.tunables.idleNudgeSeconds * 1000), 300_000] })
    effects.handle('hc-stop', payload => this.stopQueued(payload), { limit: () => SHORT_CALLS, retry: [2000, 60_000] })
    effects.handle('hc-rm', payload => this.removeQueued(payload), { limit: () => SHORT_CALLS, retry: [2000, 60_000] })
    effects.handle('hc-worktree-rm', payload => this.removeCheckout(payload), { limit: () => SHORT_CALLS, retry: [2000, 60_000] })
    effects.handle('hc-ring', payload => this.doorbell(payload), { limit: () => SHORT_CALLS, retry: [2000, 60_000] })
  }

  // ---- ExecutorPort ---------------------------------------------------------------------------------------------

  /** The Ticket's execution attributes, with the directory its worker runs in (see `directoryOf`). */
  prepare(ticket: Ticket, outcome: Extract<AssessmentOutcome, { kind: 'accept' }>): Ticket {
    const execution = ticketExecution(ticket, outcome, this.host.settings(), this.host.machine.stateDir)
    return { ...ticket, execution: { ...execution, directory: this.namedDirectory(ticket) ?? execution.directory } }
  }
  start(ticket: Ticket, assignment: Assignment): void {
    this.host.effects.enqueue('launch', assignment.id, { ticketId: ticket.id, assignmentId: assignment.id })
  }
  /** Queues the delivery of the Ticket's waiting Inputs to its worker; deliveries of one Ticket coalesce. */
  deliver(ticket: Ticket, _assignment: Assignment): void {
    this.host.effects.enqueue('delivery', ticket.id, { ticketId: ticket.id })
  }
  /** Queues the doorbell of the Ticket's worker; rings of one Ticket coalesce. */
  ring(ticketId: string): void {
    this.host.effects.enqueue('hc-ring', ticketId, { ticketId })
  }
  /**
   * Queues the stop of the Assignment's worker, which the domain already ended. When the worker's own report ended the
   * Ticket, the stop waits for the turn that holds the report to end, at most `stopGraceSeconds` (`graceOf`); any other end
   * stops it at once.
   */
  stop(ticket: Ticket, assignment: Assignment, reason: string): void {
    this.stopLater(ticket.id, assignment.id, reason, this.graceOf(ticket, assignment))
  }
  /** Follows the shared hc event stream, so a bound worker's turn, status or end is looked at without waiting for its poll. */
  install(): void {
    this.host.health.set({ state: 'ready', detail: 'No relaunch waits', at: this.iso() })
    if (this.unfollow || !this.options.follow) return
    this.unfollow = this.options.follow({
      // After any gap, every bound worker is looked at again from hc itself.
      snapshot: () => { for (const { ticketId, assignmentId } of this.addresses().values()) this.watchLater(ticketId, assignmentId) },
      event: event => {
        if (event.terminal === undefined || !WATCHED.has(event.type)) return
        const bound = this.addresses().get(event.terminal)
        if (!bound) return
        this.watchLater(bound.ticketId, bound.assignmentId)
        // A stop that waits for this worker's turn to end looks again at once.
        const held = this.graceful.get(bound.assignmentId)
        if (held) this.host.effects.enqueue('hc-stop', bound.assignmentId, held)
      },
    })
  }
  /**
   * The boot sweep (OpenRig's, as a concept: report, never advance state to report). Open Tickets oldest first: a running
   * Assignment whose worker is bound is adopted and watched again, one with no binding is interrupted (cut); a pending one
   * launches, after `resumeDelaySeconds` (see `holdResumed`). Ended workers whose removal never ran are swept, then the
   * terminals of this floor that no binding owns are stopped and the briefs and tokens no open Ticket uses are removed.
   */
  resume(): void {
    this.startedAt = this.now()
    this.byAddress = undefined
    const counts: ResumeCounts = { ...NO_RESUME }
    const { store, engine } = this.host
    for (const ticket of store.tickets.open().sort((a, b) => a.createdAt.localeCompare(b.createdAt))) {
      const running = runningAssignment(ticket), latest = latestAssignment(ticket)
      if (running) {
        const binding = store.get(BINDING(running.id))
        if (!binding) { engine.assignmentInterrupted(ticket.id, running.id); counts.cut++ }
        else if (binding.state === 'running') { this.watchLater(ticket.id, running.id); counts.adopted++ }
      } else if (latest?.state === 'pending' && !waitsForPerson(ticket)) { this.start(ticket, latest); counts.relaunched++ }
    }
    // A stop still queued from before the restart counts as work in process until it records the end.
    for (const name of store.keys(BINDING)) {
      const assignmentId = name.slice(BINDING.prefix.length)
      if (!this.host.effects.pending('hc-stop', assignmentId)) continue
      const binding = store.get(name)
      if (binding && binding.state !== 'ended' && binding.ticket) this.stopping.set(assignmentId, { ticketId: binding.ticket, recipe: binding.recipe })
    }
    counts.swept = this.sweepEnded()
    this.host.boot?.note(counts)
    this.host.log.info('hc executor resumed: adopted=%d relaunched=%d cut=%d swept=%d', counts.adopted, counts.relaunched, counts.cut, counts.swept)
    void this.strays().catch(error => { this.host.log.warn('the hc executor could not look for stray workers: %s', message(error)) })
    void this.sweepFiles().catch(error => { this.host.log.warn('the hc executor could not sweep briefs and tokens: %s', message(error)) })
  }
  /** Workers keep running when this process stops; nothing of theirs runs in it. */
  async shutdown(): Promise<void> {}
  dispose(): void { this.unfollow?.(); this.unfollow = undefined }
  /** Number of open Tickets whose worker runs. */
  activeCount(): number { return this.runningTickets().length }
  /**
   * A person's `ticket.retry --recipe` or `ticket.handoff`: the Ticket's next Assignments run under `recipe`, ahead of the
   * recipe its accept named. The control server calls it inside the transaction that retries the Ticket.
   */
  reroute(ticketId: string, recipe: string): void {
    if (!Object.hasOwn(this.host.machine.recipes, recipe)) throw new LaunchRefused(`no recipe ${recipe}`)
    this.host.store.set(REROUTED(ticketId), recipe)
  }

  /** What `agency status` shows of the workers: how many run (a worker whose stop is not yet recorded still does), the launches waiting for hc with why, and the work in process by recipe. */
  workers(): { running: number; held: HeldLaunch[]; wip: WipCount[] } {
    const running = new Set([...this.runningTickets().map(({ ticket }) => ticket.id), ...[...this.stopping.values()].map(item => item.ticketId)])
    return { running: running.size,
      held: [...this.held].map(([assignment, { ticketId, reason }]) => ({ assignment, ticket: ticketId, reason })), wip: this.wip() }
  }

  // ---- workers ---------------------------------------------------------------------------------------------------

  /** Open Tickets whose running Assignment's worker runs, with that binding. */
  private runningTickets(): { ticket: Ticket; binding: HcBinding }[] {
    return this.host.store.tickets.open().flatMap(ticket => {
      const running = runningAssignment(ticket)
      const binding = running && this.host.store.get(BINDING(running.id))
      return binding?.state === 'running' ? [{ ticket, binding }] : []
    })
  }
  /** Work in process by recipe: running workers, launches under way and stops not yet recorded. */
  private wip(): WipCount[] {
    const counts = new Map<string, number>()
    const add = (recipe: string) => { counts.set(recipe, (counts.get(recipe) ?? 0) + 1) }
    for (const { binding } of this.runningTickets()) add(binding.recipe)
    for (const recipe of this.launching.values()) add(recipe)
    for (const { recipe } of this.stopping.values()) add(recipe)
    return [...counts].map(([recipe, count]) => ({ recipe, count }))
  }
  /**
   * The recipe a Ticket runs under: the one a person moved it to (`reroute`), else its origin Trigger's `meta.recipe` (or
   * `pair`, `model`, `effort`), else the default; never a silent fallback.
   */
  private recipeOf(ticket: Ticket): { name: string; recipe: Recipe } {
    const { recipes, defaultRecipe } = this.host.machine
    const meta = sourceTrigger(this.host, ticket)?.meta ?? {}
    const chosen = this.host.store.get(REROUTED(ticket.id))
    try { return selectRecipe(recipes, defaultRecipe, chosen ? { ...meta, recipe: chosen, pair: undefined } : meta) }
    catch (error) { throw new LaunchRefused(message(error)) }
  }
  /** The directory a Ticket names for its worker: its origin Trigger's absolute `meta.cwd`, else its recipe's `cwd`. */
  private namedDirectory(ticket: Ticket): string | undefined {
    const cwd = sourceTrigger(this.host, ticket)?.meta.cwd
    if (typeof cwd === 'string' && isAbsolute(cwd)) return cwd
    try { return this.recipeOf(ticket).recipe.cwd } catch { return undefined }
  }

  // ---- launch ----------------------------------------------------------------------------------------------------

  private async launchQueued({ ticketId, assignmentId }: { ticketId: string; assignmentId: string }): Promise<void> {
    this.releaseHold(assignmentId)
    const { store } = this.host
    const ticket = store.tickets.get(ticketId)
    const assignment = ticket && latestAssignment(ticket)
    if (!ticket || !liveTicket(ticket) || assignment?.id !== assignmentId || assignment.state !== 'pending') {
      this.held.delete(assignmentId)
      if (ticket && !liveTicket(ticket)) this.removeLater(ticketId)
      // An earlier try that ended before hc answered may have started the terminal of this ended Assignment.
      if (store.get(BINDING(assignmentId))?.state === 'launching') this.stopLater(ticketId, assignmentId, 'The Assignment ended before its worker was bound')
      return
    }
    if (this.host.closing()) throw new Error('the floor is stopping')
    if (this.host.paused()) throw new Later('Processing is paused')
    const stored = store.get(BINDING(assignmentId))
    let recipe: { name: string; recipe: Recipe }
    try {
      this.holdResumed(ticket, assignment, stored)
      const named = stored && this.host.machine.recipes[stored.recipe]
      if (stored && !named) throw new LaunchRefused(`recipe ${stored.recipe} is no longer configured`)
      recipe = stored ? { name: stored.recipe, recipe: named! } : this.recipeOf(ticket)
    } catch (error) {
      if (error instanceof LaunchRefused) { this.launchFailed(ticketId, assignmentId, error); return }
      throw error
    }
    this.launching.set(assignmentId, recipe.name)
    try { await this.launch(ticket, assignment, stored, recipe); this.held.delete(assignmentId) }
    catch (error) {
      if (this.host.closing() || error instanceof Later) throw error
      if (error instanceof LaunchRefused) { this.launchFailed(ticketId, assignmentId, error); return }
      // No core to reach is waiting, not failing: the launch stays queued, and says why, until one is up (the floor never starts one).
      if (error instanceof HcNoCore || error instanceof HcUnavailable) {
        const reason = `hc is not reachable: ${error.message}`
        this.held.set(assignmentId, { ticketId, reason })
        throw new Later(reason)
      }
      this.held.delete(assignmentId)
      if (this.stillPending(ticketId, assignmentId) && this.spendInfra(ticketId, `launch: ${message(error)}`)) return
      throw error
    } finally { this.launching.delete(assignmentId) }
  }
  /** Whether the Assignment is still the live Ticket's pending one, which a launch may start. */
  private stillPending(ticketId: string, assignmentId: string): boolean {
    const ticket = this.host.store.tickets.get(ticketId)
    const assignment = ticket && latestAssignment(ticket)
    return !!ticket && liveTicket(ticket) && assignment?.id === assignmentId && assignment.state === 'pending'
  }
  /**
   * The Assignment from before this start that a launch of `assignment` resumes: itself when it was created before the start,
   * or the one a restart replaced with it when that one was. Work created since the start has none.
   */
  private resumedFrom(ticket: Ticket, assignment: Assignment): Assignment | undefined {
    const before = (item: Assignment | undefined): boolean => !!item && Date.parse(item.createdAt) < this.startedAt
    if (before(assignment)) return assignment
    const previous = ticket.assignments[ticket.assignments.findIndex(item => item.id === assignment.id) - 1]
    return previous?.endedReason === 'hostRestarted' && before(previous) ? previous : undefined
  }
  /**
   * Holds a relaunch for `resumeDelaySeconds`, so a person can look before any worker runs: work from before this start
   * waits from the start (and is refused past `resumeMaxAgeHours`, unless its launch was under way), and the Assignment that
   * replaced a cut or lost worker waits from that worker's end (R2). Other work launches at once.
   */
  private holdResumed(ticket: Ticket, assignment: Assignment, stored: HcBinding | undefined): void {
    const { resumeDelaySeconds, resumeMaxAgeHours } = this.tunables
    const delay = resumeDelaySeconds * 1000
    let until = 0
    const resumed = this.resumedFrom(ticket, assignment)
    if (resumed) {
      const age = this.now() - Date.parse(resumed.createdAt)
      if (!stored && resumeMaxAgeHours && age > resumeMaxAgeHours * 3_600_000) {
        throw new LaunchRefused(`Not launched after the restart: this work waited ${Math.floor(age / 3_600_000)} h, longer than executor.resumeMaxAgeHours `
          + `(${resumeMaxAgeHours} h). Retry the ticket to launch it.`)
      }
      until = this.startedAt + delay
    }
    const previous = ticket.assignments[ticket.assignments.findIndex(item => item.id === assignment.id) - 1]
    const ended = previous?.endedReason === 'hostRestarted' ? this.host.store.get(BINDING(previous.id))?.ended : undefined
    if (ended && ['cut', 'lost', 'never-ran', 'superseded'].includes(ended.verdict)) until = Math.max(until, Date.parse(ended.at) + delay)
    if (this.now() >= until) return
    this.resumeHeld.add(assignment.id)
    const count = this.resumeHeld.size
    this.host.health.set({ state: 'ready', at: this.iso(),
      detail: `${count} relaunch${count === 1 ? '' : 'es'} wait${count === 1 ? 's' : ''} for executor.resumeDelaySeconds` })
    throw new Later(`This relaunch waits until ${new Date(until).toISOString()}`)
  }
  /** Lets go of a held relaunch, and says so on the worker health entry once none is held. */
  private releaseHold(assignmentId: string): void {
    if (this.resumeHeld.delete(assignmentId) && !this.resumeHeld.size) {
      this.host.health.set({ state: 'ready', detail: 'No relaunch waits', at: this.iso() })
    }
  }
  /**
   * Launches one worker. A binding an earlier try left is adopted when hc has its terminal live under this Assignment's
   * labels, else it is replaced: names are unique among live terminals, so running again cannot start a second worker.
   */
  private async launch(ticket: Ticket, assignment: Assignment, stored: HcBinding | undefined, recipe: { name: string; recipe: Recipe }): Promise<void> {
    const core = (await this.hc.hello()).core.id
    if (stored) {
      const found = stored.core === core ? await this.hc.get(stored.address ?? stored.name) : undefined
      if (found?.state === 'live' && this.ours(found, assignment.id)) {
        this.bind(ticket.id, assignment.id, stored, found)
        // A loan is two calls (its labels, then its brief): a floor that stopped between them cannot know what the worker got.
        if (lentBinding(stored, lenderOf(this.host.store, found.address, core))) this.briefUnknown(ticket.id, assignment.id, stored.name, 'the floor stopped while it typed the brief')
        return
      }
      await this.revoke(assignment.id)
    }
    if (await this.lend(ticket, assignment, recipe, core)) return
    const { request, binding: base, launch } = await this.prepareLaunch(ticket, assignment, recipe, core)
    const { binding, terminal } = await this.host.launch(launch, async decorated => {
      const argv = finishArgv(decorated.argv, decorated.binding.sessionId)
      const run: HcRunRequest = { ...request, argv, cwd: decorated.cwd, env: decorated.env }
      const binding: HcBinding = { ...base, cwd: decorated.cwd, frozen: snapshotOf(recipe.recipe, argv, decorated.env),
        ...decorated.binding.sessionId ? { sessionId: decorated.binding.sessionId } : {},
        ...decorated.binding.transcriptPath ? { transcriptPath: decorated.binding.transcriptPath } : {},
        ...decorated.binding.configDir ? { configDir: decorated.binding.configDir } : {} }
      // Written before hc runs anything, so a restart that cuts the call finds what it may have started.
      this.host.store.atomic(() => { this.host.store.set(BINDING(assignment.id), binding) })
      return { binding, terminal: await this.run(run, assignment.id) }
    })
    if (terminal.first_message && !terminal.first_message.sent) {
      // The template never took its first message: the worker never had its brief, which is the infrastructure's failure.
      await this.clearUnbriefed(binding.name, terminal.address)
      throw new InfraFailure(`hc never typed the brief into worker ${binding.name}: ${terminal.first_message.reason ?? 'its program did not become ready'}`)
    }
    this.bind(ticket.id, assignment.id, binding, terminal)
  }
  /** Kills and removes a worker hc never typed its brief into; a terminal still live after its kill stays in hc, and is said (`removeKilled`). */
  private async clearUnbriefed(name: string, address: string): Promise<void> {
    try {
      if (await removeKilled(this.hc, await this.hc.kill(address)) === 'live') {
        this.host.log.warn('worker %s (%s), whose brief was never typed, was still ending after its kill; its terminal stays in hc', name, address)
      }
    } catch (error) {
      this.host.log.warn('the floor could not clear worker %s (%s), whose brief was never typed: %s', name, address, message(error))
    }
  }
  /**
   * Hands the Assignment to a standing worker that takes Tickets under its recipe in the directory the Ticket's worker would
   * start in (`app/standing-loan.ts`), if one is free: the terminal gets the labels and launch token a launched worker would
   * have, its binding is written before anything is typed, and the brief is typed into it with a guarded send. A worker that
   * cannot take it now (a dialog, a turn under way, hc gone) is given back and the launch waits; one whose send got no answer
   * is bound, and the Ticket says a person should read its screen, as for an Input (`deliverQueued`).
   * @returns whether the Assignment is bound to a standing worker; when false, the launch starts a terminal of its own.
   */
  private async lend(ticket: Ticket, assignment: Assignment, { name: recipeName, recipe }: { name: string; recipe: Recipe }, core: string): Promise<boolean> {
    // A standing worker runs where it was started, so it cannot give a Ticket a checkout of its own.
    if (isStep(recipe) || recipe.worktree) return false
    const cwd = this.directoryOf(ticket)
    const free = await freeStandingWorker(this.loanHost(), recipeName, cwd, core, this.lending)
    if (!free) return false
    try { return await this.lendTo(ticket, assignment, { name: recipeName, recipe }, cwd, core, free) } finally { this.lending.delete(free.entry.name) }
  }
  private loanHost() { return { store: this.host.store, machine: this.host.machine, masterId: this.host.masterId, hc: this.hc } }
  private async lendTo(ticket: Ticket, assignment: Assignment, { name: recipeName, recipe }: { name: string; recipe: Recipe }, cwd: string, core: string,
    { entry, binding: standing, terminal }: FreeWorker): Promise<boolean> {
    const { store } = this.host
    const { text, inputIds } = this.briefOf(ticket, assignment, cwd, true)
    const token = await standingToken(this.host.machine.stateDir, standing.worker)
    const base: HcBinding = { executor: 'hc', core, name: standing.worker, ticket: ticket.id, recipe: recipeName, harness: recipe.harness, cwd,
      frozen: snapshotOf(recipe, recipe.argv ?? [], {}), state: 'launching', launchedAt: this.iso(), inputIds, tokenSha256: token.sha256,
      address: terminal.address }
    // Written before the terminal is touched, so a floor that dies in the next lines finds what it may have lent.
    store.atomic(() => { store.set(BINDING(assignment.id), base) })
    const back = async (): Promise<void> => {
      store.atomic(() => { store.delete(BINDING(assignment.id)) })
      await giveBack(this.loanHost(), standing).catch((error: unknown) => { this.host.log.warn('the floor could not give back standing worker %s: %s', entry.name, message(error)) })
    }
    // Nothing is typed before the labels are on, so a failed labelling gives the worker back and the launch tries again.
    try { await this.hc.label(terminal.address, this.labelsOf(ticket, assignment.id, recipeName, standing.worker)) }
    catch (error) { await back(); throw unlent(entry.name, error) }
    let unanswered: string | undefined
    try {
      const sent = await this.hc.send(terminal.address, text, { force: false })
      this.host.log.info('standing worker %s takes Assignment %s of ticket %s%s', entry.name, assignment.id, ticket.id, sent.started === false ? ' (its program did not start a turn)' : '')
    } catch (error) {
      if (!(error instanceof HcPortError && error.uncertain)) { await back(); throw unlent(entry.name, error) }
      unanswered = message(error)
    }
    this.bind(ticket.id, assignment.id, base, terminal)
    if (unanswered !== undefined) this.briefUnknown(ticket.id, assignment.id, entry.name, `the send of its brief got no answer (${unanswered})`)
    return true
  }
  /**
   * Records on the Ticket, as a failed delivery, that what reached a lent standing worker of its brief is unknown. Never typed
   * twice: a person reads its screen, then retries the Ticket or lets the worker go on.
   */
  private briefUnknown(ticketId: string, assignmentId: string, worker: string, why: string): void {
    this.host.store.atomic(() => { this.host.engine.deliveryFailed(ticketId, assignmentId,
      `${why}: whether standing worker ${worker} got it is unknown; read its screen before retrying the ticket`) })
  }
  /** `terminal.run`, adopting a live terminal of this Assignment that holds the name or that a call with no answer started. */
  private async run(request: HcRunRequest, assignmentId: string): Promise<HcTerminal> {
    try { return await this.hc.run(request) } catch (error) {
      if (error instanceof HcNameTaken || (error instanceof HcPortError && error.uncertain)) {
        const holder = await this.hc.get(request.name).catch(() => undefined)
        if (holder?.state === 'live' && this.ours(holder, assignmentId)) return holder
        if (error instanceof HcNameTaken) throw new Later(`worker name ${request.name} is taken by ${holder?.address ?? 'another terminal'}`)
        throw error
      }
      if (error instanceof HcPortError && REFUSED_KINDS.has(error.kind)) throw new LaunchRefused(`hc refused worker ${request.name}: ${error.kind}: ${error.message}`)
      throw error
    }
  }
  /** Whether a terminal is this floor's worker of `assignmentId`. */
  private ours(terminal: HcTerminal, assignmentId: string): boolean {
    return terminal.labels[LABEL.id] === this.host.masterId && terminal.labels[LABEL.assignment] === assignmentId
  }
  private async directory(cwd: string): Promise<void> {
    if (!await stat(cwd).then(info => info.isDirectory(), () => false)) throw new LaunchRefused(`cwd ${cwd} does not exist`)
  }
  /**
   * The brief of an Assignment and the Inputs it carries: the Ticket's waiting Inputs, and again what earlier briefs carried.
   * Each worker is a fresh terminal, so a relaunch or retry gets again what earlier briefs carried, without their restart notes.
   * A step gets no standing instructions.
   */
  private briefOf(ticket: Ticket, assignment: Assignment, cwd: string, agent: boolean): { text: string; inputIds: string[] } {
    const { store } = this.host
    const k = ticket.assignments.findIndex(item => item.id === assignment.id) + 1
    const inputIds = [...ticket.undelivered]
    const messages = (ids: string[]) => ids.flatMap(id => {
      const input = ticket.inputs.find(item => item.id === id)
      const text = input && inputMessage(input, this.inputCard(input))
      return text === undefined ? [] : [text]
    })
    const earlier = ticket.assignments.slice(0, k - 1).flatMap(previous => previous.deliveredAt ? store.get(BINDING(previous.id))?.inputIds ?? [] : [])
    const restarts = new Set(ticket.assignments.map(item => key('input', ticket.id, 'restart', item.id)))
    const carried = [...new Set(earlier)].filter(id => !inputIds.includes(id) && !restarts.has(id))
    const instructions = agent ? this.host.workerInstructions?.(ticket) : undefined
    const text = composeBrief(ticket, k, { origin: sourceTrigger(this.host, ticket), batch: batchOf(this.host, ticket),
      inputs: messages(inputIds), earlier: messages(carried), directory: cwd, ...instructions ? { instructions } : {} })
    return { text, inputIds }
  }
  /**
   * Everything a worker's terminal starts from, before the launch waterfall: its name, directory (made when it is the
   * Ticket's own under the execution root), brief (to a file past `briefArgvMaxChars` or when the argv reads `{briefFile}`),
   * launch token, argv, environment and labels.
   */
  private async prepareLaunch(ticket: Ticket, assignment: Assignment, { name: recipeName, recipe }: { name: string; recipe: Recipe }, core: string) {
    const { machine, store } = this.host
    const k = ticket.assignments.findIndex(item => item.id === assignment.id) + 1
    const worker = workerName(ticket.execution?.name, ticket.id, k)
    const cwd = recipe.worktree ? await this.checkoutOf(ticket, recipeName) : this.directoryOf(ticket)
    if (cwd === ticket.execution?.directory && cwd.startsWith(executionRoot(this.host.settings(), machine.stateDir))) await mkdir(cwd, { recursive: true })
    await this.directory(cwd)
    const step = isStep(recipe) ? await this.stepOf(recipeName, recipe) : undefined
    const { text, inputIds } = this.briefOf(ticket, assignment, cwd, step === undefined)
    const toFile = Buffer.byteLength(text) > this.tunables.briefArgvMaxChars || (recipe.argv !== undefined && placeholdersOf(recipe.argv).includes('briefFile'))
    let brief: BriefArg = { text }
    if (toFile) {
      const file = join(machine.stateDir, 'briefs', `${assignment.id}.json`)
      await mkdir(join(machine.stateDir, 'briefs'), { recursive: true, mode: 0o700 })
      await writeFile(file, text, { mode: 0o600 })
      brief = { text: `Read your brief at ${file}`, file }
    }
    const tokens = join(machine.stateDir, 'tokens')
    await revokeToken(tokens, assignment.id)
    const token = await issueToken(tokens, assignment.id)
    const mcp = recipe.argv !== undefined && placeholdersOf(recipe.argv).includes('mcpConfig')
    if (mcp && !this.options.mcpConfig) throw new LaunchRefused(`recipe ${recipeName} reads {mcpConfig}, and this floor writes no MCP config`)
    const mcpConfig = mcp ? await this.options.mcpConfig!({ worker, ticket: ticket.id, assignment: assignment.id, tokenFile: token.file }) : undefined
    let argv: string[]
    let passEnv: string[]
    try {
      argv = recipeArgv(recipe, brief, { worker, ...mcpConfig !== undefined ? { mcpConfig } : {} })
      passEnv = passEnvOf(machine, recipe)
    } catch (error) { throw new LaunchRefused(`recipe ${recipeName}: ${message(error)}`) }
    const env: Record<string, string> = {
      ...inherited(passEnv, this.options.environment?.() ?? process.env, entries => { this.storePathsLeft(entries) }),
      ...machine.env, ...recipe.env,
      ...Object.fromEntries((this.host.ticketEnvironment?.(ticket) ?? []).map(variable => [variable.key, variable.value])),
      ...workerEnv({ socket: this.options.controlSocket, tokenFile: token.file, ticket: ticket.id, assignment: assignment.id, worker, recipe: recipeName }),
    }
    const request: HcRunRequest = { argv, cwd, env, labels: this.labelsOf(ticket, assignment.id, recipeName, worker), name: worker, outlive_parent: true, no_parent: true, no_notify: true }
    const binding: HcBinding = { executor: 'hc', core, name: worker, ticket: ticket.id, recipe: recipeName, harness: recipe.harness, cwd,
      frozen: snapshotOf(recipe, argv, env), state: 'launching', launchedAt: this.iso(), inputIds, tokenSha256: token.sha256, ...step ? { step } : {} }
    const launch: WorkerLaunch = { argv, env, cwd, recipe: recipeName, harness: recipe.harness, worker, assignment: assignment.id, binding: {} }
    return { request, binding, launch }
  }
  /**
   * The git checkout a Ticket's workers run in, made through hc on the first launch and found again by every later one (a retry,
   * or a relaunch after a restart): `<worktreeRoot>/<repository>/<name>` on the branch `agency/<name>`, `name` being the Ticket's
   * own (`execution.name`), of the repository its directory (`namedDirectory`, else the floor's `cwd`) is in. The record is kept
   * before the checkout is made, and a checkout of another repository at that path is refused.
   * @throws LaunchRefused when the floor has no worktree support, the directory is no repository, or git refuses the checkout.
   */
  private async checkoutOf(ticket: Ticket, recipeName: string): Promise<string> {
    const { worktrees } = this.options
    if (!worktrees) throw new LaunchRefused(`recipe ${recipeName} asks for a worktree, and this floor has no hc worktree support`)
    const { store } = this.host
    const refuse = (error: unknown): never => { throw error instanceof HcPortError && error.kind === 'invalid_params' ? new LaunchRefused(`recipe ${recipeName}: ${error.message}`) : error }
    let record = store.get(WORKTREE(ticket.id))
    if (record?.removedAt || record?.kept) throw new LaunchRefused(`the checkout of Ticket ${ticket.id} was already ${record.removedAt ? 'removed' : 'left'}; start a new Ticket`)
    if (!record) {
      const source = this.namedDirectory(ticket) ?? this.host.machine.cwd
      const repository = await worktrees.repository(source).catch(refuse)
      const name = ticket.execution?.name ?? ticket.id
      const root = this.options.worktreeRoot ?? join(process.env.TMPDIR || tmpdir(), 'agency-worktrees')
      record = { repo: repository.root, key: repository.key, path: join(root, repository.name, name), branch: `agency/${name}`, createdAt: this.iso() }
      store.atomic(() => { store.set(WORKTREE(ticket.id), record!) })
    }
    await worktrees.add({ repo: record.repo, path: record.path, branch: record.branch }).catch(refuse)
    if ((await worktrees.repository(record.path).catch(refuse)).key !== record.key) throw new LaunchRefused(`${record.path} is a checkout of another repository than ${record.repo}`)
    return record.path
  }
  /**
   * The `hc-worktree-rm` effect: removes a Ticket's checkout once the Ticket ended and every worker of it did. Git refuses a
   * checkout with uncommitted or untracked files: it is left, said on the Ticket (`worktree.kept`), and not tried again. The branch
   * and what it committed stay in the repository, which is where a landing step or a person finds the work.
   */
  private async removeCheckout({ ticketId }: { ticketId: string }): Promise<void> {
    const { store } = this.host
    const ticket = store.tickets.get(ticketId)
    const record = store.get(WORKTREE(ticketId))
    if (!ticket || liveTicket(ticket) || !record || record.removedAt || record.kept) return
    if (!this.options.worktrees) return
    for (const { id } of ticket.assignments) if (store.get(BINDING(id)) && store.get(BINDING(id))!.state !== 'ended') throw new Later(`a worker of Ticket ${ticketId} still runs in ${record.path}`)
    let outcome: { state: 'removed' | 'gone' } | { state: 'kept'; why: string }
    try { outcome = await this.options.worktrees.remove({ repo: record.repo, path: record.path }) }
    catch (error) {
      if (!(error instanceof HcPortError && error.kind === 'invalid_params')) throw error
      outcome = { state: 'kept', why: error.message }
    }
    const at = this.iso()
    store.atomic(() => {
      const current = store.get(WORKTREE(ticketId)) ?? record
      store.set(WORKTREE(ticketId), outcome.state === 'kept' ? { ...current, kept: outcome.why } : { ...current, removedAt: at })
      store.appendEvent({ type: outcome.state === 'kept' ? 'worktree.kept' : 'worktree.removed', at, ticket: ticketId,
        data: { path: record.path, branch: record.branch, repo: record.repo, ...outcome.state === 'kept' ? { why: outcome.why } : {} } })
    })
    if (outcome.state === 'kept') this.host.log.warn('ticket %s: its checkout %s was left: %s', ticketId, record.path, outcome.why)
  }
  /** The directory the Ticket's worker starts in: the one the Ticket names (`namedDirectory`), else its own, else the floor's. */
  private directoryOf(ticket: Ticket): string {
    return this.namedDirectory(ticket) ?? ticket.execution?.directory ?? this.host.machine.cwd
  }
  /** The labels of the terminal that works `assignmentId`: the extra `floor.*` labels its Trigger asks for, then the floor's own. */
  private labelsOf(ticket: Ticket, assignmentId: string, recipe: string, worker: string): Record<string, string> {
    const extra = sourceTrigger(this.host, ticket)?.meta.labels
    const labels: Record<string, string> = {}
    for (const [label, value] of Object.entries(extra && typeof extra === 'object' ? extra : {})) {
      if (EXTRA_LABEL.test(label) && !OWN_LABELS.has(label) && typeof value === 'string' && value !== '' && value.length <= 256 && !value.includes('\n')) labels[label] = value
    }
    return Object.assign(labels, floorLabels({ masterId: this.host.masterId, ticket: ticket.id, assignment: assignmentId, recipe, worker, role: 'worker', agency: ticketAgency(ticket) }))
  }
  /** The promoted step a step recipe runs, with its sha256; a missing or non-executable file refuses the launch. */
  private async stepOf(recipeName: string, recipe: Recipe): Promise<StepRecord> {
    try { return await stepFile(recipe.argv![0]!) } catch (error) { throw new LaunchRefused(`recipe ${recipeName}: ${message(error)}`) }
  }
  /** Logs once that `passEnv` left PATH entries under the Nix store out of a worker's environment (see `inherited`). */
  private storePathsLeft(entries: string[]): void {
    if (this.warnedStore) return
    this.warnedStore = true
    this.host.log.warn('the floor leaves PATH entries under /nix/store out of every worker\'s environment, as a garbage collection may delete '
      + 'them while a worker runs; give this process a PATH of profile links: %s', entries.join(':'))
  }
  /** A Trigger Input as the brief carries it, in full. */
  private inputCard(input: TicketInput): object | undefined {
    const trigger = input.kind === 'trigger' ? this.host.store.triggers.get(input.triggerId) : undefined
    return trigger && { trigger_id: trigger.id, from: trigger.actor.id, at: trigger.at, text: trigger.text }
  }
  /**
   * Records that the worker runs and, while the Assignment is still the Ticket's pending one, starts it with the Inputs its
   * brief carries and queues the watch, in one transaction; a worker whose Assignment ended meanwhile is stopped.
   */
  private bind(ticketId: string, assignmentId: string, binding: HcBinding, terminal: HcTerminal): void {
    const { store } = this.host
    const ask = askOf(terminal)
    const bound: HcBinding = { ...binding, state: 'running', address: terminal.address, lastTurn: terminal.turn,
      ...terminal.status ? { lastStatus: terminal.status.state } : {}, ...ask ? { lastAsk: ask } : {} }
    store.atomic(() => {
      store.set(BINDING(assignmentId), bound)
      if (!this.stillPending(ticketId, assignmentId)) {
        this.stopLater(ticketId, assignmentId, 'The Assignment ended while its worker started')
        return
      }
      const engine = this.host.engine
      engine.assignmentStarted(ticketId, assignmentId)
      if (binding.inputIds.length) {
        engine.inputsDelivered(ticketId, assignmentId, binding.inputIds)
        // The brief is the worker's first message, so its Inputs count as read from now.
        engine.inputsRead(ticketId, binding.inputIds)
      }
      this.watchLater(ticketId, assignmentId)
      store.afterCommit(() => {
        this.addresses().set(terminal.address, { ticketId, assignmentId })
        this.host.workerStarted?.(this.view(assignmentId, bound))
      })
    })
  }
  /** Records a failed launch on its Ticket; the Ticket waits for a person's message or a retry. */
  private launchFailed(ticketId: string, assignmentId: string, error: unknown): void {
    this.held.delete(assignmentId)
    const ticket = this.host.store.tickets.get(ticketId)
    if (!ticket || !liveTicket(ticket) || latestAssignment(ticket)?.id !== assignmentId) return
    this.host.store.atomic(() => { this.report(ticketId, { state: 'failed', summary: message(error) }) })
    void this.revoke(assignmentId)
  }
  /**
   * Spends one unit of a Ticket's infrastructure budget for `why` (R3: never the agent's). Within `infraAttempts` the work
   * is retried; past it, the Ticket is recorded failed and waits for a person, and the budget starts again.
   * @returns whether the budget ran out (the failed report is recorded).
   */
  private spendInfra(ticketId: string, why: string): boolean {
    const { store } = this.host
    return store.atomic(() => {
      const count = (store.get(INFRA(ticketId))?.count ?? 0) + 1
      if (count <= this.tunables.infraAttempts) { store.set(INFRA(ticketId), { count, last: why, at: this.iso() }); return false }
      store.delete(INFRA(ticketId))
      this.host.log.warn('ticket %s ran out of its infrastructure budget (%d failures): %s', ticketId, count, why)
      this.report(ticketId, { state: 'failed', summary: infraSummary(count, why) })
      return true
    })
  }
  /** Records a report from the executor. Call inside a transaction. */
  private report(ticketId: string, report: Pick<WorkerReport, 'state' | 'summary'>): void {
    this.host.engine.report(ticketId, report)
  }

  // ---- delivery --------------------------------------------------------------------------------------------------

  /**
   * Types the Ticket's waiting Inputs into its worker with a guarded send (`force: false`): a worker blocked on a dialog,
   * or not in the state asked, takes nothing, and the delivery waits (`Later`) until a person answered it. A worker whose
   * terminal ended, or that is no longer this Assignment's (a reused address, another core), takes nothing either: the Ticket
   * records the failed delivery, and a retry starts a new worker.
   */
  private async deliverQueued({ ticketId }: { ticketId: string }): Promise<void> {
    const { store } = this.host
    const ticket = store.tickets.get(ticketId)
    const running = ticket && liveTicket(ticket) ? runningAssignment(ticket) : undefined
    if (!ticket || !running || !ticket.undelivered.length) return
    const binding = store.get(BINDING(running.id))
    if (!binding || binding.state === 'launching' || !binding.address) throw new Later('The worker is still launching')
    if (binding.step) {
      // A step reads no input: typing into it could answer a prompt of its own. The Inputs wait for the next worker.
      store.atomic(() => { this.host.engine.deliveryFailed(ticketId, running.id, `worker ${binding.name} runs the step ${stepLabel(binding.step!.program)}, `
        + 'which takes no input; its exit ends this assignment, and a retry gives the next worker these messages') })
      return
    }
    if (binding.state === 'ended') {
      store.atomic(() => { this.host.engine.deliveryFailed(ticketId, running.id, `worker ${binding.name} has ended (${binding.ended?.verdict ?? 'ended'}); retry the ticket to start a new worker`) })
      return
    }
    const ids = [...ticket.undelivered]
    const text = ids.flatMap(id => {
      const input = ticket.inputs.find(item => item.id === id)
      const line = input && inputMessage(input, this.inputCard(input))
      return line === undefined ? [] : [line]
    }).join('\n\n')
    if (!text) { store.atomic(() => { this.host.engine.inputsDelivered(ticketId, running.id, ids) }); return }
    // An address alone is no ownership: hc reuses ids after a core restart, so the terminal is read fresh and typed into only
    // while it is this Assignment's own (its core, the floor's id and the Assignment's label), as adopt, stop and nudge ask.
    const core = await this.coreId()
    const terminal = binding.core === core ? await this.hc.get(binding.address) : undefined
    if (!terminal || !this.ours(terminal, running.id)) {
      store.atomic(() => { this.host.engine.deliveryFailed(ticketId, running.id, `worker ${binding.name}'s terminal is no longer this assignment's: `
        + 'nothing was typed into it; retry the ticket to start a new worker') })
      this.watchLater(ticketId, running.id)
      return
    }
    let started: boolean | null
    try { started = (await this.hc.send(binding.address, text, { force: false })).started }
    catch (error) {
      if (error instanceof HcBlocked || error instanceof HcStatusMismatch) throw new Later(`worker ${binding.name} cannot take input now: ${error.message}`)
      if (error instanceof HcNoCore || error instanceof HcUnavailable) throw new Later(`hc is not reachable: ${error.message}`)
      if (error instanceof HcFinished || error instanceof HcNotFound) {
        store.atomic(() => { this.host.engine.deliveryFailed(ticketId, running.id, `worker ${binding.name} has ended: ${error.message}`) })
        this.watchLater(ticketId, running.id)
        return
      }
      if (error instanceof HcPortError && error.uncertain) {
        // Never typed twice: what reached the worker is unknown, so the Ticket shows it and a person reads the screen.
        store.atomic(() => { this.host.engine.deliveryFailed(ticketId, running.id, `the send to worker ${binding.name} got no answer; read its screen before sending again`) })
        return
      }
      throw error
    }
    store.atomic(() => {
      this.host.engine.inputsDelivered(ticketId, running.id, ids)
      if (started !== false) this.host.engine.inputsRead(ticketId, ids)
    })
  }

  /**
   * Types the doorbell (`DOORBELL`, one constant line) into the Ticket's worker once for the messages its inbox holds that no
   * ring covered, after the same fresh ownership check `deliverQueued` makes: only a terminal that is this Assignment's own, on
   * this core, is typed into, with a guarded send (`force: false`). The message is already kept, so a ring that cannot be made
   * leaves it waiting; one whose answer was lost is recorded and never typed again.
   */
  private async doorbell({ ticketId }: { ticketId: string }): Promise<void> {
    const { store } = this.host
    const ticket = store.tickets.get(ticketId)
    const running = ticket && liveTicket(ticket) ? runningAssignment(ticket) : undefined
    if (!ticket || !running) return
    const due = unrung(store, ticketId, running.id)
    if (!due.length) return
    const binding = store.get(BINDING(running.id))
    if (!binding || binding.state === 'launching' || !binding.address) throw new Later('The worker is still launching')
    // A step reads no input and an ended worker takes none: nothing is typed, and the message waits unrung for its Assignment's end.
    if (binding.step || binding.state === 'ended') return
    const core = await this.coreId()
    const terminal = binding.core === core ? await this.hc.get(binding.address) : undefined
    if (!terminal || !this.ours(terminal, running.id)) { this.watchLater(ticketId, running.id); return }
    const ids = due.map(message => message.id)
    try { await this.hc.send(binding.address, DOORBELL, { force: false }) }
    catch (error) {
      if (error instanceof HcBlocked || error instanceof HcStatusMismatch) throw new Later(`worker ${binding.name} cannot take input now: ${error.message}`)
      if (error instanceof HcNoCore || error instanceof HcUnavailable) throw new Later(`hc is not reachable: ${error.message}`)
      if (error instanceof HcFinished || error instanceof HcNotFound) { this.watchLater(ticketId, running.id); return }
      if (error instanceof HcPortError && error.uncertain) { rung({ store, now: () => this.iso() }, ticketId, ids, true); return }
      throw error
    }
    rung({ store, now: () => this.iso() }, ticketId, ids)
  }

  // ---- watch, nudge and settle -----------------------------------------------------------------------------------

  private watchLater(ticketId: string, assignmentId: string): void {
    this.host.effects.enqueue('hc-watch', assignmentId, { ticketId, assignmentId })
  }
  /** Running workers by address, built from the bindings once. */
  private addresses(): Map<string, { ticketId: string; assignmentId: string }> {
    if (this.byAddress) return this.byAddress
    const map = new Map<string, { ticketId: string; assignmentId: string }>()
    for (const name of this.host.store.keys(BINDING)) {
      const binding = this.host.store.get(name)
      if (binding?.state === 'running' && binding.address && binding.ticket) map.set(binding.address, { ticketId: binding.ticket, assignmentId: name.slice(BINDING.prefix.length) })
    }
    return this.byAddress = map
  }
  /** The id of the core hc answers from now. */
  private async coreId(): Promise<string> {
    try { return (await this.hc.hello()).core.id } catch (error) {
      if (error instanceof HcNoCore || error instanceof HcUnavailable) throw new Later(`hc is not reachable: ${error.message}`)
      throw error
    }
  }
  /**
   * Looks at a bound worker: while it runs, records its turn, status and idleness (a turn that ended idle or done tells the
   * Engine, a `blocked` status is kept for needs-me and never killed, idleness arms the nudge) and looks again later; once
   * it ended, settles it by the verdict table.
   */
  private async watch({ ticketId, assignmentId }: { ticketId: string; assignmentId: string }): Promise<void> {
    const binding = this.host.store.get(BINDING(assignmentId))
    if (!binding || binding.state !== 'running' || !binding.address) { this.pendingLooks.delete(assignmentId); return }
    const core = await this.coreId()
    const terminal = binding.core === core ? await this.hc.get(binding.address) : undefined
    const reading = verdictOf(terminal, binding, { core, masterId: this.host.masterId, assignmentId, stopping: this.stopping.has(assignmentId) })
    if (reading === 'running') {
      this.observe(ticketId, assignmentId, terminal!)
      throw new Later(`worker ${binding.name} runs`)
    }
    if (reading === 'launching') {
      const looks = (this.pendingLooks.get(assignmentId) ?? 0) + 1
      const limit = this.tunables.uncertainWatchLimit
      if (limit === 0 || looks < limit) { this.pendingLooks.set(assignmentId, looks); throw new Later(`worker ${binding.name} is still starting (look ${looks})`) }
      this.pendingLooks.delete(assignmentId)
      this.settle(ticketId, assignmentId, 'never-ran', endFacts(terminal))
      return
    }
    this.pendingLooks.delete(assignmentId)
    const output = binding.step && STEP_ENDS.has(reading) ? await this.stepOutput(ticketId, assignmentId, binding) : undefined
    this.settle(ticketId, assignmentId, reading, endFacts(terminal), output)
  }
  /**
   * The tail of what a step printed, read from its ended terminal before anything removes it; undefined when its Assignment
   * no longer runs its Ticket (nothing would report it). A core out of reach waits; another failed read is said in the report.
   */
  private async stepOutput(ticketId: string, assignmentId: string, binding: HcBinding): Promise<StepOutput | undefined> {
    const ticket = this.host.store.tickets.get(ticketId)
    if (!ticket || !current(ticket, assignmentId)) return undefined
    const lines = this.host.machine.recipes[binding.recipe]?.tailLines ?? DEFAULT_TAIL_LINES
    try { return { tail: outputTail(await this.hc.read(binding.address!, lines), lines) } } catch (error) {
      if (error instanceof HcNoCore || error instanceof HcUnavailable) throw new Later(`hc is not reachable: ${error.message}`)
      return { unread: message(error) }
    }
  }
  /** Records what a running worker's terminal shows now (see `watch`). */
  private observe(ticketId: string, assignmentId: string, terminal: HcTerminal): void {
    const { store } = this.host
    store.atomic(() => {
      const latest = store.get(BINDING(assignmentId))
      if (!latest || latest.state !== 'running') return
      const word = terminal.status?.state
      const turned = terminal.turn > (latest.lastTurn ?? 0)
      const next: HcBinding = { ...latest, lastTurn: Math.max(terminal.turn, latest.lastTurn ?? 0) }
      if (word === undefined) delete next.lastStatus
      else next.lastStatus = word
      const ask = askOf(terminal)
      if (ask === undefined) delete next.lastAsk
      else next.lastAsk = ask
      if (resting(terminal)) {
        if (next.idleSince === undefined || turned) next.idleSince = this.iso()
        // A worker that reported since it was last reminded starts the ladder again.
        const report = store.tickets.get(ticketId)?.assignments.find(item => item.id === assignmentId)?.report
        if (turned && report && latest.idleSince !== undefined && report.at > latest.idleSince) delete next.nudges
      } else delete next.idleSince
      store.set(BINDING(assignmentId), next)
      if (turned && resting(terminal)) {
        const ticket = store.tickets.get(ticketId)
        if (ticket && current(ticket, assignmentId)) this.host.engine.turnEnded(ticketId, assignmentId)
      }
      // A step is never reminded: the reminder would be typed into its input.
      if (!next.step && next.idleSince !== undefined && (next.nudges ?? 0) < this.tunables.idleNudgeMax && !this.host.effects.pending('hc-nudge', assignmentId)) {
        this.host.effects.enqueue('hc-nudge', assignmentId, { ticketId, assignmentId })
      }
    })
  }
  /** The nudge ladder of one worker (`nudge.ts`): a reminder after `idleNudgeSeconds` idle with no report, at most `idleNudgeMax`. */
  private async nudge({ ticketId, assignmentId }: { ticketId: string; assignmentId: string }): Promise<void> {
    const { store } = this.host
    const binding = store.get(BINDING(assignmentId))
    const ticket = store.tickets.get(ticketId)
    const assignment = ticket?.assignments.find(item => item.id === assignmentId)
    if (!binding?.address || !ticket || !assignment || !current(ticket, assignmentId)) return
    const terminal = await this.hc.get(binding.address)
    if (terminal && !this.ours(terminal, assignmentId)) return
    const step = nudgeStep({ binding, terminal, ticket, assignment, now: this.now(), idleNudgeSeconds: this.tunables.idleNudgeSeconds,
      idleNudgeMax: this.tunables.idleNudgeMax })
    if (step.action === 'done') return
    if (step.action === 'wait') throw new Later(`worker ${binding.name} is reminded at ${new Date(step.at).toISOString()}`)
    try { await this.hc.send(binding.address, IDLE_NUDGE, { force: false, ...step.guard ? { if: step.guard } : {} }) }
    catch (error) {
      // A worker that left its rest, ended or shows a dialog takes no reminder; its watch sees what it does.
      if (error instanceof HcBlocked || error instanceof HcStatusMismatch || error instanceof HcFinished || error instanceof HcNotFound) return
      throw error
    }
    const nudges = store.atomic(() => {
      const latest = store.get(BINDING(assignmentId)) ?? binding
      const count = (latest.nudges ?? 0) + 1
      store.set(BINDING(assignmentId), { ...latest, nudges: count, idleSince: this.iso() })
      return count
    })
    if (nudges >= this.tunables.idleNudgeMax) {
      this.host.log.warn('worker %s needs its person: reminded %d times without a report', binding.name, nudges)
      return
    }
    throw new Later(`worker ${binding.name} was reminded ${nudges} time${nudges === 1 ? '' : 's'}`)
  }
  /**
   * Records how a worker ended on its binding and, while its Assignment still runs its live Ticket, tells the Engine in the
   * same transaction (`verdict.ts`): a task failure is a failed report (agent budget), a cut, lost or never-started worker
   * an interrupt that relaunches it (infrastructure budget). A step's own end is its report, with its `output` (`step.ts`).
   * A binding that ended meanwhile stays as it is.
   */
  private settle(ticketId: string, assignmentId: string, verdict: HcVerdict, end: EndFacts = {}, output?: StepOutput): void {
    const { store } = this.host
    let ended: HcBinding | undefined
    let interrupted: string | undefined
    store.atomic(() => {
      const binding = store.get(BINDING(assignmentId))
      if (!binding || binding.state === 'ended') return
      ended = { ...binding, state: 'ended', ended: { at: this.iso(), verdict, ...end } }
      store.set(BINDING(assignmentId), ended)
      const ticket = store.tickets.get(ticketId)
      if (!ticket || !current(ticket, assignmentId)) { if (ticket && !liveTicket(ticket)) this.removeLater(ticketId); return }
      const stepped = binding.step && output ? stepReport(verdict, binding.name, binding.step, end, output) : undefined
      if (stepped) {
        store.delete(INFRA(ticketId))
        this.report(ticketId, stepped)
        return
      }
      const settlement = settlementOf(verdict, binding.name, end)
      if (settlement.kind === 'interrupt') {
        if (!this.spendInfra(ticketId, settlement.why)) { this.host.engine.assignmentInterrupted(ticketId, assignmentId); interrupted = settlement.why }
        return
      }
      // A worker that ran to a verdict of its own resets the infrastructure budget.
      store.delete(INFRA(ticketId))
      if (settlement.kind !== 'report') return
      // A ready report that left the Ticket open waits on a Thread it follows, such as its pull request, and a question or a
      // blocked or failed report waits on a person: the worker's exit after it is no failure, and the report stands. An Input
      // delivered after a result or a question was new work.
      if (handedOff(ticket, assignmentId)) return
      this.report(ticketId, { state: 'failed', summary: settlement.summary })
    })
    // The boot line counts a bound worker as adopted before anyone looked at it; this says when it turned out gone.
    if (interrupted) this.host.log.info('ticket %s: %s; its Assignment runs again on the infrastructure budget', ticketId, interrupted)
    if (ended) this.ended(assignmentId, ended)
  }
  /** What follows a worker's recorded end, once committed: its token goes, listeners hear of it. */
  private ended(assignmentId: string, binding: HcBinding): void {
    if (binding.address) this.addresses().delete(binding.address)
    this.stopping.delete(assignmentId)
    this.graceful.delete(assignmentId)
    void this.revoke(assignmentId)
    this.host.workerEnded?.(this.view(assignmentId, binding))
  }
  private async revoke(assignmentId: string): Promise<void> {
    await revokeToken(join(this.host.machine.stateDir, 'tokens'), assignmentId).catch((error: unknown) => {
      this.host.log.warn('the floor could not remove the launch token of %s: %s', assignmentId, message(error))
    })
    await this.options.forgetMcpConfig?.(assignmentId).catch((error: unknown) => {
      this.host.log.warn('the floor could not remove the MCP config of %s: %s', assignmentId, message(error))
    })
  }

  // ---- stop, remove, sweep ---------------------------------------------------------------------------------------

  /** Queues the stop of a worker; one that may still run counts as running until the stop records its end. */
  private stopLater(ticketId: string, assignmentId: string, reason: string, grace?: ReportGrace): void {
    const binding = this.host.store.get(BINDING(assignmentId))
    if (binding && binding.state !== 'ended') this.host.store.afterCommit(() => { this.stopping.set(assignmentId, { ticketId, recipe: binding.recipe }) })
    this.host.effects.enqueue('hc-stop', assignmentId, { ticketId, assignmentId, reason, ...grace ? { grace } : {} })
  }
  /**
   * The grace of a stop that follows the worker's own report: the report (`ready`, or `dropped`) ended the Ticket at its
   * own instant, so the worker is still in the turn that made it. A person's closure, a retry, a Thread's close, a worker
   * that is not running (a step that exited) get none, and neither does any stop when `stopGraceSeconds` is 0.
   */
  private graceOf(ticket: Ticket, assignment: Assignment): ReportGrace | undefined {
    const seconds = this.tunables.stopGraceSeconds
    if (!seconds || !endedByReport(ticket, assignment)) return undefined
    const binding = this.host.store.get(BINDING(assignment.id))
    if (binding?.state !== 'running') return undefined
    return { until: new Date(this.now() + seconds * 1000).toISOString(), turn: binding.lastTurn ?? 0 }
  }
  /**
   * The `hc-stop` effect: stops the worker of an Assignment the domain ended (only a terminal of this Assignment; another
   * terminal at its address is never touched), then sweeps the briefs of ended Tickets and queues the removal of their
   * ended workers.
   */
  private async stopQueued(payload: EffectPayloads['hc-stop']): Promise<void> {
    await this.stopWorker(payload)
    await this.sweepFiles()
    this.removeLater(payload.ticketId)
  }
  private async stopWorker(payload: EffectPayloads['hc-stop']): Promise<void> {
    const { assignmentId } = payload
    const { store } = this.host
    const binding = store.get(BINDING(assignmentId))
    // A launch under way checks the Assignment again when it binds, and queues the stop again then.
    if (!binding || binding.state === 'ended' || (binding.state === 'launching' && this.launching.has(assignmentId))) {
      this.stopping.delete(assignmentId); this.graceful.delete(assignmentId); return
    }
    const core = await this.coreId()
    let terminal = binding.core === core ? await this.hc.get(binding.address ?? binding.name) : undefined
    const standing = binding.address ? lenderOf(store, binding.address, binding.core) : undefined
    const lent = lentBinding(binding, standing)
    const ticket = store.tickets.get(payload.ticketId)
    const assignment = ticket?.assignments.find(item => item.id === assignmentId)
    // A lent standing worker is given back below instead of killed when its own report ended the Ticket (the rest of that
    // turn is its own), or when it is at rest. One still at work on a Ticket that something else ended (a person's stop, a
    // retry) is stopped like any worker, so the Ticket is not worked after its end.
    let returned = false
    let verdict: HcVerdict
    if (!terminal) verdict = 'lost'
    else if (!this.ours(terminal, assignmentId)) { verdict = 'superseded'; terminal = undefined }
    else if (terminal.state === 'live') {
      this.holdForTurn(binding.name, terminal, payload)
      returned = lent && ((!!ticket && !!assignment && endedByReport(ticket, assignment)) || !atWork(terminal))
      if (lent && !returned) {
        this.host.log.warn('standing worker %s was still at work on Assignment %s when it ended (%s): it is stopped, and agency up brings it back',
          binding.name, assignmentId, payload.reason)
      }
      if (!returned) terminal = await this.hc.kill(terminal.address)
      verdict = 'stopped'
    }
    else {
      const reading = verdictOf(terminal, binding, { core, masterId: this.host.masterId, assignmentId, stopping: true })
      verdict = reading === 'running' || reading === 'launching' ? 'stopped' : reading
    }
    let ended: HcBinding | undefined
    store.atomic(() => {
      const latest = store.get(BINDING(assignmentId)) ?? binding
      // A watch that settled the worker meanwhile has recorded how it ended.
      if (latest.state === 'ended') return
      ended = { ...latest, state: 'ended', ...terminal ? { address: terminal.address } : {}, ended: { at: this.iso(), verdict, ...endFacts(terminal) },
        // The standing worker's terminal outlives the Assignment: nothing removes it.
        ...returned ? { kept: true } : {} }
      store.set(BINDING(assignmentId), ended)
    })
    if (ended && returned && standing) {
      // After the end is recorded, so a watch that looks between the two never reads a worker that lost its labels as superseded.
      await giveBack(this.loanHost(), standing).catch((error: unknown) => { this.host.log.warn('the floor could not give back standing worker %s: %s', standing.worker, message(error)) })
    }
    if (ended) this.ended(assignmentId, ended)
    else this.stopping.delete(assignmentId)
  }
  /**
   * Holds a graced stop (`graceOf`) while the worker's turn goes on: hc's status says `working`, or says nothing and the
   * turn count has not passed the one at the report. `idle`, `done`, any other word (a dialog included), a cleared status
   * on a later turn, or the grace's end lets the stop go on. A program that never reported a status (no OSC 7501: `dsh
   * headless`, a script) has no turn to watch, so its stop waits for hc's `finished` instead: one that exits inside the
   * grace is never killed, and its harness writes the report's result and its own end first (H1, defect A). It counts as
   * running meanwhile, and the worker's next hc event looks again at once.
   * @throws Later while the stop waits.
   */
  private holdForTurn(name: string, terminal: HcTerminal, payload: EffectPayloads['hc-stop']): void {
    const { grace, assignmentId } = payload
    const word = terminal.status?.state
    const inTurn = !terminal.reported || word === 'working' || (word === undefined && terminal.turn <= (grace?.turn ?? 0))
    if (!grace || !inTurn || this.now() >= Date.parse(grace.until)) { this.graceful.delete(assignmentId); return }
    this.graceful.set(assignmentId, payload)
    const waits = terminal.reported ? 'once its turn ends' : 'unless it exits first'
    throw new Later(`worker ${name} reported; it is stopped ${waits}, at the latest at ${grace.until}`)
  }
  /** Whether an ended worker's terminal stays in hc: its recipe keeps it, or `removeEnded` is off. */
  private keeps(binding: HcBinding): boolean {
    return !this.tunables.removeEnded || !!this.host.machine.recipes[binding.recipe]?.keep
  }
  /** Once a Ticket has ended, queues the removal of each of its ended workers, or records that each is kept. */
  private removeLater(ticketId: string): void {
    const { store } = this.host
    const ticket = store.tickets.get(ticketId)
    if (!ticket || liveTicket(ticket)) return
    const checkout = store.get(WORKTREE(ticketId))
    if (checkout && !checkout.removedAt && !checkout.kept) this.host.effects.enqueue('hc-worktree-rm', ticketId, { ticketId })
    for (const { id } of ticket.assignments) {
      const binding = store.get(BINDING(id))
      if (binding?.state !== 'ended' || binding.removedAt || binding.kept) continue
      if (this.keeps(binding)) store.set(BINDING(id), { ...binding, kept: true })
      else this.host.effects.enqueue('hc-rm', id, { ticketId, assignmentId: id })
    }
  }
  /** At a start: queues the removal of ended workers of ended Tickets that no removal reached, at most `SWEEP_TERMINALS`. */
  private sweepEnded(): number {
    const { store, effects } = this.host
    const swept = store.keys(BINDING).flatMap(name => {
      const binding = store.get(name), assignmentId = name.slice(BINDING.prefix.length)
      if (binding?.state !== 'ended' || binding.removedAt || binding.kept || !binding.ticket || this.keeps(binding)) return []
      const ticket = store.tickets.get(binding.ticket)
      return ticket && !liveTicket(ticket) ? [{ ticketId: binding.ticket, assignmentId, at: binding.ended?.at ?? binding.launchedAt }] : []
    }).sort((a, b) => a.at.localeCompare(b.at)).slice(0, SWEEP_TERMINALS)
    for (const { ticketId, assignmentId } of swept) effects.enqueue('hc-rm', assignmentId, { ticketId, assignmentId })
    // The checkouts of Tickets that ended while no floor ran, or before their removal was queued.
    for (const name of store.keys(WORKTREE)) {
      const ticketId = name.slice(WORKTREE.prefix.length)
      const ticket = store.tickets.get(ticketId), record = store.get(name)
      if (ticket && !liveTicket(ticket) && record && !record.removedAt && !record.kept) effects.enqueue('hc-worktree-rm', ticketId, { ticketId })
    }
    return swept.length
  }
  /** The `hc-rm` effect: removes an ended worker's terminal from hc, once its Ticket has ended; a gone terminal counts as removed. */
  private async removeQueued({ ticketId, assignmentId }: { ticketId: string; assignmentId: string }): Promise<void> {
    const { store } = this.host
    const ticket = store.tickets.get(ticketId)
    const binding = store.get(BINDING(assignmentId))
    if (!ticket || liveTicket(ticket) || binding?.state !== 'ended' || binding.removedAt || binding.kept) return
    const core = await this.coreId()
    const terminal = binding.core === core && binding.address ? await this.hc.get(binding.address) : undefined
    if (terminal && this.ours(terminal, assignmentId)) {
      if (terminal.state === 'live') throw new Later(`worker ${binding.name} still runs; it is removed once it ended`)
      await this.hc.rm(terminal.address).catch((error: unknown) => { if (!(error instanceof HcNotFound)) throw error })
    }
    store.atomic(() => { store.set(BINDING(assignmentId), { ...store.get(BINDING(assignmentId)) ?? binding, removedAt: this.iso() }) })
  }
  /**
   * At a start: looks at every live worker of this floor that carries an Assignment's labels and settles it one way (`judgeStray`):
   * a running binding owns it (adopted), its launch adopts it, a standing worker that lent itself gets itself back, or no running
   * binding owns it and it is stopped, with the reason recorded on its Ticket (`terminal.fenced`). A standing worker without an
   * Assignment's labels (`worker-binding:`) is never touched here.
   */
  private async strays(): Promise<void> {
    const core = (await this.hc.hello()).core.id
    const terminals = await this.hc.list({ labels: { [LABEL.id]: this.host.masterId } })
    const { store } = this.host
    for (const terminal of terminals) {
      const assignmentId = terminal.labels[LABEL.assignment]
      if (terminal.state !== 'live' || terminal.labels[LABEL.role] !== 'worker' || !assignmentId) continue
      const verdict = judgeStray(terminal, assignmentId, { core, binding: store.get(BINDING(assignmentId)), standing: lenderOf(store, terminal.address, core) })
      if (verdict.kind === 'adopt' || verdict.kind === 'leave') continue
      const ticket = terminal.labels[LABEL.ticket]
      const record = (action: string, reason: string): void => {
        store.appendEvent({ type: 'terminal.fenced', at: this.iso(), ...ticket ? { ticket } : {},
          data: { address: terminal.address, name: terminal.name, assignment: assignmentId, action, reason } })
      }
      if (verdict.kind === 'release') {
        await giveBack(this.loanHost(), verdict.standing).then(() => {
          record('released', verdict.reason)
          this.host.log.warn('terminal %s: %s', terminal.address, verdict.reason)
        }, (error: unknown) => { this.host.log.warn('could not give back standing worker %s: %s', verdict.standing.worker, message(error)) })
        continue
      }
      try {
        // A kill that answers before the program ended is not an end (hc refuses to remove a live terminal): said, so nobody reads it as one.
        const action = await removeKilled(this.hc, await this.hc.kill(terminal.address)) === 'live' ? 'stop-sent' : 'stopped'
        const reason = `${verdict.reason}; ${action === 'stopped' ? 'it was stopped' : 'its stop was sent but its program was still ending'}`
        record(action, reason)
        this.host.log.warn('terminal %s: %s', terminal.address, reason)
      } catch (error) {
        const reason = `${verdict.reason}; it could not be stopped: ${message(error)}`
        record('stop-failed', reason)
        this.host.log.warn('terminal %s: %s', terminal.address, reason)
      }
    }
  }
  /**
   * Removes the briefs and launch tokens under `stateDir` that belong to no Assignment of an open Ticket. A brief that
   * cannot be removed is logged and left for the next sweep; files not named `<Assignment ID>.<ext>` stay.
   */
  private async sweepFiles(): Promise<void> {
    const { stateDir } = this.host.machine
    for (const [dir, ext] of [['briefs', '.json'], ['tokens', '.token']] as const) {
      const directory = join(stateDir, dir)
      let files: string[]
      try { files = await readdir(directory) }
      catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') this.host.log.warn('could not sweep %s: %s', directory, message(error)); continue }
      // Read after the listing: the Assignment of any file listed exists by now, so an open Ticket's file is never taken.
      const open = new Set([...this.host.store.tickets.open().flatMap(ticket => ticket.assignments.filter(item => item.state !== 'ended').map(item => item.id)),
        // A standing worker's token is the file its program was started with, and a loan reissues it: never swept.
        ...this.host.store.keys(KV.workers.binding).map(name => standingId(name.slice(KV.workers.binding.prefix.length)))])
      for (const file of files) {
        if (!file.endsWith(ext) || open.has(file.slice(0, -ext.length))) continue
        await rm(join(directory, file), { force: true }).catch((error: unknown) => { this.host.log.warn('could not remove %s: %s', join(directory, file), message(error)) })
      }
    }
  }

  // ---- views -----------------------------------------------------------------------------------------------------

  /** A worker as the launch events show it (`ctx.orchestrator.workers` shows the same). */
  private view(assignmentId: string, binding: HcBinding): WorkerView { return workerViewOf(assignmentId, binding) }
  private iso(): string { return new Date(this.now()).toISOString() }
}
