// SendQueue behaviour: the call it makes, FIFO, outcomes, refusals, holds, cancel, evidence and the never-retry rule.
import { describe, expect, it } from 'vitest'
import { textKey } from '@factory-floor/chat-model/decoder-base'
import {
  DEFINITE_KINDS, GUARD_GRACE_MS, INTERRUPT_TIMEOUT_MS, SEND_TIMEOUT_MS, SETTLED_KEEP, classify,
} from '../src/queue.ts'
import { flush, harness, hcError } from './helpers.ts'

const W = 'cc2'
const seen = (text: string, ts: number) => ({ kind: 'user-message' as const, textKey: textKey(text), ts })

describe('the call', () => {
  it('is one terminal.send with the terminal, the text, caller floor:chat, wait false, if idle and a 75 s timeout', () => {
    const { q, hc } = harness()
    const p = q.enqueue(W, { text: 'hello', clientId: 'a' })
    expect(p.state).toBe('sending')
    expect(hc.calls).toHaveLength(1)
    expect(hc.send().method).toBe('terminal.send')
    expect(hc.send().params).toEqual({ terminal: W, text: 'hello', caller: 'floor:chat', wait: false, if: 'idle' })
    expect(hc.send().opts).toEqual({ timeoutMs: SEND_TIMEOUT_MS })
  })

  it('has no if in mode steer, and never force', () => {
    const { q, hc } = harness()
    q.enqueue(W, { text: 'go left', clientId: 'a', mode: 'steer' })
    expect(hc.send().params).toEqual({ terminal: W, text: 'go left', caller: 'floor:chat', wait: false })
    expect('force' in hc.send().params).toBe(false)
  })

  it('names the terminal through terminalOf and uses the given caller', () => {
    const { q, hc } = harness({ terminalOf: (w) => (w === W ? 't7' : w), caller: 'ff:test' })
    q.enqueue(W, { text: 'x', clientId: 'a' })
    expect(hc.send().params).toMatchObject({ terminal: 't7', caller: 'ff:test' })
  })

  it('sends the payload with the harness closing space, and shows the text without it', () => {
    const { q, hc, harnesses } = harness()
    harnesses.set(W, 'claude')
    const p = q.enqueue(W, { text: 'read @src/a.ts\n', clientId: 'a' })
    expect(hc.send().params.text).toBe('read @src/a.ts ')
    expect(p.text).toBe('read @src/a.ts')
  })

  it('drops if idle in mode auto when wordOf says done or never reported, and keeps it otherwise', () => {
    const words = new Map<string, string | null | undefined>([['d', 'done'], ['n', null], ['i', 'idle'], ['e', 'error']])
    const { q, hc } = harness({ wordOf: (w) => words.get(w) })
    for (const w of ['d', 'n', 'i', 'e', 'u']) q.enqueue(w, { text: 'x', clientId: `c-${w}` })
    const ifOf = (w: string) => hc.sends().find((c) => c.params.terminal === w)?.params.if
    expect([ifOf('d'), ifOf('n'), ifOf('i'), ifOf('e'), ifOf('u')]).toEqual([undefined, undefined, 'idle', 'idle', 'idle'])
  })
})

