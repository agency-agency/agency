// The pure page reducer: every ChatEvent, the rev rules, paging, the page's own sends, and no mutation of its input.
import { describe, expect, it } from 'vitest'
import type { ChatEvent, ChatSnapshot, WorkerCard } from '@factory-floor/chat-model/api'
import type { ConversationTurn } from '@factory-floor/chat-model/protocol'
import {
  ALERTS_KEPT, addLocalSend, applyEarlier, applyEvent, applyReceipt, fromSnapshot, needsSeen, resync, sendUncertain, shownPending,
} from '../src/client/reducer.ts'
import type { ViewState } from '../src/client/reducer.ts'
import { emptyLine, headerLine, pendingLabel } from '../src/client/view.ts'
import { deepFreeze } from './helpers.ts'

const worker: WorkerCard = { worker: 'w1', id: 't1', harness: 'claude', status: 'idle', turn: 2, seenTurn: 1, unseen: true, bound: true, source: 'claude-jsonl' }
const t = (role: 'user' | 'assistant', text: string, ts = '2026-11-26T01:00:00.000Z'): ConversationTurn => ({ role, ts, parts: [{ kind: 'text', text }] })

function snap(turns: ConversationTurn[], rev = 5, extra: Partial<ChatSnapshot> = {}): ChatSnapshot {
  return {
    worker,
    conversation: { source: 'claude-jsonl', history_id: 'h1', turns, cursor: 'h1:10' },
    pending: [],
    approvals: [],
    rev,
    ...extra,
  }
}

const base = (): ViewState => deepFreeze(fromSnapshot(snap([t('user', 'a'), t('assistant', 'b')])))
const conv = (rev: number, change: Extract<ChatEvent, { type: 'conversation' }>['change']): ChatEvent => ({ type: 'conversation', rev, change })

describe('applyEvent: conversation', () => {
  it('appends with rev + 1, keeping the shown turns and their row keys', () => {
    const s = base()
    const next = applyEvent(s, conv(6, { verb: 'append', turns: [t('user', 'c')] }))
    expect(next.rev).toBe(6)
    expect(next.turns.map((x) => (x.parts[0] as { text: string }).text)).toEqual(['a', 'b', 'c'])
    expect(next.turns[0]).toBe(s.turns[0])
    expect(next.slots.rows.slice(0, 2)).toEqual(s.slots.rows)
    expect(new Set(next.slots.rows.map((r) => r.key)).size).toBe(3)
  })

  it('prepends in front with new keys for the new rows only', () => {
    const s = base()
    const next = applyEvent(s, conv(6, { verb: 'prepend', turns: [t('user', 'z'), t('assistant', 'y')] }))
    expect(next.turns).toHaveLength(4)
    expect(next.slots.rows.slice(2)).toEqual(s.slots.rows)
  })

  it('patch-last swaps only the last turn and keeps every key', () => {
    const s = base()
    const next = applyEvent(s, conv(6, { verb: 'patch-last', turn: t('assistant', 'b, more') }))
    expect(next.turns[0]).toBe(s.turns[0])
    expect((next.turns[1]!.parts[0] as { text: string }).text).toBe('b, more')
    expect(next.slots).toBe(s.slots)
  })

  it('patch-last on an empty conversation appends the turn', () => {
    const s = deepFreeze(fromSnapshot(snap([])))
    const next = applyEvent(s, conv(6, { verb: 'patch-last', turn: t('assistant', 'x') }))
    expect(next.turns).toHaveLength(1)
    expect(next.slots.rows).toHaveLength(1)
  })

  it('replace starts a new incarnation: all row keys change, and the state is stale until a refetch brings its cursor', () => {
    const s = base()
    const next = applyEvent(s, conv(6, { verb: 'replace', turns: [t('user', 'new')] }))
    expect(next.incarnation).toBe(s.incarnation + 1)
    expect(next.turns).toHaveLength(1)
    expect(next.slots.rows[0]!.key).not.toBe(s.slots.rows[0]!.key)
    expect(next.stale).toBe(true)
    expect(applyEvent(next, conv(7, { verb: 'append', turns: [t('user', 'later')] }))).toBe(next)
  })

  it('drops an event whose rev is already shown (the same state object comes back)', () => {
    const s = base()
    expect(applyEvent(s, conv(5, { verb: 'append', turns: [t('user', 'dup')] }))).toBe(s)
    expect(applyEvent(s, conv(3, { verb: 'append', turns: [t('user', 'old')] }))).toBe(s)
    const once = applyEvent(s, conv(6, { verb: 'append', turns: [t('user', 'c')] }))
    expect(applyEvent(once, conv(6, { verb: 'append', turns: [t('user', 'c')] }))).toBe(once)
  })

  it('marks the state stale on a rev gap, applies nothing, and ignores further changes until a refetch', () => {
    const s = base()
    const gap = applyEvent(s, conv(8, { verb: 'append', turns: [t('user', 'lost')] }))
    expect(gap.stale).toBe(true)
    expect(gap.turns).toBe(s.turns)
    expect(gap.rev).toBe(5)
    expect(applyEvent(gap, conv(6, { verb: 'append', turns: [t('user', 'c')] }))).toBe(gap)
    const fresh = resync(gap, snap([t('user', 'a'), t('assistant', 'b'), t('user', 'c')], 8))
    expect(fresh.stale).toBe(false)
    expect(fresh.rev).toBe(8)
    expect(fresh.incarnation).toBe(gap.incarnation + 1)
  })
})

