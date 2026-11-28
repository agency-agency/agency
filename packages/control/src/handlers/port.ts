// What the control handlers read of the floor and of hc. The floor side is a Pick of `FloorRuntime`; the hc side is what the
// `hc` service shows.
import type { HcPort, HcTerminal } from '@factory-floor/hc'
import type { ExecutorPort } from '@factory-floor/floor/executor/port'
import type { FloorRuntime, WorkerView } from '@factory-floor/floor/runtime-types'

/** The parts of the `orchestrator` service the handlers use. */
export interface ControlFloor extends Pick<FloorRuntime, 'masterId' | 'machine' | 'store' | 'engine' | 'health'
  | 'tools' | 'paused' | 'receive' | 'sources' | 'reloadRecipes' | 'needsMe'> {
  /** Pause and resume. */
  readonly settings: Pick<FloorRuntime['settings'], 'pause'>
  /** The workers running, the launches held, and the recipe change of a retry or a handoff. */
  readonly executor: Pick<ExecutorPort, 'activeCount' | 'workers' | 'reroute' | 'ring'>
  /** The workers by binding; `all` adds the ended ones. */
  readonly workers: { list(options?: { all?: boolean }): WorkerView[]; get(nameOrAddress: string): WorkerView | undefined }
}

/** What the handlers read of the `hc` service: the port (as the floor's caller), the core it follows, and the stream's terminals. */
export interface ControlHc {
  readonly port: HcPort
  readonly state: { readonly connected: boolean; readonly core: { readonly id: string; readonly version: string } | null; readonly why: string | null }
  terminal(address: string): HcTerminal | undefined
  /** Named keys pressed in a terminal (`terminal.keys`): how a person's answer to a dialog reaches it. */
  readonly input: { keys(terminal: string, keys: readonly string[]): Promise<{ turn: number }> }
}

/** Everything a handler is built with. */
export interface HandlerDeps {
  floor: ControlFloor
  hc: ControlHc
  /** The floor's version, which `hello` reports. */
  version: string
  /** The web server's port, or null when no web server runs. */
  webPort(): number | null
  /** Idle nudges a worker may get before it needs its person (the executor's `idleNudgeMax`), for `needs-me`. */
  idleNudgeMax: number
  /** How often `events.watch` reads new event rows (and, for relay frames, the workers), in milliseconds. */
  watchPollMs: number
  /** How long an ended Assignment worker keeps its relay row, in milliseconds; default `RELAY_KEEP_ENDED_MS` (an hour). */
  relayKeepEndedMs?: number
  /** Unexpected failures outside a call's answer (a relay read); `connection` is 0 when no one connection's. */
  onError?(error: unknown, context: { method?: string; connection: number }): void
}
