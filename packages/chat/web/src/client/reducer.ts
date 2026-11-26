// The page's state and the pure reducer over ChatEvent (plan P3 C8 phase 2). Every function returns a new state, or the
// same object when nothing changed (a duplicate event, an equal replacement), and never mutates its input.
//
// The rev contract with ChatService (C7): every `conversation` event carries rev = the previous rev + 1, and
// ChatSnapshot.rev is the rev of the last change folded into the snapshot. So an event with rev <= state.rev is already
// shown (dropped), rev = state.rev + 1 applies, and a larger rev means events were lost: the state is marked `stale`
// and the page refetches the snapshot. A `replace` marks it stale too (YT property gap 1, fix (a)).
import type {
  Alert, ApprovalCard, ChatEvent, ChatSnapshot, LivePreview, PendingSend, SendReceipt, TurnChange, WorkerCard,
} from '@factory-floor/chat-model/api'
import type { ConversationResponse, ConversationTurn } from '@factory-floor/chat-model/protocol'
import { appendChatRowSlots, createChatRowSlots, prependChatRowSlots } from './chat-rows.ts'
import type { ChatRowScope, ChatRowSlots } from './chat-rows.ts'

export const ALERTS_KEPT = 5
export const LOCAL_SENDS_KEPT = 20

export interface ViewState {
  worker: WorkerCard
  /** The snapshot's conversation without its turns: source, cursor, history_id, metadata, unavailable. */
  conversation: Omit<ConversationResponse, 'turns'>
  turns: readonly ConversationTurn[]
  /** Row keys, one per turn (Ovis chatRows): stable across appends and patches, new on replace or refetch. */
  slots: ChatRowSlots
  /** The server's send queue for this worker. */
  pending: readonly PendingSend[]
  /** This page's own sends as their POST answered (or failed), until the server lists them. */
  local: readonly PendingSend[]
  approvals: readonly ApprovalCard[]
  alerts: readonly Alert[]
  rev: number
  /** Events were lost or could not be applied: refetch the snapshot. */
  stale: boolean
  /** The worker is gone: the stream ended and nothing more will come. */
  gone: boolean
  incarnation: number
  /**
   * N3: what the worker's screen shows of the answer it is writing, until the transcript's turn lands. The server
   * clears it (a `live` null) right after the conversation event that lands the same text.
   */
  live: LivePreview | null
}

function scopeOf(worker: WorkerCard, conversation: Omit<ConversationResponse, 'turns'>, incarnation: number): ChatRowScope {
  return { machineId: 'local', paneId: worker.id, historyId: conversation.history_id ?? null, incarnation }
}

function same(a: unknown, b: unknown): boolean {
  return a === b || JSON.stringify(a) === JSON.stringify(b)
}

/** The first state from a snapshot. `incarnation` names a refetch: its rows get new keys. */
export function fromSnapshot(snap: ChatSnapshot, incarnation = 0, local: readonly PendingSend[] = []): ViewState {
  const { turns, ...conversation } = snap.conversation
  return {
    worker: snap.worker,
    conversation,
    turns,
    slots: createChatRowSlots(scopeOf(snap.worker, conversation, incarnation), turns.length),
    pending: snap.pending,
    local: local.filter((l) => !snap.pending.some((p) => p.clientId === l.clientId)),
    approvals: snap.approvals,
    alerts: [],
    rev: snap.rev,
    stale: false,
    gone: false,
    incarnation,
    live: snap.live ?? null,
  }
}

/** A refetched snapshot replaces the state, keeping this page's own sends and its alerts. */
export function resync(state: ViewState, snap: ChatSnapshot): ViewState {
  return { ...fromSnapshot(snap, state.incarnation + 1, state.local), alerts: state.alerts }
}

function applyChange(state: ViewState, change: TurnChange, rev: number): ViewState {
  switch (change.verb) {
    case 'replace': {
      // A replace is a new history (open, missing, truncation, rotation) and carries its newest page only, with no
      // history_id and no cursor: show its turns now, and mark the state stale so the page refetches both.
      const incarnation = state.incarnation + 1
      return {
        ...state, rev, incarnation, turns: change.turns, stale: true,
        slots: createChatRowSlots(scopeOf(state.worker, state.conversation, incarnation), change.turns.length),
      }
    }
    case 'append':
      return { ...state, rev, turns: [...state.turns, ...change.turns], slots: appendChatRowSlots(state.slots, change.turns.length) }
    case 'prepend':
      return { ...state, rev, turns: [...change.turns, ...state.turns], slots: prependChatRowSlots(state.slots, change.turns.length) }
    case 'patch-last':
      if (state.turns.length === 0) {
        return { ...state, rev, turns: [change.turn], slots: appendChatRowSlots(state.slots, 1) }
      }
      return { ...state, rev, turns: [...state.turns.slice(0, -1), change.turn] }
    default:
      return { ...state, stale: true }
  }
}

