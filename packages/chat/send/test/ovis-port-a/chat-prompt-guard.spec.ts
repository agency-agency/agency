// Derived from devswha/ovis@741a7f1d (MIT), server/core/chat-prompt-guard.test.ts
// Ported to SendQueue over a fake hc. Ovis asked a guard right before writing to herdr; here the guard is twofold:
// the queue reads the worker's status fresh right before it dispatches, and hc checks `if: idle` and blocked
// atomically at typing time.
import { expect, it } from 'vitest'
import { flush, harness } from '../helpers.ts'

const W = 'chat-guard'

it("sends a chat message to the pane's agent with a guard asked right before herdr is written to", () => {
  const { q, hc, harnesses } = harness()
  harnesses.set(W, 'pi')
  q.enqueue(W, { text: 'hello', clientId: 'a' })
  expect(hc.sends()).toHaveLength(1)
  expect(hc.send().params).toEqual({ terminal: W, text: 'hello', caller: 'floor:chat', wait: false, if: 'idle' })
  expect('force' in hc.send().params).toBe(false)
})

it('writes and types nothing of a chat message whose sender may no longer type once herdr is reached', async () => {
  // queued behind a send in flight; by the time its turn comes the worker is blocked: it is held, never written
  const { q, hc, status, stateOf } = harness()
  q.enqueue(W, { text: 'first', clientId: 'a' })
  q.enqueue(W, { text: 'hello', clientId: 'b' })
  status.set(W, 'blocked')
  hc.send(0).resolve({ turn: 1 })
  await flush()
  expect(stateOf(W, 'b')).toBe('held')
  expect(q.list(W).find((p) => p.clientId === 'b')?.reason).toBe('blocked')
  expect(hc.sends().map((c) => c.params.text)).toEqual(['first'])
  expect(hc.calls.some((c) => c.method === 'terminal.keys')).toBe(false)
  // the worker coming back proves nothing: the held item waits for a new press
  status.set(W, 'idle')
  q.observe(W, { kind: 'status', status: 'idle' })
  await flush()
  expect(hc.sends()).toHaveLength(1)
  expect(q.enqueue(W, { text: 'hello', clientId: 'b' }).state).toBe('sending')
  expect(hc.sends()).toHaveLength(2)
})
