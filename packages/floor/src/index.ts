// Derived from mecattaf/dsh-superagent-prototype@27e244b (MIT), src/index.ts
// Changed: a function plugin named `orchestrator` over the `store` and `hc` services: reads floor.jsonc into the Machine, builds the composition, provides it; the engine switch stays; no DSH services, setup restart or settings page.
/**
 * The `orchestrator` Cordis service: the floor itself. It reads the host config (`floor.jsonc`), builds the composition
 * over the `store` service's Store, provides it as `ctx.orchestrator` for the Sources, the control server, the tools and
 * the web API, and stops it with the plugin. A start that fails logs `start_failed` and exits 1, since Cordis would only
 * log it. A row names it `@factory-floor/floor`; with `engine: false` the row stays inert (the bundle self-disables it).
 */
import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/cordis-plugin-timer'
import Schema from '@deepseek-ai/schemastery'
import type { AssessmentOutcome, Assignment, Ticket } from '@factory-floor/core'
import type { HcTerminal } from '@factory-floor/hc'
import { Later } from '@factory-floor/store'
import type {} from '@factory-floor/store/plugin'
import './store-types.ts'
import { FloorComposition, type ExecutorFactory } from './app/composition.ts'
import { ticketExecution } from './executor/brief.ts'
import { DEFAULT_CONFIG_PATH, readFloorConfig } from './floor-config.ts'
import type { FloorRuntime, WorkerLaunch, WorkerView } from './runtime-types.ts'

declare module '@deepseek-ai/cordis' {
  interface Context {
    orchestrator: FloorRuntime
  }
  interface Events {
    /**
     * Before the executor runs a worker's terminal: each listener decorates `launch` in place (a harness plugin adds
     * `--session-id` and sets `binding.sessionId`, an approvals plugin adds `--settings`) and calls `next()`; one that does
     * not call it stops the launch. A listener's own failure must not fail the launch: it catches, then calls `next()`.
     * @mode waterfall
     */
    'floor/worker-launch'(launch: WorkerLaunch, next: () => Promise<void>): Promise<void>
    /** A worker's terminal runs. @mode emit */
    'floor/worker-started'(worker: WorkerView): void
    /** A worker ended: its Assignment's terminal finished or was cut. @mode emit */
    'floor/worker-ended'(worker: WorkerView): void
  }
}

export const name = 'orchestrator'
export const inject = ['store', 'hc', 'timer']

export interface Config {
  /** The host config: owner, recipes, worker defaults. */
  configPath: string
  /** False keeps the row inert in this process: no composition, no `orchestrator` service. */
  engine: boolean
  /** How often the due-Eval pass runs, in seconds. */
  passSeconds: number
}
export const Config: Schema<Config> = Schema.object({
  configPath: Schema.string().default(DEFAULT_CONFIG_PATH).description('The floor.jsonc host config (owner, recipes, worker defaults); never in dotfiles.'),
  engine: Schema.boolean().default(true).description('False keeps the floor inert in this process.'),
  passSeconds: Schema.natural().min(1).default(2).description('How often the due-Eval pass runs, in seconds.'),
})

/** What the floor reads of the `hc` service: which core it follows and the terminals the shared stream shows. */
interface HcView {
  readonly state: { readonly core: { readonly id: string } | null }
  terminal(address: string): HcTerminal | undefined
}

/**
 * The executor this build runs: it prepares accepted Tickets as the hc executor does and keeps every launch and delivery
 * waiting in its durable effect (`Later`), so work accepted now starts once the hc executor takes the same rows.
 */
