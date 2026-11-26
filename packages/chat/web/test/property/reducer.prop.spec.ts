// Property tests (Y31) for the page reducer (src/client/reducer.ts). A seeded generator (mulberry32, written here: no
// new dependency) plays sequences of ChatEvent values from a model of what the server holds. After every step the
// reducer's state must equal the state built directly from the model, and:
// - applying the same event a second time changes nothing (the same object comes back);
// - a conversation event with a rev gap marks the state stale (the refetch flag) and applies nothing, until a resync;
// - the reducer never mutates its input: every state and event is deep-frozen before it is used;
// - every turn has one row key, keys are unique, and keys survive the verbs that keep a row.
// - a replace marks the state stale, so the page refetches the new history's id and cursor.
// A failing seed is reported in the message as `seed <n> step <k>`; failing properties are it.fails and GAPS.md rows.
import { describe, expect, it } from 'vitest'
import type {
  Alert, ApprovalCard, ChatEvent, ChatSnapshot, PendingSend, SendState, ShownStatus, TurnChange, WorkerCard,
} from '@factory-floor/chat-model/api'
import type { ConversationTurn } from '@factory-floor/chat-model/protocol'
import {
  ALERTS_KEPT, LOCAL_SENDS_KEPT, addLocalSend, applyEarlier, applyEvent, applyReceipt, fromSnapshot, needsSeen, resync,
  sendUncertain, shownPending,
} from '../../src/client/reducer.ts'
import type { ViewState } from '../../src/client/reducer.ts'
import { deepFreeze } from '../helpers.ts'

// A sequence takes about 6 ms on an idle machine; the timeout is for a landing under load.
const SEQUENCES = 200
const STEPS = 40