describe('applyEvent: worker, pending, approvals, alert, gone', () => {
  it('replaces the worker card, and returns the same state for an equal one', () => {
    const s = base()
    expect(applyEvent(s, { type: 'worker', worker: { ...worker } })).toBe(s)
    const next = applyEvent(s, { type: 'worker', worker: { ...worker, status: 'blocked', blockedKind: 'permission' } })
    expect(next.worker.status).toBe('blocked')
  })

  it('replaces pending and drops the page own sends the server now lists', () => {
    let s = addLocalSend(base(), 'c1', 'hi', 1)
    s = addLocalSend(s, 'c2', 'there', 2)
    s = applyEvent(deepFreeze(s), { type: 'pending', pending: [{ clientId: 'c1', text: 'hi', state: 'sending', at: 3 }] })
    expect(s.local.map((l) => l.clientId)).toEqual(['c2'])
    expect(shownPending(s).map((p) => `${p.clientId}:${p.state}`)).toEqual(['c1:sending', 'c2:queued'])
  })

  it('replaces approvals, and an equal list changes nothing', () => {
    const s = base()
    const card = { id: 'a1', worker: 'w1', tool: 'Bash', title: 'Run', body: '$ ls', at: 1 }
    const next = applyEvent(s, { type: 'approvals', approvals: [card] })
    expect(next.approvals).toEqual([card])
    expect(applyEvent(next, { type: 'approvals', approvals: [{ ...card }] })).toBe(next)
    expect(applyEvent(next, { type: 'approvals', approvals: [] }).approvals).toEqual([])
  })

  it('keeps the last few alerts and ignores a repeat of the newest', () => {
    let s = base()
    for (let i = 0; i < ALERTS_KEPT + 3; i++) s = applyEvent(s, { type: 'alert', alert: { worker: 'w1', kind: 'done', at: i } })
    expect(s.alerts).toHaveLength(ALERTS_KEPT)
    expect(s.alerts.at(-1)!.at).toBe(ALERTS_KEPT + 2)
    expect(applyEvent(s, { type: 'alert', alert: { worker: 'w1', kind: 'done', at: ALERTS_KEPT + 2 } })).toBe(s)
  })

  it('gone ends the state: nothing applies after it', () => {
    const gone = applyEvent(base(), { type: 'gone' })
    expect(gone.gone).toBe(true)
    expect(applyEvent(gone, conv(6, { verb: 'append', turns: [t('user', 'x')] }))).toBe(gone)
    expect(needsSeen(gone)).toBe(false)
    expect(headerLine(gone)).toContain('gone')
  })
})

