// Derived from mecattaf/dsh-superagent-prototype@27e244b (MIT), src/app/runtime.ts
// Changed: only the public surface, as interfaces (F8 `composition.ts` implements it): no Sessions, setup, deployment or DSH context; adds workers, tools, the assessor, needs-me and the worker-launch shape.
import type { Engine, Policy, ReceiveResult, Ticket, Trigger } from '@factory-floor/core'
import type { Effects, Store } from '@factory-floor/store'
import type { QueueAssessor } from './app/assessor.ts'
import type { BrainInbox } from './app/brain-inbox.ts'
import type { Variable } from './app/execution-environment.ts'
import type { NeedsMeItem } from './app/needs-me.ts'
import type { Outbox } from './app/outbox.ts'
import type { Passes } from './app/passes.ts'
import type { Prompts } from './app/prompts.ts'
import type { Settings } from './app/settings.ts'
import type { ToolListing, ToolResult } from './app/tools/host.ts'
import type { Tool } from './app/tools/tool.ts'
import type { LinkTarget } from './app/views/records.ts'
import type { ExecutorPort } from './executor/port.ts'
import type { Commands } from './infra/commands.ts'
import type { Machine, RecipeReload } from './machine.ts'
import type { Health, SourceHost } from './sources/host.ts'
import type { SourceRegistry } from './sources/registry.ts'

/** What a worker is to the floor: an agent terminal running one Assignment, or a standing one such as the brain. */
export type WorkerRole = 'worker' | 'brain'
/** Where a worker stands: starting, running its turn or idle in it, or ended and kept. */
export type WorkerState = 'launching' | 'running' | 'idle' | 'blocked' | 'ended'

/** One worker as `ctx.orchestrator.workers` shows it: its binding joined with its hc terminal. */
export interface WorkerView {
  /** The hc terminal name (`fl-<execution name>-a<k>`), which the CLI and the chat route use. */
  worker: string
  role: WorkerRole
  /** The hc terminal id the floor sends to. */
  address: string
  /** The hc core id the terminal lives on; a different core id means the terminal is gone. */
  core: string
  recipe: string
  harness: string
  cwd: string
  ticket?: string
  assignment?: string
  /** The harness session id the launch waterfall assigned, when a harness plugin set one. */
  sessionId?: string
  /** The harness transcript the session writes, when a harness plugin knows it. */
  transcriptPath?: string
  /** The harness configuration directory the worker runs with, when a plugin chose one. */
  configDir?: string
  state: WorkerState
}

/** The floor's workers, by binding: the hc bindings of Assignments and the standing worker bindings. */
export interface Workers {
  /** The workers with a terminal (launching or running), and with `all` the ended ones too. */
  list(options?: { all?: boolean }): WorkerView[]
  /** A worker by its name or its hc terminal id. */
  get(nameOrAddress: string): WorkerView | undefined
}

/** What a harness plugin learned while preparing a launch, kept on the worker's binding. */
export interface WorkerLaunchBinding { sessionId?: string; transcriptPath?: string; configDir?: string }
/**
 * The value the `floor/worker-launch` waterfall passes from listener to listener before the executor runs the terminal:
 * a harness plugin adds `--session-id`, an approvals plugin adds `--settings`; each listener calls `next()`.
 */
export interface WorkerLaunch {
  argv: string[]
  env: Record<string, string>
  cwd: string
  recipe: string
  harness: string
  /** The hc terminal name. */
  worker: string
  assignment?: string
  binding: WorkerLaunchBinding
}

/** Who is calling the floor, as the control socket's `hello` resolves it. */
export type CallerIdentity =
  | { role: 'person' }
  | { role: 'brain'; worker: string }
  | { role: 'worker'; worker: string; ticket: string; assignment: string }

/** The tool sets the floor offers over MCP and the control socket's `tools.*` methods (`app/tools/host.ts` builds them). */
export interface FloorTools {
  /** The tools of `caller`'s role: the brain set, the worker set bound to that worker's Ticket, or none. */
  toolsFor(caller: CallerIdentity): Tool[]
  /** `tools.list`: the caller's tools with the JSON Schema of each input, and why there are none when there are none. */
  list(caller: CallerIdentity): ToolListing
  /** `tools.call`: one of the caller's tools, its arguments checked by its schema; a refusal is a result with `isError`. */
  call(caller: CallerIdentity, name: string, args: unknown, signal: AbortSignal): Promise<ToolResult>
}

/**
 * The `orchestrator` service's public surface, `ctx.orchestrator`: the domain parts it wires, in the donor's order (Store,
 * master id, health, Settings, Policy, Effects, Outbox, Engine, Executor, Sources), and the calls its users make. F8's
 * composition implements it; the control server, the tools, the web API and the Sources code against it.
 */
export interface FloorRuntime extends SourceHost {
  readonly machine: Machine
  /** `machine.stateDir`. */
  readonly stateDir: string
  /** The store's master id, the `floor.id` label of every terminal this floor runs. */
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
  /** The Assessor: candidates wait for the brain; a person decides with `decideFromPerson`. */
  readonly assessor: QueueAssessor
  readonly passes: Passes
  /** The brain's durable inbox: relays and notices. */
  readonly brain: BrainInbox
  readonly workers: Workers
  readonly tools: FloorTools
  /** Every health entry, by name. */
  readonly health: Readonly<Record<string, Health>>
  /** Resolves once the floor has started: store open, executor resumed, Sources started. */
  readonly ready: Promise<void>
  /** Aborted when the floor stops or loses its state directory lock. */
  readonly lifetime: AbortSignal
  /** The Policy the Engine gates by, built from the current settings. */
  policy(): Policy
  /** Whether processing is paused (settings `paused`): Sources still record Triggers; evaluation, launches and replies wait. */
  paused(): boolean
  /** Whether the floor is stopping. */
  closing(): boolean
  /** Everything that needs the person now: the one `needs-me` predicate over open Tickets and recent `would_accept` Decisions. */
  needsMe(): NeedsMeItem[]
  /** Runs `work` (a brain tool's Engine command) without telling the brain of the events it causes. */
  quietly<T>(work: () => T): T
  /** Hands a Trigger to the Engine and schedules the pass that assesses it. */
  receive(trigger: Trigger): ReceiveResult
  /** Runs a pass now. */
  pump(): Promise<void>
  /** Resolves once no pass and no runnable effect is left. */
  idle(): Promise<void>
  /** Resolves once the queued replies are sent. */
  sendReplies(): Promise<void>
  /** Resolves a Channel to its web link. */
  links(): LinkTarget
  /** The execution environment variables of a Ticket. */
  ticketEnvironment(ticket: Ticket): Variable[]
  /**
   * `recipe.reload`: reads the host config again and swaps `machine.recipes` and `machine.defaultRecipe` in one step.
   * @throws `RecipeReloadRefused` (the floor keeps its recipes) when the file is broken, or the floor was built without one.
   */
  reloadRecipes(): RecipeReload
  /** Idempotent stop. */
  stop(): Promise<void>
}
