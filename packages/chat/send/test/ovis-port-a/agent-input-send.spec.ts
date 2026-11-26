// Derived from devswha/ovis@741a7f1d (MIT), server/core/agent-input-send.test.ts
// Ported to SendQueue over a fake hc. Ovis read the screen to find a typed draft or a dialog; hc does both checks
// itself at typing time (terminal.send waits behind a person's draft, refuses a blocked program), so each case is the
// hc outcome it stands for. The screen-reading cases are listed in NOT-PORTED.md.
import { expect, it } from 'vitest'
import { textKey } from '@factory-floor/chat-model/decoder-base'
import { SEND_TIMEOUT_MS } from '../../src/queue.ts'
import { flush, harness, hcError } from '../helpers.ts'

const W = 'w:p1'
const AGENTS = ['pi', 'codex', 'claude', 'gemini', 'omp', 'kimi']

it.each(AGENTS)('refuses an immediate send to %s over text typed in its input box, typing nothing', async (agent) => {
  // hc's terminal.send waits behind the person's draft (at most 60 s since their last key) instead of typing over it.
  // The queue keeps the one call in flight, sends nothing else into the worker meanwhile and never presses a key.
  const { q, hc, clock, harnesses } = harness()
  harnesses.set(W, agent)
  expect(q.enqueue(W, { text: 'hello', clientId: 'a' }).state).toBe('sending')
  expect(q.enqueue(W, { text: 'after', clientId: 'b' }).state).toBe('queued')
  clock.advance(60_000)
  expect(q.list(W).map((p) => p.state)).toEqual(['sending', 'queued'])
  expect(hc.sends()).toHaveLength(1)
  expect(hc.calls.some((c) => c.method === 'terminal.keys')).toBe(false)
  // the draft timeout plus slack stays inside the call's own timeout
  expect(SEND_TIMEOUT_MS).toBeGreaterThan(60_000)
  hc.send(0).resolve({ turn: 1 })
  await flush()
  expect(q.receipt('a')).toEqual({ clientId: 'a', state: 'accepted' })
  expect(hc.sends().map((c) => c.params.text)).toEqual(['hello', 'after'])
})

it.each([...AGENTS, 'an-unrecorded-agent'])('sends to %s when its box shows no typed text', async (agent) => {
  const { q, hc, harnesses } = harness()
  harnesses.set(W, agent)
  q.enqueue(W, { text: 'hello', clientId: 'a' })
  expect(hc.send().params).toMatchObject({ terminal: W, text: 'hello', caller: 'floor:chat', wait: false })
  hc.send().resolve({ turn: 3, status: 'idle', started: true })
  await flush()
  expect(q.receipt('a')?.state).toBe('accepted')
  // chat reads no screen: the only call it made is the send
  expect(hc.calls.map((c) => c.method)).toEqual(['terminal.send'])
  // and a transcript message older than the send does not settle it
  q.observe(W, { kind: 'user-message', textKey: textKey('hello'), ts: 0 })
  expect(q.receipt('a')?.state).toBe('accepted')
})

it("judges Codex's own screens and its composer on the same last read: a dialog that opens after the first read is refused", async () => {
  // The queue saw the worker idle at the press; the dialog came up before hc typed. hc checks blocked atomically at
  // typing time and refuses; nothing was typed, so the item is refused (not uncertain) and never sent again.
  const { q, hc, harnesses, stateOf } = harness()
  harnesses.set(W, 'codex')
  q.enqueue(W, { text: 'hello', clientId: 'a' })
  q.enqueue(W, { text: 'behind it', clientId: 'b' })
  hc.send(0).reject(hcError('blocked', false))
  await flush()
  expect(q.receipt('a')).toEqual({ clientId: 'a', state: 'refused', reason: 'blocked' })
  // what was queued behind it goes back to the person instead of following into the dialog
  expect(stateOf(W, 'b')).toBe('held')
  expect(q.list(W).find((p) => p.clientId === 'b')?.reason).toBe('after-refused')
  expect(hc.sends()).toHaveLength(1)
  expect(q.enqueue(W, { text: 'hello', clientId: 'a' }).state).toBe('refused')
  expect(hc.sends()).toHaveLength(1)
})
