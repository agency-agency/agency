// Derived from mecattaf/dsh-superagent-prototype@27e244b (MIT), src/sources/workflow-runs.ts
// Changed: `recipe` for `pair` (alias kept on start); no setup gate; usage read from the hc bindings; `abort` and `trace` added; per-run stop signals; imports re-pointed; runs start through the `workflowEngine` with the Source as its provider, each under a Cordis fiber whose disposal cancels it (WK); `hold` and `resume` between nodes, the hold kept on the run's record until the run resumes or ends (S1); the agent budget read from the start request, like the token budget (S1); a node of an ended run whose Ticket ended reads `stopped` (H3); a run's token `budget`, kept on its record and passed through the engine's start request to the interpreter's `budgetTotal` (L2); a settled node is charged the tokens its workers' transcripts report (`workerUsage`, N4); no `concurrency` of the Source's passed to the interpreter.
/**
 * Starts, drives, resumes and reports workflow runs: each run is the interpreter over its pinned script and a `TicketBackend`.
 * The runs go through the floor's workflow contract, the `workflowEngine` service: the Source is its provider, and a run
 * starts as an engine run under the Source's own `wf-` id, so its `workflow/*` events reach every listener without touching
 * the run. Each run has a Cordis fiber under the Source's: disposing it cancels the run, so an abort, a remount or the
 * floor's disposal parks the interpreter the Cordis way.
 */
import type { Context, Fiber, Volatile } from '@deepseek-ai/cordis'
import { createHash, randomBytes } from 'node:crypto'
import { readFileSync, statSync } from 'node:fs'
import { dirname, isAbsolute, join, resolve } from 'node:path'
import { UserError, key, reasonText, threadKey, type Ticket } from '@factory-floor/core'
import { KV } from '@factory-floor/store'
import { extractMeta, runWorkflow, type LoadedJournal, type RunResult, type WorkflowSource } from '@factory-floor/workflow'
import { engineMeta, engineSink, type WorkflowEmit, type WorkflowProvider, type WorkflowRun as EngineRun, type WorkflowStartRequest } from '@factory-floor/workflow-engine'
import { addUsage, usageValue, type TokenUsage } from '../executor/usage.ts'
import { workerViewOf } from '../executor/view.ts'
import { occurrenceRef, type OccurrenceRef } from '../scheduled-outcomes.ts'
import type { WorkerView } from '../runtime-types.ts'
import { sourceContext, type SourceContext, type SourceHost } from './host.ts'
import { retriedOnResume, TicketBackend, ticketOf, TicketWaiter, untaken, type Waited } from './workflow-backend.ts'
import { KvJournal, type JournalLine, type RunHold, type WorkflowRun, type WorkflowState } from './workflow-store.ts'
import { MAX_BUDGET, type WorkflowStart, type WorkflowToolRuns } from './workflow-tools.ts'
import { MAX_ATTEMPTS, nodeThread, nodeTriggerId, SOURCE } from './workflow-trigger.ts'

/** How often a node whose Ticket ended looks whether its workers ended, before it reads their usage (`usageWaitSeconds`). */
const USAGE_POLL_MS = 100
/** What the workflow Source logs through: the plugin's Cordis logger. */
export interface RunsLogger { info(format: string, ...args: unknown[]): void; warn(format: string, ...args: unknown[]): void }
/**
 * The workflow Source's machine settings, as the plugin's Config declares them; `pollMs` and `offeredWarnSeconds` are read at
 * each use. None bounds a run's agent() calls in flight: each is a node Ticket, admitted by rule.
 */
export interface RunsConfig { pollMs: Volatile<number>; offeredWarnSeconds: Volatile<number>; usageWaitSeconds: Volatile<number>; maxAttempts: number; recipe: string }
/** A start request: `recipe` is the default worker recipe of the run's nodes, `pair` its former name, accepted as an alias. */
export type StartRequest = WorkflowStart
export interface StartResult { run_id: string; state: 'started' | 'already-started'; script_sha256: string; name: string; max_agents?: number; budget?: number }
/**
 * What the runs do outside the Source: stop a node Ticket of an aborted run, and ask the
 * tokens a node's worker used (the `floor/worker-usage` listeners, N4; absent, nothing is charged to a run's budget).
 */
export interface RunsHooks {
  stopTicket(ticketId: string, reason: string): void
  workerUsage?(worker: WorkerView): Promise<TokenUsage | undefined>
}
/** A run's journal, line by line, as the interpreter wrote it. */
export interface RunTrace { run_id: string; lines: JournalLine[] }
/**
 * Where a node is: `waiting` before its Trigger exists, `offered` while it waits for or is in the Eval its run's admission
 * decides, `held` once it was decided without a Ticket (its run no longer ran, or a person decided), `unavailable` once its Eval
 * ended without an assessment, `ticket` while its Ticket works, and `done` or `null` once its result or failure is journaled.
 * A held or unavailable node waits, and is offered again once its Trigger is requeued. A node answered from the journal on a
 * resume is `done` or `null` as its line says. Its latest Trigger and its Ticket, when the Store has them, come with every
 * state but `waiting`; a held or unavailable node also gives when its Decision was recorded and why, and an offered node in an
 * Eval when that Eval started. A node whose run ended while its Ticket worked (an abort stops that Ticket) is `stopped` once
 * the Ticket has ended, as no result or failure of it is journaled then.
 */
