// Steer and the agent's own queue (plan P3 C14): a steer send typed into a working agent is `accepted`, then
// `agent-queued` once the transcript shows Claude's queue-operation enqueue, then `delivered` when its prompt enters the
// conversation (the queued_command attachment, or the user record of the next turn). Cancel takes back only what was
// never typed; interrupt holds what is queued and presses nothing but terminal.interrupt. No retry anywhere.
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import type { JournalEvent } from '@factory-floor/chat-model/journal-contract'
import { textKey } from '@factory-floor/chat-model/decoder-base'
import { createClaudeReader } from '@factory-floor/chat-reader-claude'
import { EVIDENCE_SKEW_MS, GUARD_GRACE_MS, SEND_TIMEOUT_MS, type Evidence } from '../src/queue.ts'
import { AGENT_QUEUE_CLEARED, clearedBy, deliveredBy, enqueuedBy, evidenceOf, type SentItem } from '../src/steer.ts'
import { flush, harness, rng, type Outcome } from './helpers.ts'

const W = 'cc2'
const FIXTURES = fileURLToPath(new URL('../../reader-claude/fixtures/', import.meta.url))

/** The real Claude reader over a fixture transcript: every durable journal event, in order. */
function decode(path: string): JournalEvent[] {
  const decoder = createClaudeReader().createDecoder()
  const events: JournalEvent[] = []
  for (const change of [...decoder.feed(readFileSync(FIXTURES + path)), ...decoder.finish()]) {
    if (change.kind === 'settle-assistant') continue
    for (const entry of change.entries) if (entry.type === 'event') events.push(entry.event)
  }
  return events
}

/** The queue's evidence from a fixture, as ChatService feeds it (evidenceOf per journal event). */
function evidence(path: string): { event: JournalEvent; ev: Evidence }[] {
  return decode(path).flatMap((event) => {
    const ev = evidenceOf(event)
    return ev ? [{ event, ev }] : []
  })
}

const event = (type: string, data: Record<string, unknown>, time = 5_000): JournalEvent =>
  ({ type, seq: 0, time, id: `${type}@${time}`, stream: 'claude:s', data }) as unknown as JournalEvent

/** A steer harness whose worker is working and whose hc replies to every call. */
function working(over: Parameters<typeof harness>[0] = {}) {
  const h = harness(over)
  h.status.set(W, 'working')
  h.hc.script = (call) => ({ outcome: { kind: 'reply', result: call.method === 'terminal.interrupt' ? { key: 'esc', outcome: 'stopped' } : undefined } })
  return h
}

describe('evidenceOf: which journal events are send evidence', () => {
  it('maps a user message to user-message by textKey, with the client id only for a harness that echoes it', () => {
    const msg = event('user/message', { turn: 1, messageId: 'u1', placement: 'transcript', origin: 'human', correlation: { textKey: 'k1', rpcId: 'c-1' }, content: [] })
    expect(evidenceOf(msg)).toEqual({ kind: 'user-message', textKey: 'k1', ts: 5_000 })
    expect(evidenceOf(msg, { echoesClientId: true })).toEqual({ kind: 'user-message', textKey: 'k1', ts: 5_000, correlation: 'c-1' })
  })

  it('maps an inbox enqueue to agent-queued and a clear (popAll) to agent-queue-cleared', () => {
    expect(evidenceOf(event('inbox/op', { op: 'enqueue', textKey: 'k2' }, 7))).toEqual({ kind: 'agent-queued', textKey: 'k2', ts: 7 })
    expect(evidenceOf(event('inbox/op', { op: 'clear' }, 8))).toEqual({ kind: 'agent-queue-cleared', ts: 8 })
  })

  it('gives nothing for remove and dequeue (the prompt itself follows), a keyless enqueue, a keyless prompt, or other events', () => {
    expect(evidenceOf(event('inbox/op', { op: 'remove', textKey: 'k' }))).toBeUndefined()
    expect(evidenceOf(event('inbox/op', { op: 'dequeue' }))).toBeUndefined()
    expect(evidenceOf(event('inbox/op', { op: 'enqueue' }))).toBeUndefined()
    expect(evidenceOf(event('user/message', { turn: 1, messageId: 'u', placement: 'queued', origin: 'human', correlation: {}, content: [] }))).toBeUndefined()
    expect(evidenceOf(event('turn/end', { turn: 1, reason: 'interrupted' }))).toBeUndefined()
    expect(evidenceOf(event('assistant/message', { turn: 1, step: 1, messageId: 'm', content: [] }))).toBeUndefined()
  })

  it('reads the queued-while-working golden as enqueue, then the prompt it becomes, with one textKey', () => {
    const evs = evidence('golden/queued-while-working.jsonl').map((e) => e.ev)
    const key = textKey('also update the changelog')
    expect(evs.map((e) => e.kind)).toEqual(['user-message', 'agent-queued', 'user-message'])
    expect(evs.slice(1).map((e) => ('textKey' in e ? e.textKey : null))).toEqual([key, key])
  })
})

