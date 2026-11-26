// Derived from devswha/ovis@741a7f1d (MIT), server/core/outcome-delivery.test.ts
// Ported to SendQueue over a fake hc: delivery is not held up by anything else, an outcome binds to its own send by the
// send's time, and repeated texts settle in send order. The screen-preview and process cases are in NOT-PORTED.md.
import { expect, it } from 'vitest'
import { textKey } from '@factory-floor/chat-model/decoder-base'
import { EVIDENCE_SKEW_MS, SEND_TIMEOUT_MS } from '../../src/queue.ts'
import { flush, harness } from '../helpers.ts'

const W = 'delivery-fixture'
const seen = (text: string, ts: number) => ({ kind: 'user-message' as const, textKey: textKey(text), ts })

it('binds a Codex command at send time', async () => {
  const { q, hc, clock, harnesses } = harness()
  harnesses.set(W, 'codex')
  q.enqueue(W, { text: '/myext', clientId: 'a' })
  const sentAt = clock.now()
  hc.send().resolve({ turn: 1 })
  await flush()
  // an earlier run of the same command, older than the send by more than the clock skew, is not this send's outcome
  q.observe(W, seen('/myext', sentAt - EVIDENCE_SKEW_MS - 1))
  expect(q.receipt('a')?.state).toBe('accepted')
  q.observe(W, seen('/myext', sentAt + 10))
  expect(q.receipt('a')?.state).toBe('delivered')
})

it('delivers before outcome discovery can affect its deadline', () => {
  // the press dispatches at once on an idle worker: no lookup goes first, and the call gets the whole send timeout
  const { q, hc } = harness()
  expect(q.enqueue(W, { text: '/myext', clientId: 'a' }).state).toBe('sending')
  expect(hc.calls).toHaveLength(1)
  expect(hc.send().opts).toEqual({ timeoutMs: SEND_TIMEOUT_MS })
})

it('keeps repeated omp model outcomes under the original command rather than its switch alias', async () => {
  // two presses of the same text: each transcript echo settles one send, the older send first
  const { q, hc, clock, harnesses } = harness()
  harnesses.set(W, 'omp')
  q.enqueue(W, { text: '/model', clientId: 'first' })
  hc.send(0).resolve({ turn: 1 })
  await flush()
  clock.advance(1_000)
  q.enqueue(W, { text: '/model', clientId: 'second' })
  hc.send(1).resolve({ turn: 2 })
  await flush()
  q.observe(W, seen('/model', clock.now()))
  expect([q.receipt('first')?.state, q.receipt('second')?.state]).toEqual(['delivered', 'accepted'])
  q.observe(W, seen('/model', clock.now() + 5))
  expect([q.receipt('first')?.state, q.receipt('second')?.state]).toEqual(['delivered', 'delivered'])
})

it('delivers a terminal input-line command without requiring paneGet', async () => {
  const { q, hc } = harness()
  q.enqueue(W, { text: '/compact', clientId: 'a' })
  hc.send().resolve({ turn: 1 })
  await flush()
  expect(hc.calls.map((c) => c.method)).toEqual(['terminal.send'])
  expect(q.receipt('a')?.state).toBe('accepted')
})