export type NodeState = 'waiting' | 'offered' | 'held' | 'unavailable' | 'ticket' | 'stopped' | 'done' | 'null'
export interface NodeStatus {
  node: string; label?: string; phase?: string; trigger_id?: string; ticket_id?: string; state: NodeState; decided_at?: string; reason?: string
  offered_since?: string
}
export interface RunStatus {
  run_id: string; name: string; state: WorkflowRun['state']; cwd: string; started_at: string; ended_at?: string; error?: string; nodes: NodeStatus[]; max_agents?: number
  budget?: number
  /** Present while the run is on hold: who held it, when, after which node, and why when given. Its `state` stays `running`. */
  hold?: RunHold
  /** Present when a scheduled occurrence started the run: which one, so `agency scheduled outcomes` and the run meet (T10). */
  occurrence?: OccurrenceRef
}
/** At most this many runs, the newest, answer a status request that names none; fixed, as it only bounds one answer and `run_id` reaches any older run. */
const STATUS_RUNS = 20
/** A threshold in seconds, as the health detail and the log word it. */
const span = (seconds: number): string => seconds % 3600 === 0 ? `${seconds / 3600} h` : seconds % 60 === 0 ? `${seconds / 60} min` : `${seconds} s`

const sha256 = (text: string): string => createHash('sha256').update(text).digest('hex')
/** A node's name from the content identity its journal line carries, as its Triggers name it (`nodeOf`); undefined for a line without one. */
function nodeName(cid: string | undefined): string | undefined {
  const match = cid === undefined ? undefined : /^c1:([0-9a-f]{16})[0-9a-f]*#(\d+)$/.exec(cid)
  return match ? `${match[1]!}-o${match[2]!}` : undefined
}
/** The run's record without its hold, as a resume or the run's end leaves it. */
const unheld = ({ hold: _hold, ...run }: WorkflowRun): WorkflowRun => run
/** Why a run that is not aborted is cancelled: its interpreter is parked, and it resumes from its journal at the Source's next start. */
export const PARKED = 'parked: the workflow Source stopped driving it; it resumes from its journal at the next start'
/** What the provider answers the engine for a run. */
type ProviderResult = Awaited<ReturnType<WorkflowProvider['start']>['result']>
/**
 * A run this process drives: the controller that parks its interpreter, the Cordis fiber whose disposal cancels it, its engine
 * run, and the abort's reason once an abort ended it (else a cancellation parks it).
 */
interface Driven { readonly own: AbortController; fiber?: Fiber; handle?: EngineRun; reason?: string }
/** A run's fiber (V1's `RunNode`): it holds nothing but the run's cancellation, which its effect's cleanup runs. */
const RunFiber = {
  name: 'workflow-run',
  apply(ctx: Context, config: { run: string; disposed: () => void }): void {
    ctx.effect(() => config.disposed, `workflow run ${config.run}`)
  },
}
const message = (error: unknown): string => error instanceof Error ? error.message : String(error)

/**
 * Resolves `workflow()` as the interpreter does, with the run's directory in place of the process's, and keeps each child it
 * reads in the Store, so a resumed run reads the child its first start read whatever the file holds now.
 */
export function pinnedResolver(store: WorkflowState, run: Pick<WorkflowRun, 'id' | 'cwd' | 'scriptPath'>) {
  return (ref: string, fromPath: string | undefined): WorkflowSource => {
    const pin = KV.workflow.nested(run.id, key(fromPath ?? '', ref).slice(0, 16))
    const pinned = store.state.get(pin)
    const text = pinned && store.state.get(KV.workflow.script(pinned.sha256))
    if (pinned && text !== undefined) return { source: text, path: pinned.path }
    const base = dirname(fromPath ?? run.scriptPath)
    const candidates = ref.endsWith('.js') ? [isAbsolute(ref) ? ref : resolve(base, ref)]
      : [join(base, `${ref}.js`), join(run.cwd, '.claude', 'workflows', `${ref}.js`)]
    for (const path of candidates) {
      let source: string
      try { source = readFileSync(path, 'utf8') } catch { continue /* Not readable at this candidate path; try the next. */ }
      const digest = sha256(source)
      store.atomic(() => { store.state.set(KV.workflow.script(digest), source); store.state.set(pin, { path, sha256: digest }) })
      return { source, path }
    }
    throw new Error(`workflow(): cannot resolve '${ref}' (looked in ${candidates.join(', ')})`)
  }
}

