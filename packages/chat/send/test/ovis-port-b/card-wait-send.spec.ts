// Derived from devswha/ovis@741a7f1d (MIT), server/core/card-wait-send.test.ts
// Ported to SendQueue over a fake hc. Ovis read a card off the screen; here the worker's shown status (from OSC 7501
// through chat-status) says working or blocked, and the queue holds or waits accordingly without writing to hc.
import { expect, it } from 'vitest'
import { flush, harness } from '../helpers.ts'

const W = 't1'

it("takes a message sent right after a card is answered in the terminal, the card's wait not yet ended", async () => {
  // Codex answered in its terminal works on: the message waits for its turn's end as a queued row, nothing is typed
  const { q, hc, harnesses, setStatus } = harness()
  harnesses.set(W, 'codex')
  setStatus(W, 'working')
  const p = q.enqueue(W, { text: 'next step', clientId: 'a' })
  expect(p).toMatchObject({ text: 'next step', state: 'queued' })
  expect(hc.calls).toHaveLength(0)
  setStatus(W, 'idle')
  expect(hc.sends()).toHaveLength(1)
  expect(hc.send().params).toMatchObject({ text: 'next step', if: 'idle' })
  hc.send().resolve({ turn: 2 })
  await flush()
  expect(q.receipt('a')?.state).toBe('accepted')
})

it('holds a normal Send to a Codex a herdr-core server shows blocked over its collapsed question, automatic sending off, and writes nothing to herdr', async () => {
  const { q, hc, harnesses, setStatus } = harness()
  harnesses.set(W, 'codex')
  setStatus(W, 'blocked')
  expect(q.enqueue(W, { text: 'go on', clientId: 'a' })).toMatchObject({ state: 'held', reason: 'blocked' })
  // the question answered: automatic sending stays off, the held row waits for a new press
  setStatus(W, 'working')
  setStatus(W, 'idle')
  await flush()
  expect(hc.calls).toHaveLength(0)
  expect(q.enqueue(W, { text: 'go on', clientId: 'a' }).state).toBe('sending')
  expect(hc.sends()).toHaveLength(1)
})

it("holds a normal Send made as a new connection opens, before it knows the server's features, and writes nothing to herdr", async () => {
  const { q, hc } = harness()
  q.connection(false)
  expect(q.enqueue(W, { text: 'hello', clientId: 'a' })).toMatchObject({ state: 'held', reason: 'disconnected' })
  q.connection(true)
  await flush()
  expect(hc.calls).toHaveLength(0)
  expect(q.enqueue(W, { text: 'hello', clientId: 'a' }).state).toBe('sending')
  expect(hc.sends()).toHaveLength(1)
})

it('still types a reply at once into a Codex that herdr itself calls blocked over its collapsed questions, automatic sending off: factory-floor holds it, in either mode, and never forces', async () => {
  const { q, hc, harnesses, setStatus } = harness()
  harnesses.set(W, 'codex')
  setStatus(W, 'blocked')
  expect(q.enqueue(W, { text: '1', clientId: 'a', mode: 'steer' })).toMatchObject({ state: 'held', reason: 'blocked' })
  expect(q.enqueue(W, { text: 'auto reply', clientId: 'b' })).toMatchObject({ state: 'held', reason: 'blocked' })
  await flush()
  expect(hc.calls).toHaveLength(0)
})