describe('order', () => {
  it('keeps one send in flight per worker and sends in press order', async () => {
    const { q, hc } = harness()
    q.enqueue(W, { text: 'one', clientId: 'a' })
    q.enqueue(W, { text: 'two', clientId: 'b' })
    q.enqueue(W, { text: 'three', clientId: 'c' })
    expect(hc.sends()).toHaveLength(1)
    expect(q.list(W).map((p) => p.state)).toEqual(['sending', 'queued', 'queued'])
    hc.send(0).resolve({ turn: 1 })
    await flush()
    expect(hc.sends()).toHaveLength(2)
    hc.send(1).resolve({ turn: 2 })
    await flush()
    expect(hc.sends().map((c) => c.params.text)).toEqual(['one', 'two', 'three'])
    expect(hc.maxInFlight.get(W)).toBe(1)
  })

  it('runs workers side by side', () => {
    const { q, hc } = harness()
    q.enqueue('w1', { text: 'x', clientId: 'a' })
    q.enqueue('w2', { text: 'y', clientId: 'b' })
    expect(hc.sends().map((c) => c.params.terminal)).toEqual(['w1', 'w2'])
  })

  it('waits out a working turn in mode auto, and sends when the worker leaves working', async () => {
    const { q, hc, setStatus, status } = harness()
    status.set(W, 'working')
    expect(q.enqueue(W, { text: 'next', clientId: 'a' }).state).toBe('queued')
    expect(hc.sends()).toHaveLength(0)
    setStatus(W, 'done')
    expect(hc.sends()).toHaveLength(1)
  })

  it('sends at once in mode steer while the worker is working', () => {
    const { q, hc, status } = harness()
    status.set(W, 'working')
    expect(q.enqueue(W, { text: 'stop that', clientId: 'a', mode: 'steer' }).state).toBe('sending')
    expect(hc.sends()).toHaveLength(1)
  })
})

describe('outcomes', () => {
  it('records accepted on a reply and nothing more', async () => {
    const { q, hc, stateOf, setStatus } = harness()
    q.enqueue(W, { text: 'x', clientId: 'a' })
    hc.send().resolve({ turn: 3, started: true })
    await flush()
    expect(stateOf(W, 'a')).toBe('accepted')
    // a status change or a timer proves nothing
    setStatus(W, 'working')
    setStatus(W, 'done')
    expect(stateOf(W, 'a')).toBe('accepted')
  })

  it.each([...DEFINITE_KINDS])('refuses on the definite kind %s, with the kind as reason', async (kind) => {
    const { q, hc } = harness()
    q.enqueue(W, { text: 'x', clientId: 'a' })
    hc.send().reject(hcError(kind, false))
    await flush()
    expect(q.list(W)).toEqual([expect.objectContaining({ clientId: 'a', state: 'refused', reason: kind })])
    expect(hc.sends()).toHaveLength(1)
  })

  it('reads a timeout as uncertain and never sends it again', async () => {
    const { q, hc, clock } = harness()
    q.enqueue(W, { text: 'x', clientId: 'a' })
    hc.send().reject(hcError('timeout', true))
    await flush()
    expect(q.list(W)[0]).toMatchObject({ state: 'uncertain', reason: 'timeout' })
    clock.advance(10 * SEND_TIMEOUT_MS)
    q.enqueue(W, { text: 'x', clientId: 'a' })
    q.connection(false)
    q.connection(true)
    await flush()
    expect(hc.sends()).toHaveLength(1)
  })

  it('reads a connection lost after the write as uncertain', async () => {
    const { q, hc } = harness()
    q.enqueue(W, { text: 'x', clientId: 'a' })
    hc.send().reject(hcError('disconnected', true))
    await flush()
    expect(q.list(W)[0]).toMatchObject({ state: 'uncertain', reason: 'disconnected' })
  })

  it('reads anything unclear as uncertain: no kind, an unknown kind, a definite kind marked uncertain, a throw', async () => {
    const { q, hc } = harness()
    const errs = [new Error('socket hang up'), hcError('internal', false), hcError('blocked', true), { kind: 'blocked' }]
    errs.forEach((_, n) => q.enqueue(`w${n}`, { text: 'x', clientId: `c${n}` }))
    errs.forEach((e, n) => hc.send(n).reject(e))
    await flush()
    expect(errs.map((_, n) => q.list(`w${n}`)[0]?.state)).toEqual(['uncertain', 'uncertain', 'uncertain', 'uncertain'])
    expect(classify(hcError('blocked', false))).toEqual({ definite: true, kind: 'blocked' })
    expect(classify(hcError('no_core', false))).toEqual({ definite: true, kind: 'no_core' })
    expect(classify(hcError('closed', true))).toEqual({ definite: false, kind: 'closed' })
    expect(classify(hcError('timeout', false))).toEqual({ definite: false, kind: 'timeout' })
    expect(classify(null)).toEqual({ definite: false })
  })

  it('reads a synchronous throw from the hc client as uncertain', async () => {
    const { q, hc } = harness()
    hc.script = () => ({ outcome: { kind: 'throw' } })
    q.enqueue(W, { text: 'x', clientId: 'a' })
    await flush()
    expect(q.list(W)[0]?.state).toBe('uncertain')
    expect(hc.sends()).toHaveLength(1)
  })

  it('gives up on a call that never answers: uncertain after its timeout and grace, then a late reply makes it accepted', async () => {
    const { q, hc, clock } = harness()
    q.enqueue(W, { text: 'x', clientId: 'a' })
    q.enqueue(W, { text: 'y', clientId: 'b' })
    clock.advance(SEND_TIMEOUT_MS + GUARD_GRACE_MS - 1)
    expect(q.list(W)[0]?.state).toBe('sending')
    clock.advance(1)
    expect(q.list(W).map((p) => [p.state, p.reason])).toEqual([['uncertain', 'timeout'], ['held', 'after-uncertain']])
    hc.send().resolve({ turn: 1 })
    await flush()
    expect(q.list(W)[0]?.state).toBe('accepted')
    expect(hc.sends()).toHaveLength(1)
  })

  it('lets a late definite refusal settle a send the guard gave up on', async () => {
    const { q, hc, clock } = harness()
    q.enqueue(W, { text: 'x', clientId: 'a' })
    clock.advance(SEND_TIMEOUT_MS + GUARD_GRACE_MS)
    hc.send().reject(hcError('blocked', false))
    await flush()
    expect(q.list(W)[0]).toMatchObject({ state: 'refused', reason: 'blocked' })
  })

  it('gives what was queued behind a refused or uncertain send back to the person', async () => {
    const { q, hc } = harness()
    q.enqueue(W, { text: 'one', clientId: 'a' })
    q.enqueue(W, { text: 'two', clientId: 'b' })
    hc.send().reject(hcError('status_mismatch', false))
    await flush()
    expect(q.list(W).map((p) => [p.state, p.reason])).toEqual([['refused', 'status_mismatch'], ['held', 'after-refused']])
    expect(hc.sends()).toHaveLength(1)
  })
})