describe('paging and sends', () => {
  it('applyEarlier puts the older page in front and moves the cursor', () => {
    const s = base()
    const page = snap([t('user', 'old1'), t('assistant', 'old2')], 5, {})
    const next = applyEarlier(s, { ...page, conversation: { ...page.conversation, cursor: null } })
    expect(next.turns.map((x) => (x.parts[0] as { text: string }).text)).toEqual(['old1', 'old2', 'a', 'b'])
    expect(next.conversation.cursor).toBeNull()
    expect(next.slots.rows.slice(2)).toEqual(s.slots.rows)
  })

  it('applyEarlier from another history marks the state stale', () => {
    const page = snap([t('user', 'x')])
    const next = applyEarlier(base(), { ...page, conversation: { ...page.conversation, history_id: 'h2' } })
    expect(next.stale).toBe(true)
    expect(next.turns).toHaveLength(2)
  })

  it('a receipt updates the page own send; a refusal keeps its reason', () => {
    const s = deepFreeze(addLocalSend(base(), 'c1', 'hello', 1))
    expect(shownPending(s)[0]!.state).toBe('queued')
    const refused = applyReceipt(s, { clientId: 'c1', state: 'refused', reason: 'PROMPT_REFUSED' })
    expect(shownPending(refused)[0]).toMatchObject({ clientId: 'c1', state: 'refused', reason: 'PROMPT_REFUSED' })
    expect(pendingLabel(shownPending(refused)[0]!)).toBe('refused (PROMPT_REFUSED)')
    expect(applyReceipt(s, { clientId: 'other', state: 'accepted' })).toBe(s)
  })

  it('a dropped POST makes the send uncertain, and its label says it was not retried', () => {
    const s = sendUncertain(addLocalSend(base(), 'c1', 'hello', 1), 'c1', 'the connection dropped')
    const p = shownPending(s)[0]!
    expect(p.state).toBe('uncertain')
    expect(pendingLabel(p)).toBe('uncertain: may have been sent, not retried (the connection dropped)')
  })

  it('resync keeps the page own sends the new snapshot does not list', () => {
    const s = addLocalSend(base(), 'c9', 'mine', 1)
    const next = resync(s, snap([t('user', 'a')], 9))
    expect(next.local.map((l) => l.clientId)).toEqual(['c9'])
  })

  it('needsSeen follows unseen and the seen turn; headerLine and emptyLine say it in words', () => {
    const s = base()
    expect(needsSeen(s)).toBe(true)
    const seen = applyEvent(s, { type: 'worker', worker: { ...worker, seenTurn: 2, unseen: false } })
    expect(needsSeen(seen)).toBe(false)
    expect(headerLine(s)).toBe('w1 · claude · idle · turn 2, seen 1 (unseen) · claude-jsonl')
    const unbound = fromSnapshot({ ...snap([]), worker: { ...worker, bound: false } })
    expect(emptyLine(unbound)).toContain('No transcript is bound')
    expect(headerLine(unbound)).toContain('no transcript bound')
  })
})

describe('applyEvent: live (N3)', () => {
  it('a snapshot carries the preview shown now; none is null', () => {
    expect(base().live).toBeNull()
    expect(fromSnapshot(snap([], 1, { live: { text: '1. one', at: 5 } })).live).toEqual({ text: '1. one', at: 5 })
  })

  it('a live event sets and clears the preview; an equal one keeps the same state', () => {
    const s = base()
    const shown = applyEvent(s, { type: 'live', live: { text: 'so far', at: 7 } })
    expect(shown.live).toEqual({ text: 'so far', at: 7 })
    expect(applyEvent(shown, { type: 'live', live: { text: 'so far', at: 7 } })).toBe(shown)
    expect(applyEvent(shown, { type: 'live', live: null }).live).toBeNull()
  })

  it('a conversation change leaves it to the server (its clear follows when the same text landed); gone clears it', () => {
    const shown = applyEvent(base(), { type: 'live', live: { text: 'so far', at: 7 } })
    expect(applyEvent(shown, conv(6, { verb: 'append', turns: [t('user', 'c')] })).live).toEqual({ text: 'so far', at: 7 })
    expect(applyEvent(shown, { type: 'gone' }).live).toBeNull()
  })
})
