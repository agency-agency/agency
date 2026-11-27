// What the web routes read: a Pick of the `orchestrator` service (`FloorRuntime`) and the few facts of the `hc` service the
// status line shows. Narrow on purpose, so a spec can hand in a stand-in for one part (the executor's held launches) and keep
// the real composition for the rest.
import type { FloorRuntime, WorkerState } from '@factory-floor/floor/runtime-types'

/** The parts of the `orchestrator` service the routes and the panel read. Nothing here writes. */
export type WebFloor = Pick<FloorRuntime, 'masterId' | 'machine' | 'store' | 'sources' | 'health' | 'executor' | 'workers' | 'lifetime'
  | 'paused' | 'closing' | 'needsMe' | 'links'>

/** One hc terminal as the `hc` service's stream shows it: whether it runs, and the status word its harness reported last. */
export interface WebTerminal {
  readonly state: 'live' | 'finished'
  readonly status: { readonly state: string } | null
}

/** What the routes read of the `hc` service (`ctx.hc`): the core it follows, and the terminals its stream shows. */
export interface WebHc {
  readonly state: {
    readonly connected: boolean
    readonly core: { readonly id: string; readonly version: string } | null
    readonly why: string | null
  }
  terminal(address: string): WebTerminal | undefined
}

/** Everything a route is built with. */
export interface WebDeps {
  readonly floor: WebFloor
  /** The `hc` service when one runs in this process; the floor injects it, so it is there whenever the floor is. */
  hc(): WebHc | undefined
  /** This build's version, which `/healthz` reports. */
  readonly version: string
  /** Idle nudges a worker may get before it needs its person (the executor's `idleNudgeMax`), for the `needs-me` view. */
  readonly idleNudgeMax: number
  /** How many event rows the panel lists. */
  readonly recentEvents: number
  /** How many open Intents the panel's estate lists; the rest are counted. */
  readonly estateIntents: number
}

/** A worker as the panel and `/api/floor/workers` show it: its binding joined with what hc's stream says of its terminal now. */
export interface WorkerRow {
  worker: string
  role: 'worker' | 'brain'
  state: WorkerState
  recipe: string
  harness: string
  address: string
  cwd: string
  ticket?: string
  assignment?: string
  /** The Ticket's title, when the worker runs one. */
  title?: string
  /** The terminal as hc shows it now; null when hc's stream does not show it (another core, or no hc). */
  hc: { state: 'live' | 'finished'; status: string | null } | null
}

/** The floor's workers joined with hc's view of their terminals, standing workers (the brain) first. */
export function workerRows(deps: WebDeps, all = false): WorkerRow[] {
  const { floor } = deps
  const hc = deps.hc()
  return floor.workers.list(all ? { all } : {}).map(view => {
    const terminal = hc && view.address && hc.state.core?.id === view.core ? hc.terminal(view.address) : undefined
    const title = view.ticket ? floor.store.tickets.get(view.ticket)?.title : undefined
    return { worker: view.worker, role: view.role, state: view.state, recipe: view.recipe, harness: view.harness, address: view.address,
      cwd: view.cwd, ...view.ticket ? { ticket: view.ticket } : {}, ...view.assignment ? { assignment: view.assignment } : {},
      ...title === undefined ? {} : { title },
      hc: terminal ? { state: terminal.state, status: terminal.status?.state ?? null } : null }
  })
}