describe('the matching rules (pure)', () => {
  const item = (clientId: string, state: SentItem['state'], key: string, sendSeq: number, sentAt = 100): SentItem =>
    ({ clientId, key, state, sendSeq, sentAt })

  it('an enqueue names the oldest typed item with its key, never an item already agent-queued or settled', () => {
    const items = [item('a', 'agent-queued', 'k', 1), item('b', 'delivered', 'k', 2), item('c', 'accepted', 'k', 4), item('d', 'uncertain', 'k', 3)]
    expect(enqueuedBy(items, { textKey: 'k', ts: 200 }, 0)?.clientId).toBe('d')
    expect(enqueuedBy(items, { textKey: 'other', ts: 200 }, 0)).toBeUndefined()
  })

  it('a prompt delivers an agent-queued item before an older typed one, and only items sent before it (within the skew)', () => {
    const items = [item('typed', 'accepted', 'k', 1, 100), item('inq', 'agent-queued', 'k', 2, 100)]
    expect(deliveredBy(items, { textKey: 'k', ts: 200 }, 0)?.clientId).toBe('inq')
    expect(deliveredBy([item('late', 'accepted', 'k', 1, 5_000)], { textKey: 'k', ts: 3_000 }, EVIDENCE_SKEW_MS)).toBeUndefined()
    expect(deliveredBy([item('near', 'accepted', 'k', 1, 3_900)], { textKey: 'k', ts: 3_000 }, EVIDENCE_SKEW_MS)?.clientId).toBe('near')
  })

  it('a correlation names its own client id whatever the text, and a clear takes back only agent-queued items', () => {
    const items = [item('a', 'agent-queued', 'k1', 1), item('b', 'accepted', 'k2', 2), item('c', 'agent-queued', 'k3', 3, 900)]
    expect(deliveredBy(items, { textKey: 'zzz', ts: 200, correlation: 'b' }, 0)?.clientId).toBe('b')
    expect(clearedBy(items, { ts: 500 }, 0).map((i) => i.clientId)).toEqual(['a'])
  })
})

