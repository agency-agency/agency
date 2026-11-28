// Derived from mecattaf/dsh-superagent-prototype@27e244b (MIT), src/index.ts
// Changed: a function plugin named `orchestrator` over the `store` and `hc` services: reads floor.jsonc into the Machine, builds the composition, provides it; the engine switch stays; no DSH services, setup restart or settings page.
/**
 * The `orchestrator` Cordis service: the floor itself. It reads the host config (`floor.jsonc`), builds the composition
 * over the `store` service's Store with the hc executor on the `hc` service, provides it as `ctx.orchestrator` for the
 * Sources, the control server, the tools and the web API, and stops it with the plugin. A start that fails logs
 * `start_failed` and exits (78 for its configuration, else 1), since Cordis would only log it. A row names it
 * `@factory-floor/floor`; with `engine: false` the row stays inert.
 */
import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/cordis-plugin-timer'
import Schema from '@deepseek-ai/schemastery'
import { controlSocketPath, workerEnv, workerSocketPath } from '@factory-floor/control'
import { caller } from '@factory-floor/hc'
import type {} from '@factory-floor/hc/service'
import { removeMcpConfig, writeMcpConfig } from '@factory-floor/mcp/config'
import type {} from '@factory-floor/store/plugin'
import './store-types.ts'
import { FloorComposition } from './app/composition.ts'
import { HcExecutor } from './executor/hc-executor.ts'
import { executorTunables } from './executor/recipes.ts'
import { DEFAULT_CONFIG_PATH, FloorConfigError, readFloorConfig } from './floor-config.ts'
import type { TokenUsage } from './executor/usage.ts'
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
    /**
     * The tokens a worker's model responses used so far, as its harness recorded them: a harness plugin answers for the
     * workers whose transcript it reads (the chat plugin, from the transcript the launch waterfall set on the binding) and
     * resolves undefined for the rest, so the next listener may answer. A listener never throws. The workflow Source asks
     * when a node's Ticket ends and charges the run's budget the output tokens (N4). @mode serial
     */
    'floor/worker-usage'(worker: WorkerView): Promise<TokenUsage | undefined>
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

/** The profile this process serves (`agency serve --profile <name>`), else `floor`: it names the default control socket. */
export function profileName(ctx: Context): string {
  return (ctx.get('profileContext' as never) as { name?: string } | undefined)?.name ?? 'floor'
}

/**
 * The exit code of a start that failed on its configuration (sysexits EX_CONFIG): `factory-floor.service` sets
 * `RestartPreventExitStatus=78`, so a floor.jsonc that cannot be read, or a row naming a retired key, is not restarted in a
 * loop. Any other start failure exits 1, and the unit restarts it.
 */
export const EXIT_CONFIG = 78

/**
 * The keys this row once took and now refuses, each with what replaced it: a profile that still names one fails the start
 * instead of running on a default its author did not choose.
 */
const RETIRED_KEYS: Readonly<Record<string, string>> = {
  admission: 'no agent and no person gates admission: rules admit a typed request from the owner, a scoped Intent and a scheduled occurrence, and ignore the rest with the reason; remove the key from the profile',
}

/** @throws FloorConfigError when the row names a key in `RETIRED_KEYS`. */
function refuseRetiredKeys(config: Config): void {
  const named = Object.keys(RETIRED_KEYS).filter(key => Object.hasOwn(config, key))
  if (!named.length) return
  throw new FloorConfigError(`the orchestrator row names ${named.join(', ')}, which it no longer takes: ${named.map(key => RETIRED_KEYS[key]).join('; ')}`)
}

export async function apply(ctx: Context, config: Config): Promise<void> {
  try {
    refuseRetiredKeys(config)
    if (!config.engine) { ctx.logger.info('the floor engine is off in this process; it opens nothing'); return }
    await start(ctx, config)
  } catch (error) {
    ctx.logger.error('start_failed: %s', error instanceof Error ? error.message : String(error))
    process.exit(error instanceof FloorConfigError ? EXIT_CONFIG : 1)
  }
}

