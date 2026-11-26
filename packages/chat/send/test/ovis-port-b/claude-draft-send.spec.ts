// Derived from devswha/ovis@741a7f1d (MIT), server/core/claude-draft-send.test.ts
// Ovis named a person's draft and cleared it with keys on confirmation. hc keeps a person's draft itself: it pastes a
// send only after they sent or cleared it. So the one ported case asserts factory-floor never clears a draft.
import { expect, it } from 'vitest'
import { flush, harness } from '../helpers.ts'

const W = 'claude:p1'

it('Send it clears the still-present named draft once then prompts once: factory-floor never clears a draft, it sends once and hc waits behind the draft', async () => {
  const { q, hc, clock } = harness()
  q.enqueue(W, { text: 'named draft', clientId: 'a' })
  clock.advance(30_000)
  hc.send().resolve({ turn: 1 })
  await flush()
  expect(hc.calls.map((c) => c.method)).toEqual(['terminal.send'])
  expect(hc.send().params).toEqual({ terminal: W, text: 'named draft', caller: 'floor:chat', wait: false, if: 'idle' })
  expect(q.receipt('a')?.state).toBe('accepted')
})