describe('a steer send into a working Claude (golden transcripts through the real reader)', () => {
  it('walks sending, accepted, agent-queued (enqueue), delivered (queued_command), with one terminal.send', async () => {
    const { q, hc, clock, changes, stateOf } = working()
    const all = evidence('golden/queued-while-working.jsonl')
    const [first, enqueue, prompt] = all
    clock.t = first!.event.time + 500 // pressed during the first step, before Claude wrote the enqueue
    expect(q.enqueue(W, { text: 'also update the changelog', clientId: 's1', mode: 'steer' }).state).toBe('sending')
    expect(hc.send().params).toEqual({ terminal: W, text: 'also update the changelog', caller: 'floor:chat', wait: false })
    await flush()
    expect(stateOf(W, 's1')).toBe('accepted')
    q.observe(W, enqueue!.ev)
    expect(stateOf(W, 's1')).toBe('agent-queued')
    q.observe(W, prompt!.ev)
    expect(stateOf(W, 's1')).toBe('delivered')
    expect(changes.filter((c) => c.worker === W).map((c) => c.pending[0]?.state))
      .toEqual(['sending', 'accepted', 'agent-queued', 'delivered'])
    expect(hc.sends()).toHaveLength(1)
  })

  it('settles the two prompts of synthetic/queued.jsonl in order, each through its own enqueue', async () => {
    const { q, hc, clock, stateOf } = working()
    const all = evidence('synthetic/queued.jsonl')
    clock.t = all[0]!.event.time + 500
    q.enqueue(W, { text: 'also update the changelog', clientId: 'a', mode: 'steer' })
    await flush()
    q.enqueue(W, { text: 'and run lint', clientId: 'b', mode: 'steer' })
    await flush()
    expect(hc.sends()).toHaveLength(2)
    const trail: string[] = []
    for (const { ev } of all) {
      q.observe(W, ev)
      trail.push(`${ev.kind}:${stateOf(W, 'a')},${stateOf(W, 'b')}`)
    }
    expect(trail).toEqual([
      'user-message:accepted,accepted', // the first prompt, sent before either
      'agent-queued:agent-queued,accepted',
      'user-message:delivered,accepted',
      'agent-queued:delivered,agent-queued',
      'user-message:delivered,delivered',
    ])
  })

  it('one enqueue and one prompt settle one of two sends with the same text, never both', async () => {
    const { q, clock, stateOf } = working()
    q.enqueue(W, { text: 'same', clientId: 'a', mode: 'steer' })
    await flush()
    q.enqueue(W, { text: 'same', clientId: 'b', mode: 'steer' })
    await flush()
    const ts = clock.now() + 100
    q.observe(W, { kind: 'agent-queued', textKey: textKey('same'), ts })
    q.observe(W, { kind: 'user-message', textKey: textKey('same'), ts })
    expect([stateOf(W, 'a'), stateOf(W, 'b')]).toEqual(['delivered', 'accepted'])
    q.observe(W, { kind: 'agent-queued', textKey: textKey('same'), ts: ts + 1 })
    expect(stateOf(W, 'b')).toBe('agent-queued')
    q.observe(W, { kind: 'user-message', textKey: textKey('same'), ts: ts + 2 })
    expect(stateOf(W, 'b')).toBe('delivered')
  })

  it('a prompt whose enqueue fell before the transcript window still delivers straight from accepted', async () => {
    const { q, clock, stateOf } = working()
    q.enqueue(W, { text: 'go on', clientId: 'a', mode: 'steer' })
    await flush()
    q.observe(W, { kind: 'user-message', textKey: textKey('go on'), ts: clock.now() + 10 })
    expect(stateOf(W, 'a')).toBe('delivered')
  })

  it('an enqueue written before the press is someone else\'s typing and moves nothing', async () => {
    const { q, clock, stateOf } = working()
    clock.t = 50_000
    q.enqueue(W, { text: 'go on', clientId: 'a', mode: 'steer' })
    await flush()
    q.observe(W, { kind: 'agent-queued', textKey: textKey('go on'), ts: 50_000 - EVIDENCE_SKEW_MS - 1 })
    expect(stateOf(W, 'a')).toBe('accepted')
  })

  it('a cleared agent queue (popAll) puts the item back to accepted; only its own prompt delivers it later', async () => {
    const { q, clock, stateOf } = working()
    q.enqueue(W, { text: 'also lint', clientId: 'a', mode: 'steer' })
    await flush()
    q.observe(W, { kind: 'agent-queued', textKey: textKey('also lint'), ts: clock.now() })
    q.observe(W, { kind: 'agent-queue-cleared', ts: clock.now() + 1 })
    expect(q.list(W)[0]).toMatchObject({ state: 'accepted', reason: AGENT_QUEUE_CLEARED, mode: 'steer' })
    q.observe(W, { kind: 'user-message', textKey: textKey('something else'), ts: clock.now() + 2 })
    expect(stateOf(W, 'a')).toBe('accepted')
    q.observe(W, { kind: 'user-message', textKey: textKey('also lint'), ts: clock.now() + 3 })
    expect(q.list(W)[0]).toMatchObject({ state: 'delivered' })
    expect(q.list(W)[0]?.reason).toBeUndefined()
  })

  it('shows mode steer on steer items only', async () => {
    const { q } = working()
    q.enqueue(W, { text: 'x', clientId: 'a', mode: 'steer' })
    q.enqueue(W, { text: 'y', clientId: 'b' })
    expect(q.list(W).map((p) => [p.clientId, p.mode])).toEqual([['a', 'steer'], ['b', undefined]])
  })
})