/** A node's `usage`: the tokens its Tickets' workers used, once every unit of them ended and printed its usage (see `nodeUsage`). */
export interface NodeStatus { usage?: TokenUsage }
/** A run's `usage` (see `RunUsage`). */
export interface RunStatus { usage: RunUsage }
/**
 * What a run's nodes used: `total`, while `measured_nodes` is not 0, sums the nodes measured, keeping a bucket only when each
 * of them reports it; `unmeasured_nodes` counts those with an ended unit whose usage is not known, such as one whose Executor
 * records none. A node with a unit that still runs, or none that ended, is neither.
 */
export interface RunUsage { total?: TokenUsage; measured_nodes: number; unmeasured_nodes: number }
/**
 * The tokens the Tickets of every attempt of a node used, from the hc binding the Executor keeps for each of their
 * Assignments: `unknown` once one ended with no usage recorded; else undefined while one still runs or none ended, and their
 * sum once all ended. A Ticket two attempts share counts once.
 */
export function nodeUsage(source: Pick<SourceContext, 'state' | 'threads' | 'tickets' | 'triggers'>, run: string, node: string): TokenUsage | 'unknown' | undefined {
  const thread = threadKey({ source: SOURCE, id: nodeThread(run, node) })
  const seen = new Set<string>()
  let total: TokenUsage | undefined, running = false
  for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
    const trigger = nodeTriggerId(run, node, attempt)
    const ticket = source.triggers.get(trigger) && ticketOf(source, trigger, thread)
    if (!ticket || seen.has(ticket.id)) continue
    seen.add(ticket.id)
    for (const assignment of ticket.assignments) {
      const binding = source.state.get(KV.hc.binding(assignment.id))
      if (binding ? binding.state !== 'ended' : !assignment.endedAt) { running = true; continue }
      if (!binding?.usage) return 'unknown'
      total = total ? addUsage(total, binding.usage) : binding.usage
    }
  }
  return running ? undefined : total
}

/**
 * A node's Thread key and the Trigger id of its latest attempt, or undefined before its first. It looks from the most attempts
 * the Config allows, so lowering `maxAttempts` after a run made a later attempt still names that attempt.
 */
function latestAttempt(source: Pick<SourceContext, 'triggers'>, run: string, node: string) {
  for (let attempt = MAX_ATTEMPTS; attempt >= 1; attempt--) {
    const trigger = nodeTriggerId(run, node, attempt)
    if (source.triggers.get(trigger)) return { trigger, thread: threadKey({ source: SOURCE, id: nodeThread(run, node) }) }
  }
  return undefined
}

/**
 * The workflow Source at work: it starts runs on request, drives each one with the interpreter, journals it in the Store, and
 * after a restart resumes every run that had not ended, answering finished calls from the journal without raising them again.
 */
export class WorkflowRuns implements WorkflowToolRuns {
  private source: SourceContext | undefined
  private waiter: TicketWaiter | undefined
  private readonly stopped = new AbortController()
  /** The runs this process drives, each with the controller that parks it alone and the fiber that cancels it. */
  private readonly driving = new Map<string, Driven>()
  /** The held runs this process drives, each with the gate its nodes wait at before they raise a Trigger. The record's `hold` is the truth. */
  private readonly gates = new Map<string, PromiseWithResolvers<void>>()
  /**
   * `cordis` is the Cordis context the runs live under: its `workflowEngine` starts them, and each run's fiber is plugged under
   * it, so disposing it (the Source plugin's own context) cancels every run.
   */
  constructor(private readonly host: SourceHost, private readonly config: RunsConfig, private readonly logger: RunsLogger,
    private readonly hooks: RunsHooks, private readonly cordis: Context) {}
  /**
   * The Source as the engine's provider. A run's options, journal and resume input stay inside the Source: the provider reads
   * them from the Store by the run's id, and refuses a run the Source did not start.
   */
  readonly provider: WorkflowProvider = { name: SOURCE, start: (request, emit) => this.run(request, emit) }