describe('holds', () => {
  it('holds a press while the worker is blocked, and sends nothing', () => {
    const { q, hc, status } = harness()
    status.set(W, 'blocked')
    expect(q.enqueue(W, { text: 'x', clientId: 'a' })).toMatchObject({ state: 'held', reason: 'blocked' })
    expect(hc.sends()).toHaveLength(0)
  })

  it('holds queued items when the worker becomes blocked, and leaves the one in flight alone', async () => {
    const { q, hc, setStatus } = harness()
    q.enqueue(W, { text: 'one', clientId: 'a' })
    q.enqueue(W, { text: 'two', clientId: 'b' })
    setStatus(W, 'blocked')
    expect(q.list(W).map((p) => p.state)).toEqual(['sending', 'held'])
    hc.send().resolve({})
    await flush()
    expect(q.list(W).map((p) => p.state)).toEqual(['accepted', 'held'])
    expect(hc.sends()).toHaveLength(1)
  })

  it('does not send held items when the worker leaves blocked: they need a new press', async () => {
    const { q, hc, setStatus } = harness()
    setStatus(W, 'blocked')
    q.enqueue(W, { text: 'x', clientId: 'a' })
    setStatus(W, 'idle')
    await flush()
    expect(hc.sends()).toHaveLength(0)
    expect(q.list(W)[0]?.state).toBe('held')
  })

  it('sends a held item once on a new press of the same clientId, behind what was pressed since', async () => {
    const { q, hc, setStatus, clock } = harness()
    setStatus(W, 'blocked')
    q.enqueue(W, { text: 'old', clientId: 'a' })
    setStatus(W, 'working')
    q.enqueue(W, { text: 'new', clientId: 'b' })
    clock.advance(5)
    expect(q.enqueue(W, { text: 'ignored', clientId: 'a' })).toMatchObject({ state: 'queued', text: 'old', at: clock.now() })
    expect(q.list(W).map((p) => p.clientId)).toEqual(['b', 'a'])
    setStatus(W, 'idle')
    hc.send().resolve({})
    await flush()
    expect(hc.sends().map((c) => c.params.text)).toEqual(['new', 'old'])
  })

  it('holds everything queued while hc is disconnected, and sends nothing when it comes back', async () => {
    const { q, hc, status } = harness()
    status.set(W, 'working')
    q.enqueue(W, { text: 'one', clientId: 'a' })
    q.connection(false)
    expect(q.enqueue(W, { text: 'two', clientId: 'b' })).toMatchObject({ state: 'held', reason: 'disconnected' })
    q.connection(true)
    status.set(W, 'idle')
    q.observe(W, { kind: 'status', status: 'idle' })
    await flush()
    expect(hc.sends()).toHaveLength(0)
    expect(q.list(W).map((p) => [p.state, p.reason])).toEqual([['held', 'disconnected'], ['held', 'disconnected']])
    q.enqueue(W, { text: 'one', clientId: 'a' })
    expect(hc.sends()).toHaveLength(1)
  })

  it('holds queued items when the worker terminal is reattached', () => {
    const { q, status } = harness()
    status.set(W, 'working')
    q.enqueue(W, { text: 'x', clientId: 'a' })
    q.observe(W, { kind: 'reconnect' })
    expect(q.list(W)[0]).toMatchObject({ state: 'held', reason: 'reconnect' })
  })

  it('refuses unsent items when the worker closes or goes away, and keeps the ones that may have been sent', async () => {
    const { q, hc, setStatus, status } = harness()
    q.enqueue(W, { text: 'one', clientId: 'a' })
    q.enqueue(W, { text: 'two', clientId: 'b' })
    setStatus(W, 'blocked')
    setStatus(W, 'closed')
    expect(q.list(W).map((p) => [p.state, p.reason])).toEqual([['sending', undefined], ['refused', 'finished']])
    expect(q.enqueue(W, { text: 'three', clientId: 'c' })).toMatchObject({ state: 'refused', reason: 'finished' })
    hc.send().resolve({})
    await flush()
    status.set('w2', 'working')
    q.enqueue('w2', { text: 'x', clientId: 'd' })
    q.observe('w2', { kind: 'gone' })
    expect(q.list('w2')[0]).toMatchObject({ state: 'refused', reason: 'gone' })
    expect(q.list(W)[0]?.state).toBe('accepted')
    expect(hc.sends()).toHaveLength(1)
  })
})