describe('evidence while hc has not answered', () => {
  it('an enqueue during the call makes it agent-queued; the late reply keeps that and frees the slot for the next', async () => {
    const { q, hc, clock, stateOf } = harness()
    q.enqueue(W, { text: 'one', clientId: 'a', mode: 'steer' })
    q.enqueue(W, { text: 'two', clientId: 'b', mode: 'steer' })
    q.observe(W, { kind: 'agent-queued', textKey: textKey('one'), ts: clock.now() })
    expect([stateOf(W, 'a'), stateOf(W, 'b')]).toEqual(['agent-queued', 'queued'])
    expect(hc.sends()).toHaveLength(1)
    hc.send(0).resolve()
    await flush()
    expect([stateOf(W, 'a'), stateOf(W, 'b')]).toEqual(['agent-queued', 'sending'])
    expect(hc.sends()).toHaveLength(2)
  })

  it('a late failure after the enqueue keeps agent-queued and holds nothing behind it', async () => {
    const { q, hc, clock, stateOf } = harness()
    q.enqueue(W, { text: 'one', clientId: 'a', mode: 'steer' })
    q.enqueue(W, { text: 'two', clientId: 'b', mode: 'steer' })
    q.observe(W, { kind: 'agent-queued', textKey: textKey('one'), ts: clock.now() })
    hc.send(0).reject(Object.assign(new Error('timeout'), { kind: 'timeout', uncertain: true }))
    await flush()
    expect([stateOf(W, 'a'), stateOf(W, 'b')]).toEqual(['agent-queued', 'sending'])
  })

  it('when hc never answers, the guard frees the slot of a send the transcript already proved, and the queue goes on', async () => {
    for (const proof of ['agent-queued', 'user-message'] as const) {
      const { q, hc, clock, stateOf } = harness()
      q.enqueue(W, { text: 'one', clientId: 'a', mode: 'steer' })
      q.enqueue(W, { text: 'two', clientId: 'b', mode: 'steer' })
      q.observe(W, { kind: proof, textKey: textKey('one'), ts: clock.now() })
      clock.advance(SEND_TIMEOUT_MS + GUARD_GRACE_MS)
      expect([stateOf(W, 'a'), stateOf(W, 'b')]).toEqual([proof === 'agent-queued' ? 'agent-queued' : 'delivered', 'sending'])
      expect(hc.sends().map((c) => c.params.text)).toEqual(['one', 'two'])
    }
  })

  it('an uncertain (timed out) send that shows up in the agent queue is agent-queued, and is not sent again', async () => {
    const { q, hc, clock, stateOf } = harness()
    q.enqueue(W, { text: 'one', clientId: 'a', mode: 'steer' })
    hc.send(0).reject(Object.assign(new Error('timeout'), { kind: 'timeout', uncertain: true }))
    await flush()
    expect(stateOf(W, 'a')).toBe('uncertain')
    q.observe(W, { kind: 'agent-queued', textKey: textKey('one'), ts: clock.now() })
    expect(stateOf(W, 'a')).toBe('agent-queued')
    q.enqueue(W, { text: 'one', clientId: 'a', mode: 'steer' })
    expect(hc.sends()).toHaveLength(1)
  })
})

describe('what listeners are told', () => {
  it('an auto send that waited out a working turn is broadcast as sending when the worker leaves working', async () => {
    const { q, hc, changes, setStatus } = harness()
    setStatus(W, 'working')
    q.enqueue(W, { text: 'after the turn', clientId: 'a' })
    expect(q.list(W)[0]?.state).toBe('queued')
    expect(hc.sends()).toHaveLength(0)
    setStatus(W, 'idle')
    expect(hc.sends()).toHaveLength(1)
    expect(changes.at(-1)?.pending.map((p) => p.state)).toEqual(['sending'])
  })
})

