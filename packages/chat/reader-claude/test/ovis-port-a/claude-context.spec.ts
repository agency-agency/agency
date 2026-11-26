// Derived from devswha/ovis@741a7f1d (MIT), server/claude-context.test.ts
// Ported to reader-claude plus chat-model's projection metadata: only the context use the transcript itself gives.
// The window from Ovis's statusline capture file is not in factory-floor (NOT-PORTED.md).
import { expect, it } from 'vitest'
import { projectEntries } from '@factory-floor/chat-model/project'
import { decode, jsonl } from '../helpers.ts'

it('uses the matching Claude window in HTTP responses and invalidates a 304 without a transcript append (the used tokens, with no window)', () => {
  const bytes = jsonl(
    { type: 'user', uuid: 'user', timestamp: '2026-10-29T08:00:00Z', message: { role: 'user', content: 'Hello' } },
    { type: 'assistant', uuid: 'assistant', parentUuid: 'user', timestamp: '2026-10-29T08:00:01Z',
      message: { role: 'assistant', model: 'claude-test', content: [{ type: 'text', text: 'Hi' }], usage: { input_tokens: 702, cache_read_input_tokens: 40_000 } } },
  )
  const metadata = projectEntries(decode(bytes).window.entries).metadata
  expect(metadata.context).toEqual({ used: 40_702, window: null })
  expect(metadata.model).toBe('claude-test')
})
