// Derived from devswha/ovis@741a7f1d (MIT), server/herdr-core/core-model.ts
// Port (C4): a class over chat-model's hc-port types; seed(terminals, seq) replaces everything and apply(event) returns
// the changes, with hc's seq; the Herdr v1 pane, tab, space and layout-doc handling, OpenCode sessions and title status
// are dropped.
//
// The status model: what hc's snapshot and events say of a core's terminals, as WorkerStates, and what changed, as
// change records. Pure: the caller feeds it from any HcLike (hcLikeOf over hc-client, or the floor's hc service
// through C9's adapter).
import type { WorkerCard } from '@factory-floor/chat-model/api'
import type { HcEventLike, HcTerminalLike } from '@factory-floor/chat-model/hc-port'
import { isRecord, onOtherMachine } from '@factory-floor/hc-client'
import { foregroundOf, labelsOf, shownStatusOf, stateOf, statusOf, toWorkerCard, type WorkerState } from './worker.ts'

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
  readonly #filter: Record<string, string> | undefined
  #workers = new Map<string, WorkerState>()
  #seq = -1
  #early: HcEventLike[] | null = []

  constructor(options: StatusModelOptions = {}) {
    this.#filter = options.labels && Object.keys(options.labels).length > 0 ? { ...options.labels } : undefined
  }

  /** Whether a snapshot has been seeded. */
  get seeded(): boolean {
    return this.#early === null
  }

  /** The seq of the last snapshot or event applied; -1 before the first seed. */
  get seq(): number {
    return this.#seq
  }

  get(address: string): WorkerState | undefined {
    return this.#workers.get(address)
  }

  /** The worker a `/chat/<worker>` names: an address, else the live terminal of that name, else the newest finished one. */
  find(worker: string): WorkerState | undefined {
    const byAddress = this.#workers.get(worker)
    if (byAddress) return byAddress
    let finished: WorkerState | undefined
    for (const state of this.#workers.values()) {
      if (state.name !== worker) continue
      if (state.live) return state
      finished = state
    }
    return finished
  }

  workers(): WorkerState[] {
    return [...this.#workers.values()]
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
    const before = this.#workers
    const next = new Map<string, WorkerState>()
    for (const record of terminals) {
      const address = isRecord(record) && typeof record['address'] === 'string' ? record['address'] : undefined
      if (address === undefined || onOtherMachine(address)) continue
      const state = stateOf(record, before.get(address)?.firstTurn)
      if (state && this.#matches(state.labels)) next.set(address, state)
    }
    const changes: StatusChange[] = []
    for (const [address, old] of before) {
      if (!next.has(address)) changes.push({ type: 'removed', terminal: address, worker: workerOf(old) })
    }
    for (const [address, state] of next) {
      const old = before.get(address)
      if (old) changes.push(...diff(old, state))
      else changes.push({ type: 'created', terminal: address, worker: workerOf(state) })
    }
    this.#workers = next
    this.#seq = typeof seq === 'number' && Number.isFinite(seq) ? seq : -1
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
    // another machine's terminal is none of this core's workers
    if (event.machine !== undefined || (typeof event.terminal === 'string' && onOtherMachine(event.terminal))) return []
    if (typeof event.seq === 'number') {
      if (event.seq <= this.#seq) return []
      this.#seq = event.seq
    }
    const address = event.terminal
    if (typeof address !== 'string') return []
    const data: Record<string, unknown> = isRecord(event.data) ? event.data : {}
    const old = this.#workers.get(address)
    switch (event.type) {
      case 'created':
      case 'restarted': {
        const state = stateOf(event.data, old?.firstTurn)
        if (!state || state.address !== address) return []
        return this.#put(old, state)
      }
      case 'labels': {
        const labels = labelsOf(data['labels'])
        if (!old) {
          // `record`: the terminal newly matches the subscription's label filter
          const state = stateOf(data['record'])
          return state && state.address === address ? this.#put(undefined, { ...state, labels }) : []
        }
        if (!this.#matches(labels)) {
          this.#workers.delete(address)
          return [{ type: 'removed', terminal: address, worker: workerOf(old) }]
        }
        return this.#update(old, { labels })
      }
      case 'removed':
        // a spawn that failed consumes an address and is removed with no `created` before it: unknown, ignored
        if (!old) return []
        this.#workers.delete(address)
        return [{ type: 'removed', terminal: address, worker: workerOf(old) }]
      case 'status': {
        if (!old) return []
        const status = statusOf(data['status'])
        const reported = typeof data['reported'] === 'boolean' ? data['reported'] : old.reported
        const app = status === null ? null : (status.app ?? old.app)
        const probe: WorkerState = { ...old, status, app, reported, held: false }
        const shown = shownStatusOf(probe)
        // a turn ends with this status, then the `turn` event that counts it: whether it is done is decided there
        // (a second rest report before that turn event stays held too)
        const held = (old.held || old.status?.state === 'working') && (shown === 'idle' || shown === 'done')
        return this.#update(old, { status, app, reported, held })
      }
      case 'turn': {
        if (!old || typeof data['turn'] !== 'number') return []
        return this.#update(old, { turn: data['turn'], held: false })
      }
      case 'finished': {
        if (!old) return []
        const reason = typeof data['reason'] === 'string' ? data['reason'] : null
        const exitCode = typeof data['exit_code'] === 'number' ? data['exit_code'] : null
        const changes = this.#update(old, { live: false, reason, exitCode, foreground: null, pid: null, held: false })
        // hc's `killed` is a terminal.kill (a person or the floor closed it); any other reason is the program ending
        changes.push({ type: 'finished', terminal: address, worker: workerOf(old), reason, exitCode, exited: reason !== 'killed' })
        return changes
      }
      case 'lost': {
        // a kept terminal whose program was lost stays live: it has no pid and no process in front
        if (!old) return []
        const reason = typeof data['reason'] === 'string' ? data['reason'] : null
        const exitCode = typeof data['exit_code'] === 'number' ? data['exit_code'] : null
        return this.#update(old, { pid: null, foreground: null, reason, exitCode })
      }
      case 'title': {
        if (!old) return []
        const title = typeof data['title'] === 'string' && data['title'] !== '' ? data['title'] : null
        return this.#update(old, { title })
      }
      case 'foreground': {
        if (!old) return []
        return this.#update(old, { foreground: foregroundOf(event.data) })
      }
      default:
        // size, keep and doc events change nothing a card shows
        return []
    }
  }

  #matches(labels: Record<string, string>): boolean {
    if (!this.#filter) return true
    return Object.entries(this.#filter).every(([key, value]) => labels[key] === value)
  }

  #put(old: WorkerState | undefined, state: WorkerState): StatusChange[] {
    this.#workers.set(state.address, state)
    return old ? diff(old, state) : [{ type: 'created', terminal: state.address, worker: workerOf(state) }]
  }

  #update(old: WorkerState, patch: Partial<WorkerState>): StatusChange[] {
    const state: WorkerState = { ...old, ...patch }
    this.#workers.set(state.address, state)
    return diff(old, state)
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