describe('cancel and interrupt around steer', () => {
  it('cancels a queued item behind the one in flight before it is typed; it is never sent', async () => {
    const { q, hc } = harness()
    q.enqueue(W, { text: 'one', clientId: 'a', mode: 'steer' })
    q.enqueue(W, { text: 'two', clientId: 'b', mode: 'steer' })
    expect(q.cancel(W, 'b')).toBe(true)
    expect(q.receipt('b')).toEqual({ clientId: 'b', state: 'refused', reason: 'cancelled' })
    hc.send(0).resolve()
    await flush()
    expect(hc.sends().map((c) => c.params.text)).toEqual(['one'])
    expect(q.enqueue(W, { text: 'two', clientId: 'b' }).state).toBe('refused') // a replay of a cancelled id sends nothing
  })

  it('refuses to cancel what was typed (sending, accepted, agent-queued, delivered) and makes no call for it', async () => {
    const { q, hc, clock, stateOf } = working()
    q.enqueue(W, { text: 'one', clientId: 'a', mode: 'steer' })
    expect(q.cancel(W, 'a')).toBe(false)
    await flush()
    expect(q.cancel(W, 'a')).toBe(false)
    q.observe(W, { kind: 'agent-queued', textKey: textKey('one'), ts: clock.now() })
    expect(q.cancel(W, 'a')).toBe(false)
    expect(stateOf(W, 'a')).toBe('agent-queued')
    expect(q.cancel('elsewhere', 'a')).toBe(false)
    expect(hc.calls.map((c) => c.method)).toEqual(['terminal.send'])
  })

  it('cancels a held item (blocked worker); a re-press of another held item sends it once', async () => {
    const { q, hc, setStatus } = harness()
    setStatus(W, 'blocked')
    q.enqueue(W, { text: 'one', clientId: 'a', mode: 'steer' })
    q.enqueue(W, { text: 'two', clientId: 'b', mode: 'steer' })
    expect(q.list(W).map((p) => p.state)).toEqual(['held', 'held'])
    expect(q.cancel(W, 'a')).toBe(true)
    setStatus(W, 'working')
    expect(hc.sends()).toHaveLength(0) // held needs a new press
    expect(q.enqueue(W, { text: 'two', clientId: 'b', mode: 'steer' }).state).toBe('sending')
    expect(q.enqueue(W, { text: 'two', clientId: 'b', mode: 'steer' }).state).toBe('sending')
    expect(hc.sends().map((c) => c.params.text)).toEqual(['two'])
  })

  it('interrupt holds what is queued, leaves agent-queued items alone, and calls only terminal.interrupt', async () => {
    const { q, hc, clock, stateOf } = working()
    q.enqueue(W, { text: 'one', clientId: 'a', mode: 'steer' })
    await flush()
    q.observe(W, { kind: 'agent-queued', textKey: textKey('one'), ts: clock.now() })
    q.enqueue(W, { text: 'later', clientId: 'b' }) // auto while working: waits in this queue
    expect(stateOf(W, 'b')).toBe('queued')
    await q.interrupt(W)
    expect([stateOf(W, 'a'), stateOf(W, 'b')]).toEqual(['agent-queued', 'held'])
    expect(q.list(W)[1]?.reason).toBe('interrupted')
    expect(hc.calls.map((c) => c.method)).toEqual(['terminal.send', 'terminal.interrupt'])
    expect(hc.calls[1]?.params).toEqual({ terminal: W })
  })

  it('dismisses an agent-queued item from the list; its id still never sends again', async () => {
    const { q, hc, clock } = working()
    q.enqueue(W, { text: 'one', clientId: 'a', mode: 'steer' })
    await flush()
    q.observe(W, { kind: 'agent-queued', textKey: textKey('one'), ts: clock.now() })
    expect(q.dismiss(W, 'a')).toBe(true)
    expect(q.list(W)).toEqual([])
    q.enqueue(W, { text: 'one', clientId: 'a', mode: 'steer' })
    expect(hc.sends()).toHaveLength(1)
  })
})