export function applyEvent(state: ViewState, ev: ChatEvent): ViewState {
  if (state.gone) return state
  switch (ev.type) {
    case 'conversation':
      if (ev.rev <= state.rev) return state
      if (state.stale) return state
      if (ev.rev !== state.rev + 1) return { ...state, stale: true }
      return applyChange(state, ev.change, ev.rev)
    case 'worker':
      return same(ev.worker, state.worker) ? state : { ...state, worker: ev.worker }
    case 'pending': {
      if (same(ev.pending, state.pending)) return state
      const local = state.local.filter((l) => !ev.pending.some((p) => p.clientId === l.clientId))
      return { ...state, pending: ev.pending, local: local.length === state.local.length ? state.local : local }
    }
    case 'approvals':
      return same(ev.approvals, state.approvals) ? state : { ...state, approvals: ev.approvals }
    case 'alert':
      if (state.alerts.length > 0 && same(state.alerts.at(-1), ev.alert)) return state
      return { ...state, alerts: [...state.alerts, ev.alert].slice(-ALERTS_KEPT) }
    case 'live':
      return same(ev.live, state.live) ? state : { ...state, live: ev.live }
    case 'gone':
      return { ...state, gone: true, live: null }
    default:
      return state
  }
}

/** Folds an older page (GET snapshot?before=<cursor>) in front of the turns shown. */
export function applyEarlier(state: ViewState, page: ChatSnapshot): ViewState {
  const shownHistory = state.conversation.history_id
  const pageHistory = page.conversation.history_id
  if (shownHistory !== undefined && pageHistory !== undefined && shownHistory !== pageHistory) return { ...state, stale: true }
  const older = page.conversation.turns
  return {
    ...state,
    turns: [...older, ...state.turns],
    slots: prependChatRowSlots(state.slots, older.length),
    conversation: { ...state.conversation, cursor: page.conversation.cursor ?? null },
  }
}

function upsertLocal(local: readonly PendingSend[], entry: PendingSend): readonly PendingSend[] {
  const at = local.findIndex((l) => l.clientId === entry.clientId)
  const next = at === -1 ? [...local, entry] : local.map((l, i) => (i === at ? entry : l))
  return next.slice(-LOCAL_SENDS_KEPT)
}

/** The page is about to POST a send. */
export function addLocalSend(state: ViewState, clientId: string, text: string, at: number): ViewState {
  return { ...state, local: upsertLocal(state.local, { clientId, text, state: 'queued', at }) }
}

/** The POST answered with a receipt (a refusal included). */
export function applyReceipt(state: ViewState, receipt: SendReceipt): ViewState {
  const mine = state.local.find((l) => l.clientId === receipt.clientId)
  if (!mine || state.pending.some((p) => p.clientId === receipt.clientId)) return state
  const next: PendingSend = { ...mine, state: receipt.state, ...(receipt.reason !== undefined ? { reason: receipt.reason } : {}) }
  return same(next, mine) ? state : { ...state, local: upsertLocal(state.local, next) }
}

/** The POST failed after it may have reached the server: the outcome is unknown and the page never retries it. */
export function sendUncertain(state: ViewState, clientId: string, reason: string): ViewState {
  const mine = state.local.find((l) => l.clientId === clientId)
  if (!mine || state.pending.some((p) => p.clientId === clientId)) return state
  return { ...state, local: upsertLocal(state.local, { ...mine, state: 'uncertain', reason }) }
}

/** What the pending list shows: the server's queue, then this page's sends the server does not list. */
export function shownPending(state: ViewState): PendingSend[] {
  return [...state.pending, ...state.local.filter((l) => !state.pending.some((p) => p.clientId === l.clientId))]
}

/** Whether this page should POST seen: the worker has a turn the person has not read. */
export function needsSeen(state: ViewState): boolean {
  return !state.gone && (state.worker.unseen || (state.worker.turn > 0 && state.worker.seenTurn !== state.worker.turn))
}
