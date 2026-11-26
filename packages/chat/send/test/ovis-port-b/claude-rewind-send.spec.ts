// Derived from devswha/ovis@741a7f1d (MIT), server/core/claude-rewind-send.test.ts
// Ported to SendQueue over a fake hc. Ovis found Claude Code's rewind dialog on the screen; here a dialog that waits for
// the person is the worker's blocked status, and the queue holds a send instead of typing into it.
import { expect, it } from 'vitest'
import { INTERRUPT_TIMEOUT_MS } from '../../src/queue.ts'
import { flush, harness } from '../helpers.ts'

const W = 'w:p1'
const DIALOGS = ['select-banana', 'confirm-apple-summarize-from', 'confirm-apple-summarize-up-to', 'confirm-apple-restore',
  'confirm-apple-never-mind', 'confirm-apple-restore-esc']

it("refuses a Chat send while Claude Code's rewind dialog is open, from its message list to the add-context field, typing nothing", () => {
  for (const shown of DIALOGS) {
    const { q, hc, setStatus } = harness()
    setStatus(W, 'blocked')
    expect(q.enqueue(W, { text: 'hello from chat', clientId: `c-${shown}` }), shown).toMatchObject({ state: 'held', reason: 'blocked' })
    expect(hc.calls, shown).toEqual([])
  }
})

it('sends once the rewind dialog is closed', async () => {
  const { q, hc, setStatus } = harness()
  setStatus(W, 'blocked')
  q.enqueue(W, { text: 'hello from chat', clientId: 'a' })
  setStatus(W, 'idle')
  expect(q.enqueue(W, { text: 'hello from chat', clientId: 'b' }).state).toBe('sending')
  expect(hc.sends().map((c) => c.params.text)).toEqual(['hello from chat'])
  hc.send().resolve({ turn: 4 })
  await flush()
  expect(q.receipt('b')?.state).toBe('accepted')
  // the earlier press is still held: only its own new press would send it
  expect(q.receipt('a')).toEqual({ clientId: 'a', state: 'held', reason: 'blocked' })
})

it('refuses text sent over HTTP to a Claude Code pane while its rewind dialog is open; keys still reach it', async () => {
  const { q, hc, setStatus } = harness()
  setStatus(W, 'blocked')
  expect(q.enqueue(W, { text: 'hello from chat\r', clientId: 'a' }).state).toBe('held')
  const stop = q.interrupt(W)
  expect(hc.calls.map((c) => c.method)).toEqual(['terminal.interrupt'])
  expect(hc.calls[0]?.opts).toEqual({ timeoutMs: INTERRUPT_TIMEOUT_MS })
  hc.calls[0]!.resolve({ ok: true })
  await stop
})