export const heldExecutor: ExecutorFactory = host => ({
  takesInput: true,
  prepare: (ticket: Ticket, outcome: Extract<AssessmentOutcome, { kind: 'accept' }>) =>
    ({ ...ticket, execution: ticketExecution(ticket, outcome, host.settings(), host.machine.stateDir) }),
  start: (ticket: Ticket, assignment: Assignment) => { host.effects.enqueue('launch', assignment.id, { ticketId: ticket.id, assignmentId: assignment.id }) },
  deliver: (ticket: Ticket) => { host.effects.enqueue('delivery', ticket.id, { ticketId: ticket.id }) },
  stop: () => {},
  install: () => {
    const waiting = () => { throw new Later('No worker executor runs in this floor build; the launch waits for it') }
    host.effects.handle('launch', async () => waiting(), { quiet: true, retry: [60_000, 60_000] })
    host.effects.handle('delivery', async () => waiting(), { quiet: true, retry: [60_000, 60_000] })
    host.health.set({ state: 'paused', detail: 'No worker executor runs in this floor build: launches wait' })
  },
  resume: () => {},
  shutdown: async () => {},
  dispose: () => {},
  activeCount: () => 0,
})

export async function apply(ctx: Context, config: Config): Promise<void> {
  if (!config.engine) { ctx.logger.info('the floor engine is off in this process; it opens nothing'); return }
  try { await start(ctx, config) } catch (error) {
    ctx.logger.error('start_failed: %s', error instanceof Error ? error.message : String(error))
    process.exit(1)
  }
}

async function start(ctx: Context, config: Config): Promise<void> {
  const { machine } = readFloorConfig(config.configPath, ctx.store.stateDir)
  const hc = ctx.get('hc') as HcView | undefined
  const floor = new FloorComposition({
    store: ctx.store, machine, executor: heldExecutor, log: ctx.logger,
    interval: (callback, ms) => ctx.interval(callback, ms), passMs: config.passSeconds * 1000,
    waterfall: (launch, next) => ctx.waterfall('floor/worker-launch', launch, next),
    events: { started: worker => { ctx.emit('floor/worker-started', worker) }, ended: worker => { ctx.emit('floor/worker-ended', worker) } },
    terminal: (address, core) => hc?.state.core?.id === core ? hc.terminal(address) : undefined,
  })
  ctx.effect(() => async () => { await floor.stop() }, 'orchestrator composition')
  await floor.ready
  ctx.provide('orchestrator', floor)
  ctx.logger.info('the floor %s is ready in %s', floor.masterId, machine.stateDir)
}

export { FloorComposition, FloorWorkers, EVENT_RETENTION, type ExecutorFactory, type ExecutorHost, type FloorLog, type FloorOptions } from './app/composition.ts'
export { QueueAssessor, AssessmentRefused, PersonOutcomeSchema, personTicketName, type DeliverCandidate, type CandidateCard, type PersonOutcome } from './app/assessor.ts'
export { AssessmentSchema, EvalReadSchema, type Assessment, type EvalRead } from './app/tools/main.ts'
export { needsMe, ticketNeedsMe, decisionNeedsMe, latestBinding, IDLE_NUDGE_MAX, WOULD_ACCEPT_MS, type NeedsMeItem, type NeedsMeWhy } from './app/needs-me.ts'
export { BootSummary, bootLine, NO_RESUME, type BootCounts, type ResumeCounts } from './app/boot-summary.ts'
export { floorConfig, readFloorConfig, FloorConfigError, FloorConfigSchema, RecipeSchema, DEFAULT_CONFIG_PATH, CREDENTIAL_NAME } from './floor-config.ts'
export type * from './runtime-types.ts'
export type { Machine, Owner, Recipe } from './machine.ts'
export type { ExecutorPort } from './executor/port.ts'
export { HcExecutor, LaunchRefused, InfraFailure, BINDING, INFRA, type HcExecutorHost, type HcExecutorOptions, type HeldLaunch } from './executor/hc-executor.ts'
export { executorTunables, ExecutorTunablesSchema, DEFAULT_TUNABLES, recipeProblems, CREDENTIAL_ENV, PLACEHOLDERS, type ExecutorTunables } from './executor/recipes.ts'
export { verdictOf, settlementOf, INFRA_VERDICTS, type Reading, type Settlement } from './executor/verdict.ts'
export { IDLE_NUDGE } from './executor/nudge.ts'
