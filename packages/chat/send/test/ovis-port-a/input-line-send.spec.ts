// Derived from devswha/ovis@741a7f1d (MIT), server/core/input-line-send.test.ts
// Ported to typedLineRoute and SendQueue over a fake hc. factory-floor sends every chat message with terminal.send and
// never falls back to typing it (no terminal.keys for a prompt), so the fallback cases assert the refusal instead and
// say so in their names.
import { expect, it } from 'vitest'
import { TYPED_LINE_HARD_MAX, TYPED_LINE_MAX, typedLineRoute } from '../../src/text.ts'
import { flush, harness, hcError } from '../helpers.ts'

const W = 'w:p1'

/** #1174's example: one line of 24 sentences, which typed raw reached Claude Code as only its tail */
const LONG = Array.from({ length: 24 }, (_, i) => `This is sentence number ${i + 1} of a long dictated message.`).join(' ')

const typedAnything = (calls: { method: string }[]) => calls.some((c) => c.method === 'terminal.keys')

it("sends one long input line to the pane's agent as its prompt, not typed raw", () => {
  expect(LONG.length).toBeGreaterThan(TYPED_LINE_MAX)
  expect(typedLineRoute(LONG)).toBe('prompt')
  const { q, hc } = harness()
  q.enqueue(W, { text: LONG, clientId: 'a' })
  expect(hc.sends()).toHaveLength(1)
  expect(hc.send().params.text).toBe(LONG)
  expect(typedAnything(hc.calls)).toBe(false)
})

it('still types a short input line, an answer into an open menu included', () => {
  expect(typedLineRoute('2')).toBe('typed')
  expect(typedLineRoute('x'.repeat(TYPED_LINE_MAX))).toBe('typed')
  expect(typedLineRoute('x'.repeat(TYPED_LINE_MAX + 1))).toBe('prompt')
  expect(typedLineRoute('one\ntwo')).toBe('prompt')
  expect(typedLineRoute('x'.repeat(TYPED_LINE_HARD_MAX + 1))).toBe('refused')
})

it.each([
  ['agent_not_found', 'not_found'],
  ['agent_not_ready', 'unavailable'],
  ['agent_blocked', 'blocked'],
])('types a long input line as before when herdr refuses its prompt with %s: factory-floor refuses on hc %s and types nothing', async (_ovis, kind) => {
  const { q, hc } = harness()
  q.enqueue(W, { text: LONG, clientId: 'a' })
  hc.send().reject(hcError(kind, false))
  await flush()
  expect(q.receipt('a')).toEqual({ clientId: 'a', state: 'refused', reason: kind })
  expect(hc.calls.map((c) => c.method)).toEqual(['terminal.send'])
})

it('writes and types nothing of a long input line whose sender may no longer type once herdr is reached', async () => {
  // hc's own last-moment refusal (`cancelled`, before anything is pasted) is definite: refused, nothing else sent.
  const { q, hc } = harness()
  q.enqueue(W, { text: LONG, clientId: 'a' })
  hc.send().reject(hcError('cancelled', false))
  await flush()
  expect(q.receipt('a')).toEqual({ clientId: 'a', state: 'refused', reason: 'cancelled' })
  expect(hc.sends()).toHaveLength(1)
  expect(typedAnything(hc.calls)).toBe(false)
})

it('never types a long input line after its prompt failed in a way that may have delivered it', async () => {
  const { q, hc } = harness()
  q.enqueue(W, { text: LONG, clientId: 'a' })
  hc.send().reject(hcError('timeout', true))
  await flush()
  expect(q.receipt('a')).toEqual({ clientId: 'a', state: 'uncertain', reason: 'timeout' })
  // a second press of the same message is the same send: never sent again, never typed
  expect(q.enqueue(W, { text: LONG, clientId: 'a' }).state).toBe('uncertain')
  await flush()
  expect(hc.sends()).toHaveLength(1)
  expect(typedAnything(hc.calls)).toBe(false)
})

it('sends chat text through the guarded terminal path when a custom dsh agent has no prompt adapter', async () => {
  // hc pastes for every program, so a dsh worker gets the same guarded terminal.send as any other
  const { q, hc, harnesses } = harness()
  harnesses.set(W, 'dsh')
  q.enqueue(W, { text: 'hello dsh', clientId: 'a' })
  expect(hc.send().params).toEqual({ terminal: W, text: 'hello dsh', caller: 'floor:chat', wait: false, if: 'idle' })
  hc.send().resolve({ turn: 1 })
  await flush()
  expect(q.receipt('a')?.state).toBe('accepted')
  expect(typedAnything(hc.calls)).toBe(false)
})

// Devin's folder trust is a picker: hc reports the program blocked, and a paste and Enter would pick an answer
it("refuses a chat message over Devin's folder trust and writes nothing", () => {
  const { q, hc, status, harnesses } = harness()
  harnesses.set(W, 'devin')
  status.set(W, 'blocked')
  const p = q.enqueue(W, { text: 'hello devin', clientId: 'a' })
  expect(p.state).toBe('held')
  expect(p.reason).toBe('blocked')
  expect(hc.calls).toHaveLength(0)
})

// the trust can come up between the press and the typing: hc refuses at typing time, and the queue types nothing after
it("types no chat message after a refused prompt once Devin's folder trust came up", async () => {
  const { q, hc, harnesses, stateOf } = harness()
  harnesses.set(W, 'devin')
  q.enqueue(W, { text: 'hello devin', clientId: 'a' })
  q.enqueue(W, { text: 'and then', clientId: 'b' })
  hc.send(0).reject(hcError('blocked', false))
  await flush()
  expect(q.receipt('a')).toEqual({ clientId: 'a', state: 'refused', reason: 'blocked' })
  expect(stateOf(W, 'b')).toBe('held')
  expect(hc.calls.map((c) => c.method)).toEqual(['terminal.send'])
})