/** mulberry32: a small, well-mixed 32-bit generator. */
function generator(seed: number) {
  let a = seed >>> 0
  const next = (): number => {
    a = (a + 0x6d2b79f5) >>> 0
    let t = a
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
  const int = (lo: number, hi: number): number => lo + Math.floor(next() * (hi - lo + 1))
  const pick = <T>(xs: readonly T[]): T => xs[int(0, xs.length - 1)]!
  const chance = (p: number): boolean => next() < p
  return { next, int, pick, chance }
}
type Rng = ReturnType<typeof generator>

const STATUSES: readonly ShownStatus[] = ['idle', 'working', 'done', 'blocked', 'unknown', 'closed']
const SEND_STATES: readonly SendState[] = ['queued', 'held', 'sending', 'accepted', 'delivered', 'refused', 'uncertain']

let made = 0
function randomTurn(r: Rng): ConversationTurn {
  made += 1
  const ts = new Date(Date.UTC(2026, 10, 26, 1, 0, 0) + made * 1000).toISOString()
  const role = r.pick(['user', 'assistant'] as const)
  const parts: ConversationTurn['parts'] = [{ kind: 'text', text: `t${made} ${'x'.repeat(r.int(0, 12))}` }]
  if (role === 'assistant' && r.chance(0.3)) {
    parts.unshift({ kind: 'tool', name: 'Bash', summary: `cmd ${made}`, input: '{"command":"ls"}', output: 'ok', state: 'ok', call_id: `c${made}` })
  }
  if (role === 'assistant' && r.chance(0.2)) parts.unshift({ kind: 'thinking', text: `think ${made}` })
  return { role, ts, parts }
}
const turns = (r: Rng, lo: number, hi: number): ConversationTurn[] => Array.from({ length: r.int(lo, hi) }, () => randomTurn(r))

function randomCard(r: Rng, base: WorkerCard): WorkerCard {
  const status = r.pick(STATUSES)
  const turn = r.int(0, 30)
  const card: WorkerCard = { ...base, status, turn, seenTurn: r.chance(0.2) ? null : r.int(0, turn), unseen: r.chance(0.5), bound: r.chance(0.8) }
  if (status === 'blocked') card.blockedKind = r.pick(['permission', 'question', 'auth'] as const)
  else delete card.blockedKind
  if (r.chance(0.3)) card.msg = `msg ${r.int(0, 99)}`
  else delete card.msg
  return card
}

function randomPending(r: Rng): PendingSend[] {
  return Array.from({ length: r.int(0, 3) }, (_, i) => ({ clientId: `s${r.int(0, 6)}-${i}`, text: `p${i}`, state: r.pick(SEND_STATES), at: r.int(0, 1000) }))
}

function randomApprovals(r: Rng): ApprovalCard[] {
  return Array.from({ length: r.int(0, 2) }, (_, i) => ({ id: `ap-${r.int(0, 4)}-${i}`, worker: 'w', tool: 'Bash', title: 'Run', body: `$ cmd ${i}`, at: r.int(0, 1000) }))
}

/** What the server holds for one worker, and how it changes. */
interface Model {
  worker: WorkerCard
  historyId: string
  turns: ConversationTurn[]
  rev: number
  pending: PendingSend[]
  approvals: ApprovalCard[]
  alerts: Alert[]
  gone: boolean
}

const BASE_CARD: WorkerCard = { worker: 'w', id: 't1', harness: 'claude', status: 'idle', turn: 3, seenTurn: 2, unseen: true, bound: true, source: 'claude-jsonl' }

function newModel(r: Rng): Model {
  return { worker: BASE_CARD, historyId: 'h-1', turns: turns(r, 0, 6), rev: r.int(1, 50), pending: [], approvals: [], alerts: [], gone: false }
}

function snapshotOf(m: Model, page = m.turns.length): ChatSnapshot {
  const start = Math.max(0, m.turns.length - page)
  return {
    worker: m.worker,
    conversation: { source: 'claude-jsonl', history_id: m.historyId, turns: m.turns.slice(start), cursor: start === 0 ? null : `${m.historyId}:${start}` },
    pending: m.pending,
    approvals: m.approvals,
    rev: m.rev,
  }
}

/** Applies a change to the model the way the server does, and answers the event it sends. */
function change(m: Model, c: TurnChange): ChatEvent {
  if (c.verb === 'replace') {
    m.turns = [...c.turns]
    m.historyId = `h-${Number(m.historyId.slice(2)) + 1}`
  } else if (c.verb === 'append') m.turns = [...m.turns, ...c.turns]
  else if (c.verb === 'prepend') m.turns = [...c.turns, ...m.turns]
  else m.turns = m.turns.length === 0 ? [c.turn] : [...m.turns.slice(0, -1), c.turn]
  m.rev += 1
  return { type: 'conversation', rev: m.rev, change: c }
}

function randomChange(r: Rng): TurnChange {
  const verb = r.pick(['append', 'append', 'append', 'patch-last', 'patch-last', 'prepend', 'replace'] as const)
  if (verb === 'patch-last') return { verb, turn: randomTurn(r) }
  return { verb, turns: turns(r, verb === 'replace' ? 0 : 1, 4) }
}

/** The next event from the model; the model moves with it (a duplicate and a gone-after-gone move nothing). */
function nextEvent(r: Rng, m: Model, sent: ChatEvent[]): ChatEvent {
  const roll = r.next()
  if (roll < 0.45) return change(m, randomChange(r))
  if (roll < 0.55) {
    const worker = r.chance(0.25) ? { ...m.worker } : randomCard(r, BASE_CARD)
    m.worker = worker
    return { type: 'worker', worker }
  }
  if (roll < 0.65) {
    const pending = r.chance(0.25) ? [...m.pending] : randomPending(r)
    m.pending = pending
    return { type: 'pending', pending }
  }
  if (roll < 0.73) {
    const approvals = r.chance(0.25) ? [...m.approvals] : randomApprovals(r)
    m.approvals = approvals
    return { type: 'approvals', approvals }
  }
  if (roll < 0.83) {
    const alert: Alert = r.chance(0.3) && m.alerts.length > 0 ? { ...m.alerts.at(-1)! } : { worker: 'w', kind: r.pick(['done', 'blocked'] as const), at: r.int(0, 1e6) }
    if (!(m.alerts.length > 0 && JSON.stringify(m.alerts.at(-1)) === JSON.stringify(alert))) m.alerts = [...m.alerts, alert].slice(-ALERTS_KEPT)
    return { type: 'alert', alert }
  }
  if (roll < 0.98) {
    const old = sent.filter((e) => e.type === 'conversation')
    if (old.length > 0) return r.pick(old)
    return change(m, randomChange(r))
  }
  m.gone = true
  return { type: 'gone' }
}

/** The part of a state the model decides. Row keys and incarnation are the reducer's own. */
function seen(s: ViewState) {
  return { turns: s.turns, rev: s.rev, worker: s.worker, pending: s.pending, approvals: s.approvals, alerts: s.alerts, gone: s.gone, stale: s.stale }
}

/** The state built directly from the model: a fresh snapshot of it, plus the alerts it has shown and whether it ended. */
function expected(m: Model) {
  return { ...seen(fromSnapshot(snapshotOf(m))), alerts: m.alerts, gone: m.gone }
}

function same(a: unknown, b: unknown, where: string): void {
  if (JSON.stringify(a) !== JSON.stringify(b)) expect(a, where).toEqual(b)
}

function keys(s: ViewState): string[] {
  return s.slots.rows.map((row) => row.key)
}

/** Row-key rules: one key per turn, all unique, and the verb's own stability rule against the previous state. */
function checkKeys(prev: ViewState, next: ViewState, ev: ChatEvent, where: string): void {
  const k = keys(next)
  expect(k.length, where).toBe(next.turns.length)
  expect(new Set(k).size, where).toBe(k.length)
  if (next === prev || ev.type !== 'conversation') return
  const before = keys(prev)
  const c = ev.change
  if (c.verb === 'append') expect(k.slice(0, before.length), where).toEqual(before)
  else if (c.verb === 'prepend') expect(k.slice(k.length - before.length), where).toEqual(before)
  else if (c.verb === 'patch-last' && before.length > 0) expect(next.slots, where).toBe(prev.slots)
  else if (c.verb === 'replace') expect(k.filter((x) => before.includes(x)), where).toEqual([])
}

function forEachSeed(body: (seed: number, r: Rng) => void): void {
  for (let seed = 1; seed <= SEQUENCES; seed++) body(seed, generator(seed))
}

describe('reducer properties over 200 seeded sequences', { timeout: 30_000 }, () => {
  it('after every event the state equals the state built from the model, and the input is never mutated', () => {
    let applied = 0
    forEachSeed((seed, r) => {
      const m = newModel(r)
      const sent: ChatEvent[] = []
      let state = deepFreeze(fromSnapshot(deepFreeze(snapshotOf(m))))
      same(seen(state), expected(m), `seed ${seed} start`)
      for (let step = 0; step < STEPS && !m.gone; step++) {
        const ev = deepFreeze(nextEvent(r, m, sent))
        sent.push(ev)
        const where = `seed ${seed} step ${step} ${ev.type}${ev.type === 'conversation' ? ` ${ev.change.verb} rev ${ev.rev}` : ''}`
        let next = deepFreeze(applyEvent(state, ev))
        if (next !== state && ev.type === 'conversation' && ev.change.verb === 'replace') {
          // A replace shows its turns and marks the state stale; the page then refetches, as it does here.
          expect(next.stale, where).toBe(true)
          same(next.turns, m.turns, where)
          next = deepFreeze(resync(next, deepFreeze(snapshotOf(m))))
        }
        same(seen(next), expected(m), where)
        checkKeys(state, next, ev, where)
        state = next
        applied += 1
      }
    })
    expect(applied).toBeGreaterThan((SEQUENCES * STEPS) / 2)
  })

  it('applying the same event a second time returns the same state object', () => {
    forEachSeed((seed, r) => {
      const m = newModel(r)
      const sent: ChatEvent[] = []
      let state = deepFreeze(fromSnapshot(snapshotOf(m)))
      for (let step = 0; step < STEPS; step++) {
        const ev = deepFreeze(nextEvent(r, m, sent))
        sent.push(ev)
        const once = deepFreeze(applyEvent(state, ev))
        expect(applyEvent(once, ev), `seed ${seed} step ${step} ${ev.type}`).toBe(once)
        state = once
      }
    })
  })

  it('an event with a rev already shown (any older rev) returns the same state object', () => {
    forEachSeed((seed, r) => {
      const m = newModel(r)
      const sent: ChatEvent[] = []
      let state = deepFreeze(fromSnapshot(snapshotOf(m)))
      for (let step = 0; step < STEPS; step++) {
        const ev = deepFreeze(nextEvent(r, m, sent))
        sent.push(ev)
        state = deepFreeze(applyEvent(state, ev))
        if (state.gone) break
        const stale: ChatEvent = deepFreeze({ type: 'conversation', rev: r.int(-5, state.rev), change: randomChange(r) })
        expect(applyEvent(state, stale), `seed ${seed} step ${step} rev ${stale.type === 'conversation' ? stale.rev : ''}`).toBe(state)
      }
    })
  })

  it('a rev gap marks the state stale and applies nothing; later changes wait; a resync equals the model again', () => {
    let gaps = 0
    forEachSeed((seed, r) => {
      const m = newModel(r)
      const sent: ChatEvent[] = []
      let state = deepFreeze(fromSnapshot(snapshotOf(m)))
      const gapAt = r.int(0, STEPS - 5)
      for (let step = 0; step < STEPS && !m.gone; step++) {
        const where = `seed ${seed} step ${step}`
        if (step === gapAt) {
          // The page misses 1 to 4 conversation events, then receives the one after them.
          for (let lost = r.int(1, 4); lost > 0; lost--) change(m, randomChange(r))
          const ev = deepFreeze(change(m, randomChange(r)))
          const gapped = deepFreeze(applyEvent(state, ev))
          gaps += 1
          expect(gapped.stale, where).toBe(true)
          expect(gapped.turns, where).toBe(state.turns)
          expect(gapped.rev, where).toBe(state.rev)
          // While stale, even the right next rev does not apply; other events still do.
          const after = deepFreeze(change(m, randomChange(r)))
          expect(applyEvent(gapped, after), where).toBe(gapped)
          const card = randomCard(r, BASE_CARD)
          m.worker = card
          const withCard = deepFreeze(applyEvent(gapped, deepFreeze({ type: 'worker', worker: card })))
          expect(withCard.worker, where).toEqual(card)
          expect(withCard.stale, where).toBe(true)
          // The refetch: a snapshot of the model now.
          const fresh = deepFreeze(resync(withCard, deepFreeze(snapshotOf(m))))
          same(seen(fresh), { ...expected(m), alerts: withCard.alerts }, `${where} resync`)
          expect(fresh.stale, where).toBe(false)
          expect(fresh.incarnation, where).toBe(withCard.incarnation + 1)
          expect(keys(fresh).filter((k) => keys(withCard).includes(k)), where).toEqual([])
          state = fresh
          continue
        }
        const ev = deepFreeze(nextEvent(r, m, sent))
        sent.push(ev)
        state = deepFreeze(applyEvent(state, ev))
      }
    })
    expect(gaps).toBeGreaterThan(SEQUENCES / 2)
  })

  it('after gone nothing applies: every later event returns the same state, and the page never asks to mark seen', () => {
    forEachSeed((seed, r) => {
      const m = newModel(r)
      const sent: ChatEvent[] = []
      let state = deepFreeze(applyEvent(fromSnapshot(snapshotOf(m)), { type: 'gone' }))
      expect(needsSeen(state)).toBe(false)
      for (let step = 0; step < 10; step++) {
        const ev = deepFreeze(nextEvent(r, m, sent))
        expect(applyEvent(state, ev), `seed ${seed} step ${step}`).toBe(state)
      }
    })
  })
})

describe('paging properties', { timeout: 30_000 }, () => {
  it('Load earlier until the cursor runs out rebuilds the whole history, with appends arriving in between', () => {
    forEachSeed((seed, r) => {
      const m: Model = { ...newModel(r), turns: turns(r, 0, 120) }
      const limit = r.int(1, 20)
      let state = deepFreeze(fromSnapshot(deepFreeze(snapshotOf(m, limit))))
      let cursor = state.conversation.cursor
      let pages = 0
      while (typeof cursor === 'string') {
        const end = Number(cursor.split(':')[1])
        const start = Math.max(0, end - limit)
        const page: ChatSnapshot = deepFreeze({ ...snapshotOf(m), conversation: { source: 'claude-jsonl', history_id: m.historyId, turns: m.turns.slice(start, end), cursor: start === 0 ? null : `${m.historyId}:${start}` } })
        state = deepFreeze(applyEarlier(state, page))
        if (r.chance(0.4)) state = deepFreeze(applyEvent(state, deepFreeze(change(m, { verb: 'append', turns: turns(r, 1, 2) }))))
        cursor = state.conversation.cursor
        pages += 1
        expect(pages, `seed ${seed}`).toBeLessThan(200)
      }
      const where = `seed ${seed} limit ${limit}`
      same(state.turns, m.turns, where)
      expect(state.stale, where).toBe(false)
      expect(keys(state).length, where).toBe(m.turns.length)
      expect(new Set(keys(state)).size, where).toBe(m.turns.length)
    })
  })

  it('a page from another history marks the state stale and keeps the turns shown', () => {
    forEachSeed((seed, r) => {
      const m = newModel(r)
      const state = deepFreeze(fromSnapshot(snapshotOf(m)))
      const other: ChatSnapshot = deepFreeze({ ...snapshotOf(m), conversation: { source: 'claude-jsonl', history_id: 'h-other', turns: turns(r, 1, 3), cursor: null } })
      const next = applyEarlier(state, other)
      expect(next.stale, `seed ${seed}`).toBe(true)
      expect(next.turns, `seed ${seed}`).toBe(state.turns)
    })
  })
})

describe('local send properties', { timeout: 30_000 }, () => {
  it('the pending list never shows a send twice, the server state wins, and local sends stay bounded', () => {
    forEachSeed((seed, r) => {
      let state = deepFreeze(fromSnapshot(snapshotOf(newModel(r))))
      const ids = Array.from({ length: 30 }, (_, i) => `c${seed}-${i}`)
      for (let step = 0; step < STEPS; step++) {
        const where = `seed ${seed} step ${step}`
        const id = r.pick(ids)
        const roll = r.next()
        const before = state
        if (roll < 0.35) state = addLocalSend(state, id, `text ${step}`, step)
        else if (roll < 0.6) state = applyReceipt(state, { clientId: id, state: r.pick(SEND_STATES) })
        else if (roll < 0.75) state = sendUncertain(state, id, 'dropped')
        else {
          const listed = ids.filter(() => r.chance(0.1)).map((clientId) => ({ clientId, text: 'server', state: r.pick(SEND_STATES), at: step }))
          state = applyEvent(state, deepFreeze({ type: 'pending', pending: listed }))
        }
        state = deepFreeze(state)
        const shown = shownPending(state)
        expect(new Set(shown.map((p) => p.clientId)).size, where).toBe(shown.length)
        expect(state.local.length, where).toBeLessThanOrEqual(LOCAL_SENDS_KEPT)
        for (const p of state.pending) expect(shown.find((s) => s.clientId === p.clientId), where).toBe(p)
        // A send the server lists is the server's: a receipt or a dropped POST for it changes nothing.
        if (roll >= 0.35 && roll < 0.75 && before.pending.some((p) => p.clientId === id)) expect(state, where).toBe(before)
      }
    })
  })
})

describe('replace', { timeout: 30_000 }, () => {
  // Was GAPS.md 1 (fixed by G5, fix (a)): a `replace` carries no history id and no cursor, so the reducer marks the
  // state stale and the page refetches both, instead of paging a history the server no longer has.
  it('after a replace the view either asks for a refetch or no longer names the pre-replace history', () => {
    forEachSeed((seed, r) => {
      const m = newModel(r)
      const sent: ChatEvent[] = []
      let state = deepFreeze(fromSnapshot(snapshotOf(m)))
      for (let step = 0; step < STEPS && !m.gone; step++) {
        const ev = deepFreeze(nextEvent(r, m, sent))
        sent.push(ev)
        const next = deepFreeze(applyEvent(state, ev))
        if (next !== state && ev.type === 'conversation' && ev.change.verb === 'replace') {
          const ok = next.stale || next.conversation.history_id === m.historyId
          expect(ok, `seed ${seed} step ${step}: history_id ${next.conversation.history_id} after replace, server at ${m.historyId}`).toBe(true)
        }
        state = next.stale ? deepFreeze(resync(next, deepFreeze(snapshotOf(m)))) : next
      }
    })
  })
})
