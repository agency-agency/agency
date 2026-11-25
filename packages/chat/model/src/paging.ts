// Turn pages for the chat API (plan P3 §5 C1 step 3), in Ovis's terms (server/conversation.ts, read, not copied): a
// page holds PAGE_PROMPTS prompts and what follows them, at most MAX_TURNS turns; its cursor names the page's first
// turn and is passed back as `before` for the page before it; a cursor this history no longer knows is
// `history_changed`, which the web layer answers with HTTP 409 and the client refetches from the newest page.
//
// The cursor is opaque to clients. It binds the history id and the anchor of a turn (project.ts: the id of the journal
// event that opened it), not an index, so a page fetched before older turns were prepended still resolves.
// Node-free (btoa, atob, TextEncoder and TextDecoder are globals in Node 24 and in browsers).
import { MAX_TURNS, PAGE_PROMPTS } from './api.ts'
import type { ConversationTurn } from './protocol.ts'

/** The cursor no longer names a turn of this history (it changed, or the cursor is not one of ours). HTTP 409. */
export class HistoryChangedError extends Error {
  readonly code = 'history_changed' as const
  readonly status = 409 as const
  constructor(message = "the conversation's history changed; reload it from its newest turns") {
    super(message)
    this.name = 'HistoryChangedError'
  }
}

/** True for a HistoryChangedError, also one from another copy of this module (checked by name and code). */
export function isHistoryChanged(e: unknown): e is HistoryChangedError {
  return e instanceof HistoryChangedError
    || (e instanceof Error && e.name === 'HistoryChangedError' && (e as { code?: unknown }).code === 'history_changed')
}

const CURSOR_PREFIX = 'h1.'

function toBase64Url(text: string): string {
  let binary = ''
  for (const byte of new TextEncoder().encode(text)) binary += String.fromCharCode(byte)
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
}

function fromBase64Url(text: string): string {
  const b64 = text.replace(/-/g, '+').replace(/_/g, '/')
  const binary = atob(b64 + '='.repeat((4 - (b64.length % 4)) % 4))
  return new TextDecoder('utf-8', { fatal: true }).decode(Uint8Array.from(binary, c => c.charCodeAt(0)))
}

export function encodeCursor(historyId: string, anchor: string): string {
  return CURSOR_PREFIX + toBase64Url(JSON.stringify([historyId, anchor]))
}

/** The history id and turn anchor a cursor names; a HistoryChangedError for anything that is not a cursor of ours. */
export function decodeCursor(cursor: string): { historyId: string; anchor: string } {
  if (!cursor.startsWith(CURSOR_PREFIX) || !/^[A-Za-z0-9_-]+$/.test(cursor.slice(CURSOR_PREFIX.length))) throw new HistoryChangedError()
  let value: unknown
  try { value = JSON.parse(fromBase64Url(cursor.slice(CURSOR_PREFIX.length))) } catch { throw new HistoryChangedError() }
  if (!Array.isArray(value) || value.length !== 2 || typeof value[0] !== 'string' || typeof value[1] !== 'string') throw new HistoryChangedError()
  return { historyId: value[0], anchor: value[1] }
}

/** The page size in prompts: PAGE_PROMPTS unless the caller asked for fewer (1 at least). */
export function clampPrompts(limit?: number): number {
  return typeof limit === 'number' && Number.isFinite(limit) ? Math.min(PAGE_PROMPTS, Math.max(1, Math.floor(limit))) : PAGE_PROMPTS
}

/** The turns a page is cut from: what Projector.history() returns. */
export interface TurnHistory {
  readonly id: string
  readonly turns: readonly ConversationTurn[]
  readonly anchors: readonly string[]
  /** Older journal entries exist that the turns were not built from (JournalWindow.hasMore). */
  readonly hasMore?: boolean
}

export interface TurnPage {
  /** Copies; the caller may keep or change them. */
  turns: ConversationTurn[]
  /** Pass as `before` for the page before this one; null at the conversation's beginning. */
  cursor: string | null
  history_id: string
  /** The page is turns[start, end) of the history. */
  start: number
  end: number
  /** The page reached the first turn held while older entries exist: load them (a prepend) and ask again. */
  needsOlder: boolean
}

/**
 * The newest page of a history, or with `before` the page before that cursor's turn. A page starts at the
 * `limit`-th user-role turn back from its end (PAGE_PROMPTS by default, clampPrompts), or at the first turn, and holds
 * at most MAX_TURNS turns. A user-role turn counts as a prompt whether a person typed it or not (hc notes, notices).
 */
export function pageTurns(history: TurnHistory, opts: { before?: string | null; limit?: number } = {}): TurnPage {
  const { turns, anchors } = history
  let end = turns.length
  if (opts.before !== undefined && opts.before !== null) {
    const { historyId, anchor } = decodeCursor(opts.before)
    const at = historyId === history.id ? anchors.indexOf(anchor) : -1
    if (at < 0) throw new HistoryChangedError()
    end = at
  }
  const prompts = clampPrompts(opts.limit)
  let start = 0
  let counted = 0
  for (let i = end - 1; i >= 0; i--) {
    if (turns[i]?.role !== 'user') continue
    counted++
    if (counted >= prompts) { start = i; break }
  }
  if (end - start > MAX_TURNS) start = end - MAX_TURNS
  const more = history.hasMore === true
  // A page at the first turn held still has a cursor while older entries exist: "before it" is then answerable
  // once the caller has prepended them.
  const anchor = start > 0 || more ? anchors[start] : undefined
  const full = counted >= prompts || end - start >= MAX_TURNS
  return {
    turns: structuredClone(turns.slice(start, end)) as ConversationTurn[],
    cursor: anchor !== undefined ? encodeCursor(history.id, anchor) : null,
    history_id: history.id,
    start,
    end,
    needsOlder: start === 0 && more && !full,
  }
}
