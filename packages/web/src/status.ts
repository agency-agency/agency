// The status line the panel opens with and `/healthz` answers from: paused, hc, the brain, the workers and what needs the person,
// each read from the runtime as `agency status` reads it (control `status`), so the two never disagree on a fact.
import type { WorkerState } from '@factory-floor/floor/runtime-types'
import type { WebDeps } from './floor.ts'

/** One launch waiting for hc, with why. */
export interface HeldLaunch { assignment: string; ticket: string; reason: string }

export interface StatusLine {
  floor: { id: string; version: string }
  paused: boolean
  /** The floor is stopping: its routes still answer, its streams end. */
  stopping: boolean
  /** Null when no hc service runs in this process. */
  hc: { connected: boolean; core: string | null; version: string | null; why: string | null } | null
  /** The standing brain worker, when one is bound: its state on the floor, and the status word hc shows for its terminal. */
  brain: { worker: string; state: WorkerState; status: string | null } | null
  /** The workers running (the executor's active count when it reports no more), and the launches waiting with why. */
  workers: { running: number; held: HeldLaunch[] }
  /** How many things need the person now (the `needs-me` predicate). */
  needsMe: number
  /** The floor's health entries in `error`, by name. */
  errors: { name: string; detail: string }[]
}

export function statusLine(deps: WebDeps, needsMe = deps.floor.needsMe().length): StatusLine {
  const { floor } = deps
  const hc = deps.hc()
  const reported = floor.executor.workers?.()
  const brain = floor.workers.list().find(view => view.role === 'brain')
  return {
    floor: { id: floor.masterId, version: deps.version },
    paused: floor.paused(),
    stopping: floor.closing() || floor.lifetime.aborted,
    hc: hc ? { connected: hc.state.connected, core: hc.state.core?.id ?? null, version: hc.state.core?.version ?? null, why: hc.state.why } : null,
    brain: brain ? { worker: brain.worker, state: brain.state,
      status: (hc && brain.address && hc.state.core?.id === brain.core ? hc.terminal(brain.address)?.status?.state : undefined) ?? null } : null,
    workers: { running: reported?.running ?? floor.executor.activeCount(), held: reported?.held.map(hold => ({ ...hold })) ?? [] },
    needsMe,
    errors: Object.entries(floor.health).filter(([, health]) => health.state === 'error').map(([name, health]) => ({ name, detail: health.detail })),
  }
}

/**
 * `GET /healthz` and `GET /api/health`: 200 while the floor serves, 503 once it is stopping. The body says more: `ok`, or
 * `degraded` when hc is not connected or a health entry is in error. A liveness probe (the unit's health check, D22) reads the
 * status code; a person reads the body.
 */
export function health(deps: WebDeps): { status: number; value: unknown } {
  const line = statusLine(deps)
  const state = line.stopping ? 'stopping' : line.errors.length > 0 || line.hc?.connected === false ? 'degraded' : 'ok'
  return {
    status: line.stopping ? 503 : 200,
    value: { status: state, floor: line.floor, paused: line.paused, hc: line.hc, brain: line.brain,
      workers: { running: line.workers.running, held: line.workers.held.length }, needsMe: line.needsMe, errors: line.errors },
  }
}
