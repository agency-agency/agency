// Derived from devswha/ovis@741a7f1d (MIT), server/core/input-receipt.test.ts
// Ported to SendQueue receipts over a fake hc: a receipt is answered only once hc answered the one terminal.send, a
// refusal carries its kind, and a request without a usable id is never sent. The pty-lane cases are in NOT-PORTED.md.
import { expect, it } from 'vitest'
import { INTERRUPT_TIMEOUT_MS } from '../../src/queue.ts'
import { flush, harness, hcError } from '../helpers.ts'

const W = 'w:p1'

it('answers queued typing with an id only once herdr typed it, and a connection that ended before its turn gets nothing typed', async () => {
  for (const disconnect of [false, true]) {
    const { q, hc } = harness()
    q.enqueue(W, { text: 'first', clientId: 'k' })
    q.enqueue(W, { text: 'echo hi', clientId: 'id-7' })
    let answered: string | undefined
    void q.settled('id-7').then((r) => (answered = r?.state))
    await flush()
    expect(answered).toBeUndefined()
    if (disconnect) q.connection(false)
    hc.send(0).resolve({ turn: 1 })
    await flush()
    if (disconnect) {
      expect(hc.sends().map((c) => c.params.text)).toEqual(['first'])
      expect(answered).toBe('held')
      expect(q.receipt('id-7')).toEqual({ clientId: 'id-7', state: 'held', reason: 'disconnected' })
    } else {
      expect(hc.sends().map((c) => c.params.text)).toEqual(['first', 'echo hi'])
      expect(answered).toBeUndefined()
      hc.send(1).resolve({ turn: 2 })
      await flush()
      expect(answered).toBe('accepted')
    }
  }
})

it('answers typing written straight to the pty at once, a refusal with its code, and an input without an id not at all', async () => {
  const { q, hc } = harness()
  q.enqueue(W, { text: 'a', clientId: 'id-1' })
  hc.send(0).resolve({ turn: 1 })
  await flush()
  expect(q.receipt('id-1')).toEqual({ clientId: 'id-1', state: 'accepted' })
  q.enqueue('w:p2', { text: 'a', clientId: 'id-2' })
  hc.send(1).reject(hcError('not_found', false))
  await flush()
  expect(q.receipt('id-2')).toEqual({ clientId: 'id-2', state: 'refused', reason: 'not_found' })
  for (const clientId of ['', undefined as unknown as string, 'x'.repeat(129), 'bad\u0007id']) {
    expect(q.enqueue(W, { text: 'b', clientId })).toMatchObject({ state: 'refused', reason: 'invalid_client_id' })
  }
  expect(hc.sends()).toHaveLength(2)
})

it('sends Stop keys to the real TUI while its ACP child stays registered', async () => {
  // Stop is terminal.interrupt (hc presses the program's own interrupt); queued messages go back to the person first
  const { q, hc, status, stateOf } = harness()
  status.set(W, 'working')
  q.enqueue(W, { text: 'later', clientId: 'a' })
  const stopped = q.interrupt(W)
  expect(stateOf(W, 'a')).toBe('held')
  const call = hc.calls.at(-1)!
  expect(call.method).toBe('terminal.interrupt')
  expect(call.params).toEqual({ terminal: W })
  expect(call.opts).toEqual({ timeoutMs: INTERRUPT_TIMEOUT_MS })
  call.resolve({ ok: true })
  await stopped
  expect(hc.calls.map((c) => c.method)).toEqual(['terminal.interrupt'])
})
