// The incremental projector (plan P3 §5 C1 step 2): journal changes in, card changes (TurnChange) out.
//
// Invariant (test/projector.spec.ts checks it over seeded random change streams and re-chunkings): after any sequence
// of changes, turns() deep-equals entriesToTurns(window.entries), and replaying the TurnChanges it returned, in order,
// onto an empty list gives turns() too.
//
// How it stays incremental: the fold state (project.ts) only ever grows at the tail, and every fold step records the
// lowest turn it changed (`touched`). An append folds its durable events and queues its live rows; a settle-assistant
// drops the attempt's live rows and folds the settled event. Both then emit `patch-last` and `append` when only the
// last turn and new turns changed, and `replace` otherwise. A journal `replace` or a /clear also starts a new history
// id, so cursors issued before it stop resolving (HTTP 409). A `prepend`, or a settled event that is not the newest,
// refolds the window from scratch; a prepend whose old turns come back unchanged is emitted as `prepend`.
import type { TurnChange } from './api.ts'
import { JournalWindow, type JournalChange, type LiveChunkEvent } from './journal-contract.ts'
import { pageTurns, type TurnHistory, type TurnPage } from './paging.ts'
import { emptyFold, foldEvent, overlayLive, type FoldState } from './project.ts'
import type { ConversationMetadata, ConversationResponse, ConversationTurn } from './protocol.ts'

export interface ProjectorOptions {
  /**
   * The prefix of this projector's history ids. A caller that serves one transcript should name it, e.g. by the
   * file's device and inode, so that ids from a projector of another file (or an earlier process) never collide.
   * Default: a random id.
   */
  historyBase?: string
}

function randomBase(): string {
  return globalThis.crypto.randomUUID().slice(0, 8)
}

export class Projector {
  /** The journal window the projection is computed from. Apply changes through the projector, not to it. */
  readonly window = new JournalWindow()
  private s: FoldState = emptyFold()
  private live: LiveChunkEvent[] = []
  private out: ConversationTurn[] = []
  private outAnchors: string[] = []
  /** Index of the first turn of `out` drawn from live rows; out.length when none is. */
  private outFrom = 0
  private maxSeq = -1
  private generation = 0
  private readonly base: string

  constructor(opts: ProjectorOptions = {}) {
    this.base = opts.historyBase ?? randomBase()
  }

  /** Changes on a journal replace and on a context clear; stable across appends, settles and prepends. */
  historyId(): string { return `${this.base}.${this.generation}` }

  /** One journal change. `hasMore` sets window.hasMore (older entries exist), as JournalWindow.apply does. */
  apply(change: JournalChange, hasMore?: boolean): TurnChange[] {
    return this.applyAll([change], hasMore)
  }

  /**
   * Several journal changes (one decoder feed). Runs of appends and settles are diffed once, so a first load of many
   * records costs one pass; a replace or prepend is diffed on its own.
   */
  applyAll(changes: readonly JournalChange[], hasMore?: boolean): TurnChange[] {
    const out: TurnChange[] = []
    let run: JournalChange[] = []
    const flush = (): void => {
      if (run.length > 0) out.push(...this.step(run))
      run = []
    }
    for (const change of changes) {
      if (change.kind === 'replace' || change.kind === 'prepend') {
        flush()
        out.push(...this.step([change]))
      } else {
        run.push(change)
      }
    }
    flush()
    if (hasMore !== undefined) this.window.hasMore = hasMore
    return out
  }

  /** The cards now: copies. */
  turns(): ConversationTurn[] { return structuredClone(this.out) }
  /** One anchor per card (project.ts Projection.anchors). */
  anchors(): string[] { return this.outAnchors.slice() }
  metadata(): ConversationMetadata { return structuredClone(this.s.metadata) }
  title(): string | null { return this.s.title }

  /** What paging cuts pages from. The turns are the projector's own: read them, do not keep or change them. */
  history(): TurnHistory {
    return { id: this.historyId(), turns: this.out, anchors: this.outAnchors, hasMore: this.window.hasMore }
  }

  /** A page (paging.ts pageTurns): the newest one, or with `before` the one before that cursor. */
  page(opts: { before?: string | null; limit?: number } = {}): TurnPage {
    return pageTurns(this.history(), opts)
  }