describe('cancel, dismiss and replays', () => {
  it('cancels only items that were never sent, and a replay of a cancelled id sends nothing', async () => {
    const { q, hc, status } = harness()
    q.enqueue(W, { text: 'one', clientId: 'a' })
    q.enqueue(W, { text: 'two', clientId: 'b' })
    status.set('w2', 'blocked')
    q.enqueue('w2', { text: 'x', clientId: 'h' })
    expect(q.cancel(W, 'a')).toBe(false) // in flight
    expect(q.cancel(W, 'b')).toBe(true)
    expect(q.cancel('w2', 'h')).toBe(true)
    expect(q.cancel(W, 'nope')).toBe(false)
    expect(q.list(W).map((p) => p.clientId)).toEqual(['a'])
    expect(q.enqueue(W, { text: 'two', clientId: 'b' })).toMatchObject({ state: 'refused', reason: 'cancelled' })
    hc.send().resolve({})
    await flush()
    expect(q.cancel(W, 'a')).toBe(false) // accepted
    expect(hc.sends()).toHaveLength(1)
  })

  it('answers a replay of the same clientId with the item as it stands, in every state, without a second send', async () => {
    const { q, hc } = harness()
    const states: string[] = []
    q.enqueue(W, { text: 'x', clientId: 'a' })
    states.push(q.enqueue(W, { text: 'x', clientId: 'a' }).state)
    hc.send().resolve({})
    await flush()
    states.push(q.enqueue(W, { text: 'x', clientId: 'a' }).state)
    q.enqueue('w2', { text: 'y', clientId: 'b' })
    hc.send().reject(hcError('timeout', true))
    await flush()
    states.push(q.enqueue('w2', { text: 'y', clientId: 'b' }).state)
    q.enqueue('w3', { text: 'z', clientId: 'c' })
    hc.send().reject(hcError('not_found', false))
    await flush()
    states.push(q.enqueue('w3', { text: 'z', clientId: 'c' }).state)
    expect(states).toEqual(['sending', 'accepted', 'uncertain', 'refused'])
    expect(hc.sends()).toHaveLength(3)
  })

  it('dismisses settled and waiting items but not one in flight, and remembers their ids', async () => {
    const { q, hc } = harness()
    q.enqueue(W, { text: 'x', clientId: 'a' })
    expect(q.dismiss(W, 'a')).toBe(false)
    hc.send().resolve({})
    await flush()
    expect(q.dismiss(W, 'a')).toBe(true)
    expect(q.list(W)).toEqual([])
    expect(q.enqueue(W, { text: 'x', clientId: 'a' }).state).toBe('accepted')
    expect(hc.sends()).toHaveLength(1)
  })

  it('keeps a bounded list, and an id that left it is still never sent again', async () => {
    const { q, hc } = harness()
    hc.script = () => ({ outcome: { kind: 'fail', errKind: 'unavailable' } })
    for (let i = 0; i < SETTLED_KEEP + 5; i++) {
      q.enqueue(W, { text: `m${i}`, clientId: `id${i}` })
      await flush()
    }
    expect(q.list(W)).toHaveLength(SETTLED_KEEP)
    expect(q.list(W)[0]?.clientId).toBe('id5')
    expect(q.enqueue(W, { text: 'm0', clientId: 'id0' })).toMatchObject({ state: 'refused', reason: 'unavailable' })
    expect(hc.sends()).toHaveLength(SETTLED_KEEP + 5)
  })
})