describe('never retry, with agent-queue evidence in the mix (seeded)', () => {
  const TEXTS = ['yes', 'no', 'go on']
  const ALLOWED: Record<string, readonly string[]> = {
    // the states an item may move to from each state (a re-press moves held back to queued)
    queued: ['held', 'sending', 'refused'],
    held: ['queued', 'sending', 'refused'],
    sending: ['accepted', 'agent-queued', 'delivered', 'refused', 'uncertain'],
    accepted: ['agent-queued', 'delivered'],
    'agent-queued': ['accepted', 'delivered'],
    uncertain: ['accepted', 'agent-queued', 'delivered', 'refused'],
    delivered: [],
    refused: [],
  }

  const walked = new Set<string>()
  for (const seed of [1, 2, 3, 4, 5, 6, 7, 8]) {
    it(`seed ${seed}: at most one terminal.send per clientId, one in flight, and every move is an allowed one`, async () => {
      const r = rng(seed * 7919)
      const pick = <T>(xs: readonly T[]): T => xs[Math.floor(r() * xs.length)]!
      const { q, hc, clock, status } = harness()
      hc.script = (call) => {
        if (call.method !== 'terminal.send') return { outcome: { kind: 'reply' } }
        const x = r()
        const outcome: Outcome = x < 0.5 ? { kind: 'reply' } : x < 0.65 ? { kind: 'timeout' } : x < 0.75 ? { kind: 'fail', errKind: 'blocked' }
          : x < 0.85 ? { kind: 'drop' } : { kind: 'hang' }
        return r() < 0.5 ? { outcome, delay: Math.floor(r() * 2 * SEND_TIMEOUT_MS) } : { outcome }
      }
      const last = new Map<string, string>()
      const bad: string[] = []
      q.onChange((_w, pending) => {
        for (const p of pending) {
          walked.add(`${last.get(p.clientId) ?? 'new'}>${p.state}`)
          const before = last.get(p.clientId)
          if (before !== undefined && before !== p.state && !ALLOWED[before]!.includes(p.state)) bad.push(`${p.clientId}: ${before} -> ${p.state} (${p.reason})`)
          last.set(p.clientId, p.state)
        }
      })
      // each press has its own text (`yes #3`), so a terminal.send names its clientId; evidence names a pressed text
      const ids: { clientId: string; text: string }[] = []
      const someText = () => (ids.length && r() < 0.85 ? pick(ids).text : pick(TEXTS))
      for (let step = 0; step < 300; step++) {
        const x = r()
        if (x < 0.3) {
          const clientId = `c${seed}-${ids.length}`
          const text = `${pick(TEXTS)} #${ids.length}`
          ids.push({ clientId, text })
          q.enqueue(W, { text, clientId, mode: r() < 0.7 ? 'steer' : 'auto' })
        } else if (x < 0.4 && ids.length) {
          const old = pick(ids)
          q.enqueue(W, { text: old.text, clientId: old.clientId, mode: 'steer' })
        } else if (x < 0.55) {
          q.observe(W, { kind: 'agent-queued', textKey: textKey(someText()), ts: clock.now() + 1_000 })
        } else if (x < 0.65) {
          q.observe(W, { kind: 'user-message', textKey: textKey(someText()), ts: clock.now() + 1_000 })
        } else if (x < 0.7) {
          q.observe(W, { kind: 'agent-queue-cleared', ts: clock.now() + 1_000 })
        } else if (x < 0.78) {
          status.set(W, pick(['working', 'idle', 'blocked', 'working'] as const))
          q.observe(W, { kind: 'status', status: status.get(W)! })
        } else if (x < 0.82 && ids.length) {
          q.cancel(W, pick(ids).clientId)
        } else if (x < 0.85) {
          void q.interrupt(W).catch(() => {})
        } else {
          clock.advance(Math.floor(r() * 30_000))
        }
        if (r() < 0.5) await flush()
      }
      for (let i = 0; i < 6; i++) {
        clock.advance(2 * (SEND_TIMEOUT_MS + GUARD_GRACE_MS))
        await flush()
      }
      const perText = new Map<string, number>()
      for (const c of hc.sends()) perText.set(String(c.params.text), (perText.get(String(c.params.text)) ?? 0) + 1)
      expect([...perText.entries()].filter(([, n]) => n > 1)).toEqual([])
      expect(hc.sends().length).toBeGreaterThan(5) // the run did send
      expect(hc.calls.every((c) => c.method === 'terminal.send' || c.method === 'terminal.interrupt')).toBe(true)
      expect(hc.calls.every((c) => !('force' in c.params))).toBe(true)
      // in flight from its start until hc answers or the queue's guard gives up on it (never-retry.spec's measure)
      const spans = hc.sends().map((c) => [c.start, Math.min(c.end, c.start + SEND_TIMEOUT_MS + GUARD_GRACE_MS)] as const)
      for (let i = 1; i < spans.length; i++) expect(spans[i]![0], `send ${i}`).toBeGreaterThanOrEqual(spans[i - 1]![1])
      expect(bad).toEqual([])
    })
  }

  it('the seeds walked the agent-queue paths: enqueue, clear, and delivery out of the agent queue', () => {
    expect([...walked]).toEqual(expect.arrayContaining(['accepted>agent-queued', 'agent-queued>accepted', 'agent-queued>delivered']))
  })
})