  /** Waits for the floor to start, then resumes every run that had not ended; it resolves once they are under way, not once they end. */
  async start(): Promise<void> {
    const source = this.source = sourceContext(this.host, { kind: SOURCE, health: [SOURCE] })
    this.waiter = new TicketWaiter(source, () => this.config.pollMs.get(), node => { this.observed(node) },
      () => this.config.offeredWarnSeconds.get() * 1000)
    // A stop while the floor is still starting ends the start at once, so the plugin's disposal never waits for it.
    const stopped = new Promise<void>(resolve => { this.stopped.signal.addEventListener('abort', () => { resolve() }, { once: true }) })
    await Promise.race([source.ready, stopped])
    if (this.stopped.signal.aborted) return
    for (const run of this.runs()) if (run.state === 'running') this.drive(run)
    this.reportHealth()
  }
  /** Parks every waiting call and disposes every run's fiber: nothing more is journaled, and the runs resume on the next start. */
  stop(): void {
    this.stopped.abort(PARKED)
    this.waiter?.stop()
    for (const [id, driven] of [...this.driving]) this.dispose(id, driven)
  }
  /**
   * Starts a run of a script in a directory, once per `trigger_id`; the script's text is kept, and a resume reads that text.
   * @throws UserError when the Source is not running, `cwd` is not an absolute directory, or the script cannot be read or has no valid meta.
   */
  startRun(request: StartRequest): StartResult {
    const source = this.ready()
    if (request.max_agents !== undefined && (!Number.isSafeInteger(request.max_agents) || request.max_agents < 1 || request.max_agents > 1_000_000)) {
      throw new RangeError('workflow max_agents must be a finite integer from 1 through 1000000')
    }
    if (request.budget !== undefined && (!Number.isSafeInteger(request.budget) || request.budget < 1 || request.budget > MAX_BUDGET)) {
      throw new RangeError(`workflow budget must be a finite integer from 1 through ${MAX_BUDGET}`)
    }
    let directory = false
    try { directory = isAbsolute(request.cwd) && statSync(request.cwd).isDirectory() } catch { /* A missing directory is refused below. */ }
    if (!directory) throw new UserError('workflowCwd', { cwd: request.cwd })
    const scriptPath = resolve(request.cwd, request.script)
    let text: string
    try { text = readFileSync(scriptPath, 'utf8') } catch (error) { throw new UserError('workflowScript', { script: scriptPath, error: message(error) }) }
    let name: string
    try { name = extractMeta(text).meta.name } catch (error) { throw new UserError('workflowMeta', { script: scriptPath, error: message(error) }) }
    const digest = sha256(text)
    const args = request.args
    // As the interpreter's `routeRecipe` reads a call, `recipe` wins over its alias when both are named.
    const recipe = request.recipe ?? request.pair ?? (this.config.recipe || undefined)
    const id = request.trigger_id
      ? `wf-${key('workflow-run', request.trigger_id, digest, request.cwd, JSON.stringify(args ?? null)).slice(0, 12)}`
      : `wf-${randomBytes(6).toString('hex')}`
    const existing = source.state.get(KV.workflow.run(id))
    if (existing) return { run_id: id, state: 'already-started', script_sha256: existing.scriptSha256, name: existing.name,
      ...existing.maxAgents !== undefined && { max_agents: existing.maxAgents },
      ...existing.budgetTotal !== undefined && { budget: existing.budgetTotal } }
    const run: WorkflowRun = { id, name, scriptPath, scriptSha256: digest, cwd: request.cwd, ...args !== undefined && { args },
      ...recipe !== undefined && { recipe }, ...request.trigger_id !== undefined && { requestedBy: request.trigger_id },
      ...request.max_agents !== undefined && { maxAgents: request.max_agents },
      ...request.budget !== undefined && { budgetTotal: request.budget },
      state: 'running', startedAt: new Date().toISOString(), seq: 0 }
    source.atomic(() => { source.state.set(KV.workflow.script(digest), text); source.state.set(KV.workflow.run(id), run) })
    this.drive(run)
    this.reportHealth()
    return { run_id: id, state: 'started', script_sha256: digest, name, ...run.maxAgents !== undefined && { max_agents: run.maxAgents },
      ...run.budgetTotal !== undefined && { budget: run.budgetTotal } }
  }
  /**
   * The state of one run and of each of its nodes, or of the newest runs when `runId` names none.
   * @throws UserError when the Source is not running or `runId` names no run.
   */
  status(runId?: string): RunStatus[] {
    const source = this.ready()
    if (runId !== undefined) {
      const run = source.state.get(KV.workflow.run(runId))
      if (!run) throw new UserError('unknownWorkflowRun', { run: runId })
      return [this.runStatus(source, run)]
    }
    return this.runs().sort((a, b) => b.startedAt.localeCompare(a.startedAt)).slice(0, STATUS_RUNS).map(run => this.runStatus(source, run))
  }
  /**
   * Aborts a running run: the run ends `failed` with the error `aborted` (and the reason given), the nodes it waits for are
   * dropped, each open Ticket of its nodes is stopped, and its fiber is disposed, which parks its interpreter and cancels its
   * engine run with that error. Once the run has ended in the Store its journal takes no line, so nothing more is journaled
   * while Cordis runs the fiber's disposers. A node whose admission is still queued is then ignored, as its run no longer
   * runs. A run that already ended is left as it is.
   * @throws UserError when the Source is not running or `runId` names no run.
   */
  abort(runId: string, reason?: string): RunStatus {
    const source = this.ready()
    const run = source.state.get(KV.workflow.run(runId))
    if (!run) throw new UserError('unknownWorkflowRun', { run: runId })
    if (run.state !== 'running') return this.runStatus(source, run)
    const error = reason ? `aborted: ${reason}` : 'aborted'
    const driven = this.driving.get(runId)
    this.driving.delete(runId)
    this.waiter?.forget(`wf:${runId}:`)
    const ended = source.atomic(() => {
      const updated: WorkflowRun = { ...unheld(run), state: 'failed', result: null, error, endedAt: new Date().toISOString() }
      source.state.set(KV.workflow.run(runId), updated)
      return updated
    })
    const nodeOfRun = (trigger: string) => trigger.startsWith(`wf:${runId}:`)
    for (const ticket of source.tickets.open().filter(item => item.origin.triggerIds.some(nodeOfRun))) {
      this.hooks.stopTicket(ticket.id, `The workflow run ${runId} was aborted.`)
    }
    if (driven) { driven.reason = error; this.dispose(runId, driven) }
    this.logger.info('workflow: run %s aborted%s', runId, reason ? ` (${reason})` : '')
    this.reportHealth()
    return this.runStatus(source, ended)
  }
  /**
   * Holds a running run between nodes: the nodes already running finish and their results are journaled, and no node of the run
   * starts until `resume`, neither one the script asks for next nor one whose admission is still to run. The hold is on the
   * run's record, so it survives a restart: the run is driven again as held. `after` names the node the journal had last
   * started. A run already held keeps its first hold; a run that ended is left as it is.
   * @throws UserError when the Source is not running or `runId` names no run.
   */
  hold(runId: string, by = 'the person', reason?: string): RunStatus {
    const source = this.ready()
    const run = source.state.get(KV.workflow.run(runId))
    if (!run) throw new UserError('unknownWorkflowRun', { run: runId })
    if (run.state !== 'running' || run.hold) return this.runStatus(source, run)
    const last = KvJournal.load(source, runId).startOrder.at(-1)
    const after = last && (last.label ?? nodeName(last.cid))
    const held: WorkflowRun = { ...run, hold: { by, at: new Date().toISOString(), ...after !== undefined && { after }, ...reason !== undefined && { reason } } }
    source.atomic(() => { source.state.set(KV.workflow.run(runId), held) })
    if (this.driving.has(runId)) this.closeGate(runId)
    this.logger.info('workflow: run %s held by %s%s', runId, by, reason ? ` (${reason})` : '')
    this.reportHealth()
    return this.runStatus(source, held)
  }
  /**
   * Releases a held run: its waiting nodes start, and it goes on from its journal, which no node that finished is run again from.
   * A run that is not held is left as it is.
   * @throws UserError when the Source is not running or `runId` names no run.
   */
  resume(runId: string): RunStatus {
    const source = this.ready()
    const run = source.state.get(KV.workflow.run(runId))
    if (!run) throw new UserError('unknownWorkflowRun', { run: runId })
    if (run.state !== 'running' || !run.hold) return this.runStatus(source, run)
    const resumed = unheld(run)
    source.atomic(() => { source.state.set(KV.workflow.run(runId), resumed) })
    this.openGate(runId)
    this.logger.info('workflow: run %s resumed', runId)
    this.reportHealth()
    return this.runStatus(source, resumed)
  }
  /**
   * The journal of a run, line by line.
   * @throws UserError when the Source is not running or `runId` names no run.
   */
  trace(runId: string): RunTrace {
    const source = this.ready()
    if (!source.state.get(KV.workflow.run(runId))) throw new UserError('unknownWorkflowRun', { run: runId })
    return { run_id: runId, lines: KvJournal.text(source, runId).split('\n').filter(Boolean).map(line => JSON.parse(line) as JournalLine) }
  }
  /** Settles the nodes that wait for `ticket`, which has just ended. */
  ticketEnded(ticket: Ticket): void { this.waiter?.ended(ticket) }
  /** How many runs this process drives now. */
  get active(): number { return this.driving.size }

