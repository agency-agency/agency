// Derived from devswha/ovis@741a7f1d (MIT), server/herdr-core/core-model.ts
// Port (C4): seed(terminals, seq) replaces everything and apply(event) returns the changes, with hc's seq; the Herdr v1
// pane, tab, space and layout-doc handling, OpenCode sessions and title status are dropped. K2: the reducer is
// hc-client's coreModel, the one rip of this file (orchestrator resolution 14); this file is chat's view of it: a
// change record per card, events before the first seed told one by one, and a worker found by its name.
//
// The status model: what hc's snapshot and events say of a core's terminals, as WorkerStates, and what changed, as
// change records. Pure: the caller feeds it from any HcLike (hcLikeOf over hc-client, or the floor's hc service
// through C9's adapter).
import type { WorkerCard } from '@factory-floor/chat-model/api'
import type { HcEventLike, HcTerminalLike } from '@factory-floor/chat-model/hc-port'
import { type CoreModel, coreModel, isRecord } from '@factory-floor/hc-client'
import { toWorkerCard, type WorkerState } from './worker.ts'

type ShownStatus = WorkerCard['status']

/**
 * What one seed or event changed, each change in the order it happened:
 * - `created`: a terminal chat had not seen (`created`, a snapshot, or a `labels` event that brings it into the filter);
 * - `removed`: gone (`removed`, absent from a fresh snapshot, or no longer matching the label filter);
 * - `status`: what the worker shows changed, from `previous`;
 * - `updated`: another field of its card changed (turn, seen turn, title, folder, harness, message, progress);
 * - `finished`: its program ended (`exited` false when it was killed by `terminal.kill`), always after the `status`
 *   change to closed.
 * `worker` is the card's worker (the terminal's name, or its address).
 */
export type StatusChange =
  | { type: 'created'; terminal: string; worker: string }
  | { type: 'removed'; terminal: string; worker: string }
  | { type: 'status'; terminal: string; worker: string; shown: ShownStatus; previous: ShownStatus }
  | { type: 'updated'; terminal: string; worker: string }
  | { type: 'finished'; terminal: string; worker: string; reason: string | null; exitCode: number | null; exited: boolean }

export interface StatusModelOptions {
  /**
   * The label filter the subscription was made with (`events.subscribe {labels}`): a terminal whose labels stop
   * matching leaves the view (hc still sends that `labels` event).
   */
  labels?: Record<string, string>
}

/** Events kept while no snapshot is in; past this many the seed answers for them anyway. */
const EARLY_MAX = 10_000

export class StatusModel {
  readonly #core: CoreModel
  /** events before the first seed wait here, not in the core model, so each is told as its own change after the seed */
  #early: HcEventLike[] | null = []

  constructor(options: StatusModelOptions = {}) {
    this.#core = coreModel(options.labels ? { labels: options.labels } : {})
  }

  /** Whether a snapshot has been seeded. */
  get seeded(): boolean {
    return this.#early === null
  }

  /** The seq of the last snapshot or event applied; -1 before the first seed. */
  get seq(): number {
    return this.#core.seq
  }

  get(address: string): WorkerState | undefined {
    return this.#core.terminal(address)
  }

  /** The worker a `/chat/<worker>` names: an address, else the live terminal of that name, else the newest finished one. */
  find(worker: string): WorkerState | undefined {
    const byAddress = this.#core.terminal(worker)
    if (byAddress) return byAddress
    let finished: WorkerState | undefined
    for (const state of this.#core.terminals()) {
      if (state.name !== worker) continue
      if (state.live) return state
      finished = state
    }
    return finished
  }

  workers(): WorkerState[] {
    return this.#core.terminals()
  }

  cards(): WorkerCard[] {
    return this.workers().map((state) => toWorkerCard(state))
  }

  /**
   * Replace everything with a snapshot (`events.subscribe`'s answer, or a `missed`). hc's seq restarts with each core
   * process, so a seed takes its seq as it is, lower or not. Events that came before the first seed are answered after
   * it, those the snapshot already covers (seq at or below its seq) dropped. A terminal's first turn survives a reseed.
   */
  seed(terminals: readonly HcTerminalLike[] | readonly unknown[], seq: number): StatusChange[] {
    const before = new Map(this.#core.terminals().map((state) => [state.address, state]))
    this.#core.seed(terminals, seq)
    const changes: StatusChange[] = []
    for (const [address, old] of before) {
      if (!this.#core.terminal(address)) changes.push({ type: 'removed', terminal: address, worker: workerOf(old) })
    }
    for (const state of this.#core.terminals()) {
      const old = before.get(state.address)
      if (old) changes.push(...diff(old, state))
      else changes.push({ type: 'created', terminal: state.address, worker: workerOf(state) })
    }
    const waiting = this.#early ?? []
    this.#early = null
    for (const event of waiting) changes.push(...this.apply(event))
    return changes
  }

  /** Apply one hc event (`event` notification params). Returns what changed; [] for an event chat does not show. */
  apply(event: HcEventLike): StatusChange[] {
    if (this.#early) {
      if (this.#early.length < EARLY_MAX) this.#early.push(event)
      return []
    }
    const address = typeof event.terminal === 'string' ? event.terminal : undefined
    const old = address === undefined ? undefined : this.#core.terminal(address)
    const told = this.#core.event(
      {
        type: event.type,
        ...(address !== undefined ? { terminal: address } : {}),
        ...(typeof event.machine === 'string' ? { machine: event.machine } : {}),
        ...(isRecord(event.data) ? { data: event.data } : {}),
      },
      event.seq,
    )
    if (address === undefined) return []
    const state = this.#core.terminal(address)
    if (!old) return state ? [{ type: 'created', terminal: address, worker: workerOf(state) }] : []
    if (!state) return [{ type: 'removed', terminal: address, worker: workerOf(old) }]
    const changes = diff(old, state)
    // the core model told `closed` and still knows the terminal: its program ended (an `exited` before it unless killed)
    if (event.type === 'finished' && told.some((change) => change.type === 'closed')) {
      const exited = told.some((change) => change.type === 'exited')
      changes.push({ type: 'finished', terminal: address, worker: workerOf(old), reason: state.reason, exitCode: state.exitCode, exited })
    }
    return changes
  }
}

function workerOf(state: WorkerState): string {
  return state.name ?? state.address
}

/** What changed between two states of one worker, as its card shows them. */
function diff(old: WorkerState, next: WorkerState): StatusChange[] {
  const before = toWorkerCard(old)
  const after = toWorkerCard(next)
  if (before.status !== after.status) {
    return [{ type: 'status', terminal: next.address, worker: after.worker, shown: after.status, previous: before.status }]
  }
  return JSON.stringify(before) === JSON.stringify(after) ? [] : [{ type: 'updated', terminal: next.address, worker: after.worker }]
}