describe('evidence', () => {
  it('marks a send delivered when the transcript shows its text after it was sent', async () => {
    const { q, hc, clock } = harness()
    q.enqueue(W, { text: 'build it\n', clientId: 'a' })
    hc.send().resolve({})
    await flush()
    q.observe(W, seen('build  it', clock.now() + 3_000))
    expect(q.list(W)[0]?.state).toBe('delivered')
  })

  it('does not take a message from before the send as its evidence', async () => {
    const { q, hc, clock } = harness()
    q.enqueue(W, { text: 'again', clientId: 'a' })
    hc.send().resolve({})
    await flush()
    q.observe(W, seen('again', clock.now() - 60_000))
    q.observe(W, seen('something else', clock.now() + 1))
    expect(q.list(W)[0]?.state).toBe('accepted')
  })

  it('settles duplicate texts in send order, one message each', async () => {
    const { q, hc, clock } = harness()
    for (const id of ['a', 'b']) {
      q.enqueue(W, { text: 'yes', clientId: id })
      hc.send().resolve({})
      await flush()
      clock.advance(10)
    }
    q.observe(W, seen('yes', clock.now()))
    expect(q.list(W).map((p) => p.state)).toEqual(['delivered', 'accepted'])
    q.observe(W, seen('yes', clock.now()))
    q.observe(W, seen('yes', clock.now()))
    expect(q.list(W).map((p) => p.state)).toEqual(['delivered', 'delivered'])
  })

  it('resolves an uncertain send by evidence only', async () => {
    const { q, hc, clock } = harness()
    q.enqueue(W, { text: 'maybe', clientId: 'a' })
    hc.send().reject(hcError('timeout', true))
    await flush()
    q.observe(W, seen('maybe', clock.now() + 70_000))
    expect(q.list(W)[0]).toEqual(expect.objectContaining({ state: 'delivered' }))
    expect(q.list(W)[0]?.reason).toBeUndefined()
  })

  it('takes evidence that arrives before the reply, keeps it delivered, and still waits for the reply to send the next', async () => {
    const { q, hc, clock } = harness()
    q.enqueue(W, { text: 'one', clientId: 'a' })
    q.enqueue(W, { text: 'two', clientId: 'b' })
    q.observe(W, seen('one', clock.now() + 900))
    expect(q.list(W).map((p) => p.state)).toEqual(['delivered', 'queued'])
    expect(hc.sends()).toHaveLength(1)
    hc.send().reject(hcError('timeout', true))
    await flush()
    expect(q.list(W).map((p) => p.state)).toEqual(['delivered', 'sending'])
  })

  it('matches by correlation id alone when the harness echoes one', async () => {
    const { q, hc, clock } = harness()
    q.enqueue(W, { text: 'same', clientId: 'a' })
    hc.send().resolve({})
    await flush()
    q.enqueue(W, { text: 'same', clientId: 'b' })
    hc.send().resolve({})
    await flush()
    q.observe(W, { kind: 'user-message', textKey: textKey('same'), ts: clock.now(), correlation: 'b' })
    q.observe(W, { kind: 'user-message', textKey: textKey('same'), ts: clock.now(), correlation: 'zzz' })
    expect(q.list(W).map((p) => p.state)).toEqual(['accepted', 'delivered'])
  })
})