  /** Closes the gate of a run this process drives: its nodes that have no Trigger yet wait at it. */
  private closeGate(runId: string): void {
    if (!this.gates.has(runId)) this.gates.set(runId, Promise.withResolvers<void>())
  }
  /** Opens a run's gate, if closed: the nodes that wait at it go on. */
  private openGate(runId: string): void {
    this.gates.get(runId)?.resolve()
    this.gates.delete(runId)
  }
  private ready(): SourceContext {
    if (!this.source || this.stopped.signal.aborted) throw new UserError('sourceNotRunning', { source: SOURCE })
    return this.source
  }
  private runs(): WorkflowRun[] {
    const source = this.source!
    return source.state.keys(KV.workflow.run).flatMap(name => { const run = source.state.get(name); return run ? [run] : [] })
  }
  /**
   * Drives a run that runs in the Store: it plugs the run's fiber, then starts the run on the engine under the run's id, which
   * calls back into `run` as the engine's provider. Once the engine run settles, it is detached and its fiber disposed.
   */
  private drive(run: WorkflowRun): void {
    const source = this.source!
    const script = source.state.get(KV.workflow.script(run.scriptSha256))
    if (script === undefined) { this.finish(run.id, { status: 'failed', result: null, error: `the script ${run.scriptSha256} it was started with is not kept` }); return }
    let meta: WorkflowStartRequest['meta']
    // A kept script whose meta no longer parses fails as the interpreter would fail it.
    try { meta = engineMeta(script) } catch (error) { this.finish(run.id, { status: 'failed', result: null, error: String(error) }); return }
    const driven: Driven = { own: new AbortController() }
    this.driving.set(run.id, driven)
    try {
      driven.fiber = this.cordis.plugin(RunFiber, { run: run.id, disposed: () => { this.cancel(run.id, driven) } })
    } catch {
      // The Source's own fiber is unloading: the run stays parked, and resumes from its journal at the next start.
      this.driving.delete(run.id)
      return
    }
    // A run held when the floor stopped is driven again held: nothing of it starts until it is resumed.
    if (run.hold) this.closeGate(run.id)
    const handle = driven.handle = this.cordis.workflowEngine.start({ id: run.id, script, meta, parent: {},
      ...run.args !== undefined && { args: run.args }, ...run.recipe !== undefined && { recipe: run.recipe },
      ...run.maxAgents !== undefined && { maxTotalAgents: run.maxAgents },
      ...run.budgetTotal !== undefined && { budgetTotal: run.budgetTotal } })
    void handle.result.then(() => { void handle.dispose(); this.dispose(run.id, driven) })
  }
  /**
   * The provider's start of a run the Source drives: the interpreter over the run's pinned script, its `TicketBackend`, its
   * journal in the Store and, once it wrote a line, the journal it resumes from, with the interpreter's events going to the
   * engine. Identity is the interpreter's own: content identity, failures replayed. A cancel aborts the run's controller, which
   * parks every waiting call; the engine's result then settles `cancelled` at once while the parked interpreter writes nothing.
   */
  private run(request: WorkflowStartRequest & { id: string }, emit: WorkflowEmit): ReturnType<WorkflowProvider['start']> {
    const source = this.source, driven = this.driving.get(request.id)
    const run = source?.state.get(KV.workflow.run(request.id))
    if (!source || !driven || run?.state !== 'running') {
      return { result: Promise.resolve({ value: null, stopReason: 'error', errorCode: 'INVALID_ARGUMENT',
        error: `workflow: the Source drives only the runs it started, and ${request.id} is not one it drives; start a run with orchestrator_workflow_start` }),
      cancel() {} }
    }
    const signal = AbortSignal.any([this.stopped.signal, driven.own.signal])
    const parkedResult = (): ProviderResult => ({ value: null, stopReason: 'cancelled', errorCode: 'CANCELLED',
      error: typeof signal.reason === 'string' ? signal.reason : PARKED })
    const parked = new Promise<ProviderResult>(resolve => {
      if (signal.aborted) resolve(parkedResult())
      else signal.addEventListener('abort', () => { resolve(parkedResult()) }, { once: true })
    })
    const backend = new TicketBackend({ source, run, waiter: this.waiter!, signal, usage: ticket => this.ticketUsage(source, ticket, signal),
      held: () => this.gates.get(run.id)?.promise })
    // A run that wrote its first line resumes from its journal, which writes no second `launched` line.
    const resumeFrom: LoadedJournal | undefined = run.seq > 0 ? KvJournal.load(source, run.id) : undefined
    const ended = runWorkflow(request.script, {
      backend, runId: run.id, scriptPath: run.scriptPath, ...run.args !== undefined && { args: run.args },
      journal: new KvJournal(source, run.id, signal), ...resumeFrom && { resumeFrom },
      events: engineSink({ id: run.id, meta: request.meta }, emit),
      cacheIdentity: 'content', resumeFailures: 'replay', isRetryableFailure: retriedOnResume,
      maxAttempts: this.config.maxAttempts, resolveWorkflow: pinnedResolver(source, run),
      // The agent budget and the token budget both come from the request, which the Source filled from the run's record.
      ...request.maxTotalAgents !== undefined && { maxAgents: request.maxTotalAgents },
      ...request.budgetTotal !== undefined && { budgetTotal: request.budgetTotal },
    }).catch((error: unknown) => ({ status: 'failed' as const, result: null, error: String(error) }))
      .then((result): ProviderResult => {
        // A run parked by a stop or an abort is no longer driven here; an abort has already let its entry go.
        if (this.driving.get(run.id) === driven) this.driving.delete(run.id)
        if (signal.aborted) return parkedResult()
        this.finish(run.id, result)
        this.reportHealth()
        return result.status === 'completed' ? { value: result.result ?? null, stopReason: 'completed' }
          : { value: null, stopReason: 'error', errorCode: 'RUN_FAILED', ...result.error !== undefined && { error: result.error } }
      })
      // An unhandled rejection would end the floor, so a run whose end cannot be recorded becomes the Source's health.
      .catch((error: unknown): ProviderResult => {
        source.report(SOURCE, { state: 'error', detail: `run ${run.id} ended unrecorded: ${String(error)}` })
        return { value: null, stopReason: 'error', errorCode: 'RUN_FAILED', error: String(error) }
      })
    return { result: Promise.race([ended, parked]), cancel: reason => { driven.own.abort(reason ?? PARKED) } }
  }
  /**
   * Cancels a driven run, as its fiber's disposal does: its engine run is cancelled with the abort's error, or as parked, which
   * aborts the run's controller; its waiting nodes are let go, and it is no longer driven. Its journal and record stay as they
   * are, so a parked run resumes at the next start. Cancelling twice, or a run that has settled, changes nothing.
   */
  private cancel(runId: string, driven: Driven): void {
    const reason = driven.reason ?? PARKED
    driven.handle?.cancel(reason)
    driven.own.abort(reason)
    this.waiter?.forget(`wf:${runId}:`)
    // The nodes waiting at a hold are let go: the run is parked or ended, and they start nothing.
    this.openGate(runId)
    if (this.driving.get(runId) !== driven) return
    this.driving.delete(runId)
    if (!this.stopped.signal.aborted) this.reportHealth()
  }
  /**
   * Disposes a run's fiber, whose cleanup cancels the run. A fiber disposed before its apply ran has no cleanup to run, so the
   * cancel also follows the disposal (it changes nothing the second time).
   */
  private dispose(runId: string, driven: Driven): void {
    const fiber = driven.fiber
    if (!fiber) { this.cancel(runId, driven); return }
    // A fiber already being disposed (its parent's unload got there first) answers undefined.
    void Promise.resolve(fiber.dispose()).then(() => { this.cancel(runId, driven) },
      (error: unknown) => { this.logger.warn('workflow: run %s: its fiber failed to dispose: %s', runId, String(error)); this.cancel(runId, driven) })
  }
  private finish(id: string, result: Pick<RunResult, 'status' | 'result' | 'error'>): void {
    const source = this.source!
    source.atomic(() => {
      const run = source.state.get(KV.workflow.run(id))
      if (!run || run.state !== 'running') return
      const endedAt = new Date().toISOString()
      const updated: WorkflowRun = { ...unheld(run), state: result.status, result: result.result ?? null,
        ...result.error !== undefined && { error: result.error }, endedAt }
      source.state.set(KV.workflow.run(id), updated)
    })
  }
  /**
   * The tokens the workers of a node's Ticket used, from each Assignment's transcript (`workerUsage`): the sum of those known,
   * as a budget is better charged too little than not at all; undefined when none is known. A Ticket that ended first waits
   * for its workers to end, at most `usageWaitSeconds`: the worker's report ends the Ticket from inside a turn whose last
   * response it has not written yet (the recorded haiku turn, reader-claude's usage.spec.ts: an at-once read of the
   * transcript at the report, as `ChatService.usage` reads it, charges 334 of the turn's 404 output tokens; all 404 once
   * the worker ended, 2.3 s later). A Ticket still open (a failed or blocked report) is read at once. The
   * usage of a worker that ended goes on its hc binding too, where `nodeUsage` and the run's status read it. A listener that
   * throws is logged and counts as unknown.
   */
  private async ticketUsage(source: SourceContext, ticketId: string, signal: AbortSignal): Promise<TokenUsage | undefined> {
    const ask = this.hooks.workerUsage
    if (!ask || !source.tickets.get(ticketId)) return undefined
    await this.workersEnded(source, ticketId, signal)
    const ticket = source.tickets.get(ticketId)
    if (!ticket || signal.aborted) return undefined
    let total: TokenUsage | undefined
    for (const assignment of ticket.assignments) {
      const binding = source.state.get(KV.hc.binding(assignment.id))
      if (!binding) continue
      const used = usageValue(await ask(workerViewOf(assignment.id, binding)).catch((error: unknown) => {
        this.logger.warn('workflow: the usage of worker %s is not known: %s', binding.name, String(error))
        return undefined
      }))
      if (!used) continue
      total = total ? addUsage(total, used) : used
      // A worker that ended wrote its whole transcript: its usage is final, so its binding keeps it (`nodeUsage`, the status).
      if (binding.state === 'ended' && !signal.aborted) source.atomic(() => {
        const latest = source.state.get(KV.hc.binding(assignment.id))
        if (latest?.state === 'ended' && !latest.usage) source.state.set(KV.hc.binding(assignment.id), { ...latest, usage: used })
      })
    }
    return total
  }
  /** Resolves once every worker of the ended Ticket `ticketId` has ended, `usageWaitSeconds` have passed, or `signal` aborts. */
  private async workersEnded(source: SourceContext, ticketId: string, signal: AbortSignal): Promise<void> {
    const until = Date.now() + this.config.usageWaitSeconds.get() * 1000
    const running = (ticket: Ticket) => ticket.assignments.some(({ id }) => {
      const binding = source.state.get(KV.hc.binding(id))
      return binding !== undefined && binding.state !== 'ended'
    })
    for (;;) {
      const ticket = source.tickets.get(ticketId)
      if (!ticket?.ended || !running(ticket) || signal.aborted || Date.now() >= until) return
      await new Promise<void>(resolve => { setTimeout(resolve, USAGE_POLL_MS) })
    }
  }
  private runStatus(source: SourceContext, run: WorkflowRun): RunStatus {
    const journal = KvJournal.load(source, run.id)
    const usage: RunUsage = { measured_nodes: 0, unmeasured_nodes: 0 }
    const nodes = journal.startOrder.flatMap((started): NodeStatus[] => {
      const node = nodeName(started.cid)
      if (node === undefined) return []
      const head = { node, ...started.label !== undefined && { label: started.label }, ...started.phase !== undefined && { phase: started.phase } }
      const latest = latestAttempt(source, run.id, node)
      const ticket = latest && ticketOf(source, latest.trigger, latest.thread)
      const used = latest && nodeUsage(source, run.id, node)
      if (used === 'unknown') usage.unmeasured_nodes++
      else if (used) { usage.total = usage.total ? addUsage(usage.total, used) : used; usage.measured_nodes++ }
      const traced = { ...head, ...latest && { trigger_id: latest.trigger }, ...ticket && { ticket_id: ticket.id }, ...used && used !== 'unknown' && { usage: used } }
      if (journal.results.has(started.key)) return [{ ...traced, state: 'done' }]
      if (journal.lastFailed.has(started.key)) return [{ ...traced, state: 'null' }]
      if (!latest) return [{ ...head, state: 'waiting' }]
      if (ticket) return [{ ...traced, state: run.state !== 'running' && ticket.ended ? 'stopped' : 'ticket' }]
      const { state, decision, since } = untaken(source, latest.trigger, latest.thread)
      return [{ ...traced, state, ...decision && { decided_at: decision.at, reason: reasonText(decision.reason) },
        ...since !== undefined && { offered_since: since } }]
    })
    const occurrence = occurrenceRef(source, run.requestedBy)
    return { run_id: run.id, name: run.name, state: run.state, cwd: run.cwd, started_at: run.startedAt,
      ...run.endedAt !== undefined && { ended_at: run.endedAt }, ...run.error !== undefined && { error: run.error },
      ...run.maxAgents !== undefined && { max_agents: run.maxAgents }, ...run.budgetTotal !== undefined && { budget: run.budgetTotal },
      ...run.hold !== undefined && { hold: run.hold }, ...occurrence && { occurrence }, nodes, usage }
  }
  /**
   * A waiting node came to be held, unavailable or offered past the threshold, or left that state: the log says which once, and
   * the health counts them. None is offered again or expired here.
   */
  private observed({ trigger, state, decision, since }: Waited): void {
    if (state) {
      const meta = this.source?.triggers.get(trigger)?.meta ?? {}
      const node = String(meta.label ?? meta.node ?? trigger), why = decision ? reasonText(decision.reason) : 'no Decision recorded'
      const waits = 'it waits until its trigger %s is requeued'
      if (state === 'offered') {
        const unexpired = 'its admission has not run, so its trigger %s waits for it'
        this.logger.warn(`workflow: run %s: node %s has been offered since %s, more than %s; ${unexpired}`, meta.run, node, since,
          span(this.config.offeredWarnSeconds.get()), trigger)
      } else if (state === 'unavailable') this.logger.warn(`workflow: run %s: node %s was not assessed (%s); ${waits}`, meta.run, node, why, trigger)
      else this.logger.info(`workflow: run %s: node %s is held (%s); ${waits}`, meta.run, node, why, trigger)
    }
    this.reportHealth()
  }
  private reportHealth(): void {
    const running = this.driving.size, waiting = this.waiter?.size ?? 0
    const held = this.waiter?.count('held') ?? 0, unassessed = this.waiter?.count('unavailable') ?? 0, overdue = this.waiter?.count('offered') ?? 0
    const decided = [...held ? [`${held} held`] : [], ...unassessed ? [`${unassessed} not assessed`] : [],
      ...overdue ? [`${overdue} offered for more than ${span(this.config.offeredWarnSeconds.get())}`] : []]
    // A held run's gate outlives its driving by a moment once it ends; only the runs under way count.
    const onHold = [...this.gates.keys()].filter(id => this.driving.has(id)).length
    const detail = `${running} runs under way${onHold ? ` (${onHold} on hold)` : ''}, ${waiting} nodes waiting for their tickets${decided.length ? `: ${decided.join(', ')}` : ''}`
    this.source?.report(SOURCE, { state: 'ready', detail, at: new Date().toISOString() })
  }
}
