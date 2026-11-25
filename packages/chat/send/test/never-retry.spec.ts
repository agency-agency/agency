// The never-retry property under seeded random failure injection: whatever hc does (reply, refuse by kind, time out,
// drop, hang, throw, answer late) and whatever the person and the worker do meanwhile (press, press again, cancel,
// dismiss, block, close, disconnect, interrupt, transcript echoes), there is at most one terminal.send per clientId,
// at most one in flight per worker, never force, never terminal.keys, and every state is backed by what hc said.
import { describe, expect, it } from 'vitest'
import type { ShownStatus } from '@factory-floor/chat-model/api'
import { textKey } from '@factory-floor/chat-model/decoder-base'
import { GUARD_GRACE_MS, SEND_TIMEOUT_MS } from '../src/queue.ts'
import { flush, harness, rng, type Outcome } from './helpers.ts'

const WORKERS = ['w1', 'w2', 'w3']
const STATUSES: ShownStatus[] = ['idle', 'working', 'done', 'blocked', 'unknown', 'idle', 'working']
const TEXTS = ['yes', 'no', 'go on', 'yes', 'stop @src/a.ts', 'path C:\\']

function outcomeFor(r: () => number): { outcome: Outcome; delay?: number } {
  const x = r()
  const delay = r() < 0.4 ? Math.floor(r() * 2 * (SEND_TIMEOUT_MS + GUARD_GRACE_MS)) : undefined
  const kinds = ['blocked', 'status_mismatch', 'not_found', 'finished', 'unavailable', 'cancelled', 'internal', 'io']
  let outcome: Outcome
  if (x < 0.35) outcome = { kind: 'reply' }
  else if (x < 0.55) outcome = { kind: 'fail', errKind: kinds[Math.floor(r() * kinds.length)]!, uncertain: r() < 0.2 }
  else if (x < 0.65) outcome = { kind: 'timeout' }
  else if (x < 0.75) outcome = { kind: 'drop' }
  else if (x < 0.82) outcome = { kind: 'odd' }
  else if (x < 0.95) outcome = { kind: 'hang' }
  else outcome = { kind: 'throw' }
  return delay === undefined ? { outcome } : { outcome, delay }
}

async function run(seed: number, steps: number) {
  const r = rng(seed)
  const pick = <T>(xs: readonly T[]): T => xs[Math.floor(r() * xs.length)]!
  const h = harness({ wordOf: () => pick(['idle', 'done', null, undefined, 'working']) })
  const { q, hc, clock, status } = h
  const outcomes = new Map<string, Outcome['kind']>()
  hc.script = (call) => {
    if (call.method !== 'terminal.send') return { outcome: { kind: 'reply', result: { key: 'esc', outcome: 'stopped' } } }
    const o = outcomeFor(r)
    outcomes.set(String(call.params.text), o.outcome.kind)
    return o
  }
  const ids: { worker: string; clientId: string; text: string }[] = []
  let n = 0
  for (let step = 0; step < steps; step++) {
    const x = r()
    const worker = pick(WORKERS)
    if (x < 0.3) {
      const text = `#${n} ${pick(TEXTS)}`
      const clientId = `c${seed}-${n++}`
      ids.push({ worker, clientId, text })
      q.enqueue(worker, { text, clientId, mode: r() < 0.3 ? 'steer' : 'auto' })
    } else if (x < 0.45 && ids.length) {
      const old = pick(ids) // a replay or a new press of an earlier id, possibly naming another worker
      q.enqueue(r() < 0.8 ? old.worker : worker, { text: old.text, clientId: old.clientId })
    } else if (x < 0.55) {
      status.set(worker, pick(STATUSES))
      q.observe(worker, { kind: 'status', status: status.get(worker)! })
    } else if (x < 0.6 && ids.length) {
      const old = pick(ids)
      if (r() < 0.5) q.cancel(old.worker, old.clientId)
      else q.dismiss(old.worker, old.clientId)
    } else if (x < 0.65) {
      q.connection(r() < 0.5)
    } else if (x < 0.7 && ids.length) {
      const old = pick(ids)
      q.observe(old.worker, { kind: 'user-message', textKey: textKey(old.text), ts: clock.now() + 2_000 })
    } else if (x < 0.73) {
      q.observe(worker, { kind: pick(['reconnect', 'gone'] as const) })
    } else if (x < 0.76) {
      void q.interrupt(worker).catch(() => {})
    } else {
      clock.advance(Math.floor(r() * 30_000))
    }
    if (r() < 0.5) await flush()
  }
  // let every delayed answer and every guard run out
  for (let i = 0; i < 8; i++) {
    clock.advance(2 * (SEND_TIMEOUT_MS + GUARD_GRACE_MS))
    await flush()
  }
  return { ...h, ids, outcomes }
}

describe('never retry', () => {
  it('sends each clientId at most once, under every failure injection (200 seeds)', async () => {
    let sends = 0
    for (let seed = 1; seed <= 200; seed++) {
      const { hc } = await run(seed, 120)
      const perText = new Map<string, number>()
      for (const c of hc.sends()) perText.set(String(c.params.text), (perText.get(String(c.params.text)) ?? 0) + 1)
      for (const [text, count] of perText) expect(count, `seed ${seed}: ${text}`).toBe(1)
      sends += hc.sends().length
    }
    expect(sends).toBeGreaterThan(1_000)
  }, 60_000)

  it('keeps one send in flight per worker, calls only send and interrupt, and never forces', async () => {
    for (let seed = 1; seed <= 100; seed++) {
      const { hc } = await run(seed, 120)
      // a call is in flight from its start until it is answered or the queue's guard gives up on it
      const giveUp = SEND_TIMEOUT_MS + GUARD_GRACE_MS
      for (const w of WORKERS) {
        const spans = hc.sends().filter((c) => c.params.terminal === w).map((c) => [c.start, Math.min(c.end, c.start + giveUp)] as const)
        for (let i = 1; i < spans.length; i++) expect(spans[i]![0], `seed ${seed} ${w} send ${i}`).toBeGreaterThanOrEqual(spans[i - 1]![1])
      }
      for (const c of hc.calls) expect(['terminal.send', 'terminal.interrupt']).toContain(c.method)
      for (const c of hc.sends()) {
        expect('force' in c.params).toBe(false)
        expect([undefined, 'idle']).toContain(c.params.if)
      }
    }
  }, 60_000)

  it('backs every state with what hc said: nothing sent is never accepted or uncertain, and nothing stays sending', async () => {
    for (let seed = 1; seed <= 100; seed++) {
      const { q, hc, ids, outcomes } = await run(seed, 120)
      const sent = new Set(hc.sends().map((c) => String(c.params.text)))
      for (const { worker, clientId } of ids) {
        const p = q.list(worker).find((x) => x.clientId === clientId)
        if (!p) continue
        const payloadSent = [...sent].some((t) => t.replace(/ $/, '') === p.text || t === p.text)
        if (['accepted', 'uncertain', 'delivered', 'sending'].includes(p.state)) expect(payloadSent, `seed ${seed} ${clientId} ${p.state}`).toBe(true)
        if (p.state === 'sending') {
          // only a call that still hangs (never answered) can leave an item sending after its guard ran out: none
          expect.fail(`seed ${seed}: ${clientId} still sending (${outcomes.get(p.text)})`)
        }
        if (p.state === 'accepted') expect(outcomes.get([...sent].find((t) => t.replace(/ $/, '') === p.text) ?? p.text)).toBe('reply')
      }
    }
  }, 60_000)
})
