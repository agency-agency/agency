// usageOfChanges / usageOfEvents (N4): the tokens a transcript's settled model responses used, as the floor charges a
// workflow node's budget. Hand-made journal changes; the Claude transcript fixture is reader-claude's usage.spec.ts.
import { describe, expect, it } from 'vitest'
import type { JournalChange, JournalEntry, JournalEvent } from '../src/journal-contract.ts'
import { usageOfChanges, usageOfEvents } from '../src/usage.ts'

let seq = 0
function message(id: string, usage?: { [key: string]: number }): JournalEvent<'assistant/message'> {
  return {
    type: 'assistant/message', seq: seq++, time: 0, id: `${id}:assistant/message`, stream: 'claude:s',
    data: { turn: 1, step: 1, messageId: id, content: [], ...usage ? { usage } : {} },
  }
}
const entry = (event: JournalEvent): JournalEntry => ({ type: 'event', event })
const settle = (event: JournalEvent<'assistant/message'>): JournalChange => ({ kind: 'settle-assistant', attemptId: event.data.messageId, entry: { type: 'event', event } })

describe('the usage of a transcript\'s model responses', () => {
  it('sums every settled response, Claude\'s cache buckets included', () => {
    const changes = [
      settle(message('m1', { input_tokens: 3, output_tokens: 120, cache_read_input_tokens: 10, cache_creation_input_tokens: 500 })),
      settle(message('m2', { input_tokens: 1, output_tokens: 30, cache_read_input_tokens: 600, cache_creation_input_tokens: 0 })),
    ]
    expect(usageOfChanges(changes)).toEqual({ inputTokens: 4, outputTokens: 150, cacheReadTokens: 610, cacheWriteTokens: 500 })
  })

  it('counts a response once, however many changes list it, and keeps what a /clear re-lists', () => {
    const m1 = message('m1', { input_tokens: 2, output_tokens: 40 })
    const m2 = message('m2', { input_tokens: 2, output_tokens: 7 })
    const changes: JournalChange[] = [
      settle(m1),
      { kind: 'append', entries: [entry(m1)] },
      // a /clear: the history starts over with no entries; the tokens already spent stay spent
      { kind: 'replace', entries: [] },
      settle(m2),
      { kind: 'replace', entries: [entry(m2)] },
    ]
    expect(usageOfChanges(changes)).toEqual({ inputTokens: 4, outputTokens: 47 })
  })

  it('reads the floor\'s camel case and the OpenAI-style names, and keeps a cache bucket only when every response has it', () => {
    expect(usageOfEvents([message('a', { inputTokens: 5, outputTokens: 9, cacheReadTokens: 1 }), message('b', { prompt_tokens: 2, completion_tokens: 3 })]))
      .toEqual({ inputTokens: 7, outputTokens: 12 })
  })

  it('leaves out a response with no output count, and is undefined when none has one', () => {
    expect(usageOfEvents([message('a'), message('b', { input_tokens: 4 })])).toBeUndefined()
    expect(usageOfEvents([message('a', { input_tokens: 4 }), message('b', { input_tokens: 1, output_tokens: 2 })])).toEqual({ inputTokens: 1, outputTokens: 2 })
    expect(usageOfChanges([])).toBeUndefined()
  })

  it('refuses counts that are not finite and at least 0', () => {
    expect(usageOfEvents([message('a', { input_tokens: 1, output_tokens: -3 }), message('b', { input_tokens: 1, output_tokens: Number.NaN })])).toBeUndefined()
  })
})
