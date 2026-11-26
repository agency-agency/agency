// Derived from devswha/ovis@741a7f1d (MIT), server/core/codex-data-send.test.ts
// Ovis sent Codex's bare /plan through the Codex app-server it ran; factory-floor has no such data route, so a slash
// command is a chat message like any other: one terminal.send, never retried, never typed as keys.
import { expect, it } from 'vitest'
import { flush, harness, hcError } from '../helpers.ts'

const W = 't1'

it('sends /plan where herdr reports no session for the pane, as herdr-core does', async () => {
  const { q, hc, harnesses } = harness()
  harnesses.set(W, 'codex')
  q.enqueue(W, { text: '/plan', clientId: 'a' })
  expect(hc.calls.map((c) => c.method)).toEqual(['terminal.send'])
  expect(hc.send().params).toMatchObject({ terminal: W, text: '/plan', caller: 'floor:chat' })
  hc.send().resolve({ turn: 1 })
  await flush()
  expect(q.receipt('a')?.state).toBe('accepted')
})

it('never types a /plan the server may have taken without answering', async () => {
  const { q, hc, harnesses, clock } = harness()
  harnesses.set(W, 'codex')
  q.enqueue(W, { text: '/plan', clientId: 'a' })
  hc.send().reject(hcError('timeout', true))
  await flush()
  expect(q.receipt('a')).toEqual({ clientId: 'a', state: 'uncertain', reason: 'timeout' })
  clock.advance(120_000)
  q.enqueue(W, { text: '/plan', clientId: 'a' })
  await flush()
  expect(hc.calls.map((c) => c.method)).toEqual(['terminal.send'])
})