describe('the rest of the surface', () => {
  it('interrupts through terminal.interrupt, holds what is queued first, and never presses keys', async () => {
    const { q, hc, status } = harness({ terminalOf: () => 't3' })
    status.set(W, 'working')
    q.enqueue(W, { text: 'later', clientId: 'a' })
    const done = q.interrupt(W)
    expect(q.list(W)[0]).toMatchObject({ state: 'held', reason: 'interrupted' })
    const call = hc.calls.at(-1)!
    expect([call.method, call.params, call.opts]).toEqual(['terminal.interrupt', { terminal: 't3' }, { timeoutMs: INTERRUPT_TIMEOUT_MS }])
    call.resolve({ key: 'esc', outcome: 'stopped' })
    await expect(done).resolves.toEqual({ key: 'esc', outcome: 'stopped' })
    expect(hc.calls.map((c) => c.method)).not.toContain('terminal.keys')
  })

  it('tells listeners the worker and its whole list on each change, and survives a listener that throws', async () => {
    const { q, hc, changes } = harness()
    q.onChange(() => {
      throw new Error('bad listener')
    })
    q.enqueue(W, { text: 'x', clientId: 'a' })
    hc.send().resolve({})
    await flush()
    expect(changes.map((c) => [c.worker, c.pending.map((p) => p.state).join()])).toEqual([[W, 'sending'], [W, 'accepted']])
  })

  it('resolves settled() once the item leaves queued and sending', async () => {
    const { q, hc, status } = harness()
    status.set(W, 'working')
    q.enqueue(W, { text: 'x', clientId: 'a' })
    const s = q.settled('a')
    status.set(W, 'idle')
    q.observe(W, { kind: 'status', status: 'idle' })
    hc.send().reject(hcError('blocked', false))
    await expect(s).resolves.toEqual({ clientId: 'a', state: 'refused', reason: 'blocked' })
    expect(q.receipt('a')).toEqual({ clientId: 'a', state: 'refused', reason: 'blocked' })
    await expect(q.settled('none')).resolves.toBeUndefined()
  })

  it('refuses before sending: a message over the limit, an empty one, a bad client id', () => {
    const { q, hc } = harness()
    expect(q.enqueue(W, { text: 'x'.repeat(20_001), clientId: 'a' })).toMatchObject({ state: 'refused', reason: 'prompt_refused' })
    expect(q.enqueue(W, { text: '  \n', clientId: 'b' })).toMatchObject({ state: 'refused', reason: 'prompt_refused' })
    expect(q.enqueue(W, { text: 'ok', clientId: '' })).toMatchObject({ state: 'refused', reason: 'invalid_client_id' })
    expect(q.enqueue(W, { text: 'ok', clientId: 'x'.repeat(129) }).reason).toBe('invalid_client_id')
    expect(q.enqueue(W, { text: 42 as unknown as string, clientId: 'c' }).reason).toBe('prompt_refused')
    expect(hc.sends()).toHaveLength(0)
  })
})