async function start(ctx: Context, config: Config): Promise<void> {
  const { stateDir } = ctx.store
  const { machine, raw } = readFloorConfig(config.configPath, stateDir)
  let tunables: ReturnType<typeof executorTunables>
  try { tunables = executorTunables(raw) } catch (error) { throw new FloorConfigError(`${config.configPath}: ${(error as Error).message}`) }
  // The control plugin listens on the same paths: both read $AGENCY_FLOOR_SOCKET, else the profile's default socket, and a
  // worker gets the worker-only socket beside it (R22), where a hello without its terminal and launch token is refused.
  const controlSocket = workerSocketPath(controlSocketPath({ profile: profileName(ctx) }))
  const hc = ctx.hc
  const floor = new FloorComposition({
    store: ctx.store, machine, log: ctx.logger, idleNudgeMax: tunables.idleNudgeMax, config: { path: config.configPath, raw },
    executor: host => new HcExecutor(host, {
      hc: hc.portAs(caller(host.masterId)), tunables, controlSocket, follow: handlers => hc.subscribe(handlers),
      // The `{mcpConfig}` placeholder: one stdio server, `agency mcp`, with the worker's own AGENCY_* in its environment,
      // since a harness need not hand its environment to an MCP server. It goes with the launch token.
      mcpConfig: ({ worker, ticket, assignment, tokenFile }) =>
        writeMcpConfig(stateDir, assignment, { env: workerEnv({ socket: controlSocket, tokenFile, ticket, assignment, worker }) }),
      forgetMcpConfig: assignment => removeMcpConfig(stateDir, assignment),
    }),
    interval: (callback, ms) => ctx.interval(callback, ms), passMs: config.passSeconds * 1000,
    waterfall: (launch, next) => ctx.waterfall('floor/worker-launch', launch, next),
    events: { started: worker => { ctx.emit('floor/worker-started', worker) }, ended: worker => { ctx.emit('floor/worker-ended', worker) } },
    terminal: (address, core) => hc.state.core?.id === core ? hc.terminal(address) : undefined,
  })
  ctx.effect(() => async () => { await floor.stop() }, 'orchestrator composition')
  await floor.ready
  ctx.provide('orchestrator', floor)
  ctx.logger.info('the floor %s is ready in %s; workers reach it at %s', floor.masterId, machine.stateDir, controlSocket)
}

export { FloorComposition, FloorWorkers, EVENT_RETENTION, type ExecutorFactory, type ExecutorHost, type FloorLog, type FloorOptions } from './app/composition.ts'
export { needsMe, ticketNeedsMe, decisionNeedsMe, latestBinding, IDLE_NUDGE_MAX, WOULD_ACCEPT_MS, type NeedsMeItem, type NeedsMeWhy } from './app/needs-me.ts'
export { BootSummary, bootLine, NO_RESUME, type BootCounts, type ResumeCounts } from './app/boot-summary.ts'
export { floorConfig, readFloorConfig, reloadRecipes, FloorConfigError, RecipeReloadRefused, FloorConfigSchema, RecipeSchema, DEFAULT_CONFIG_PATH,
  CREDENTIAL_NAME } from './floor-config.ts'
export type * from './runtime-types.ts'
export type { LoadedConfig, Machine, Owner, Recipe, RecipeReload } from './machine.ts'
export type { ExecutorPort, HeldLaunch, WipCount, WorkersStatus } from './executor/port.ts'
export { HcExecutor, LaunchRefused, InfraFailure, BINDING, INFRA, type HcExecutorHost, type HcExecutorOptions } from './executor/hc-executor.ts'
export { executorTunables, ExecutorTunablesSchema, DEFAULT_TUNABLES, recipeProblems, CREDENTIAL_ENV, PLACEHOLDERS, type ExecutorTunables } from './executor/recipes.ts'
export { verdictOf, settlementOf, INFRA_VERDICTS, type Reading, type Settlement } from './executor/verdict.ts'
export { IDLE_NUDGE } from './executor/nudge.ts'