  /** A ConversationResponse for one page, as the chat API's snapshot carries it. */
  conversation(source: ConversationResponse['source'], opts: { before?: string | null; limit?: number } = {}): ConversationResponse {
    const page = this.page(opts)
    return { source, turns: page.turns, metadata: this.metadata(), history_id: page.history_id, cursor: page.cursor }
  }

  // ---- internals ----------------------------------------------------------------------------------------------------

  private fold(ev: Parameters<typeof foldEvent>[1]): boolean {
    const clears = this.s.clears
    foldEvent(this.s, ev)
    if (ev.seq > this.maxSeq) this.maxSeq = ev.seq
    return this.s.clears > clears
  }

  private rebuild(): void {
    this.s = emptyFold()
    this.live = []
    this.maxSeq = -1
    for (const e of this.window.entries) {
      if (e.type === 'event') this.fold(e.event)
      else this.live.push(e.event)
    }
  }

  private step(changes: readonly JournalChange[]): TurnChange[] {
    // `out` can be the fold's own array (no live rows), which the fold grows in place: keep its length now.
    const prev = this.out
    const prevLen = prev.length
    const prevFrom = this.outFrom
    let newHistory = false
    let rebuilt: 'no' | 'prepend' | 'other' = 'no'
    let liveChanged = false
    this.s.touched = null
    for (const change of changes) {
      this.window.apply(change)
      switch (change.kind) {
        case 'replace':
          this.rebuild()
          rebuilt = 'other'
          newHistory = true
          break
        case 'prepend':
          this.rebuild()
          rebuilt = 'prepend'
          break
        case 'append':
          for (const e of change.entries) {
            if (e.type === 'transient') { this.live.push(e.event); liveChanged = true }
            else if (this.fold(e.event)) newHistory = true
          }
          break
        case 'settle-assistant': {
          const before = this.live.length
          this.live = this.live.filter(c => c.data.attemptId !== change.attemptId)
          if (this.live.length !== before) liveChanged = true
          const ev = change.entry?.event
          if (ev === undefined) break
          if (ev.seq > this.maxSeq) {
            if (this.fold(ev)) newHistory = true
          } else {
            // JournalWindow put it before a newer durable event: the fold's order changed, so fold again.
            this.rebuild()
            rebuilt = 'other'
          }
          break
        }
      }
    }
    if (newHistory) this.generation += 1
    const touched = this.s.touched
    if (rebuilt === 'no' && touched === null && !liveChanged) return []
    const next = overlayLive(this.s, this.live)
    this.out = next.turns
    this.outAnchors = next.anchors
    this.outFrom = next.from

    if (newHistory || rebuilt === 'other') return [{ verb: 'replace', turns: structuredClone(this.out) }]
    if (rebuilt === 'prepend') {
      // A prepend refolds into a new array, so `prev` still holds the turns as they were last emitted.
      const k = this.out.length - prevLen
      const kept = k >= 0 && prev.every((t, i) => JSON.stringify(t) === JSON.stringify(this.out[k + i]))
      if (!kept) return [{ verb: 'replace', turns: structuredClone(this.out) }]
      return k > 0 ? [{ verb: 'prepend', turns: structuredClone(this.out.slice(0, k)) }] : []
    }

    // Live rows are redrawn when they or the turns under them changed.
    const overlayDirty = liveChanged || touched !== null
    let changedFrom = touched ?? Infinity
    if (overlayDirty && prevFrom < prevLen) changedFrom = Math.min(changedFrom, prevFrom)
    if (overlayDirty && this.outFrom < this.out.length) changedFrom = Math.min(changedFrom, this.outFrom)
    if (changedFrom === Infinity && this.out.length === prevLen) return []
    if (this.out.length < prevLen || changedFrom < prevLen - 1) return [{ verb: 'replace', turns: structuredClone(this.out) }]
    const result: TurnChange[] = []
    if (prevLen > 0 && changedFrom <= prevLen - 1) result.push({ verb: 'patch-last', turn: structuredClone(this.out[prevLen - 1] as ConversationTurn) })
    if (this.out.length > prevLen) result.push({ verb: 'append', turns: structuredClone(this.out.slice(prevLen)) })
    return result
  }
}
