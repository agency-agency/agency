// The usage of a Claude floor worker's transcript (N4), on the fixture in the shapes and with the token counts of a real
// haiku worker (fixtures/README.md): what the floor charges a workflow node's budget once the worker's turn has ended, and
// what it would read at the instant of the report, before the closing response is written.
import { describe, expect, it } from 'vitest'
import { transcriptUsage, usageOfChanges } from '@factory-floor/chat-model/usage'
import { ClaudeJsonlDecoder } from '../src/decoder.ts'
import { createClaudeReader } from '../src/index.ts'
import { fixture, rng, STREAM } from './helpers.ts'

const FILE = 'claude-floor-worker-2.1.331.jsonl'
const WHOLE = { inputTokens: 8, outputTokens: 145 + 91 + 98 + 70, cacheReadTokens: 28322 + 45878 + 46265 + 46757, cacheWriteTokens: 17556 + 387 + 492 + 146 }
const lines = (bytes: Buffer) => bytes.toString('utf8').split('\n').filter(line => line !== '')

describe('the usage of a Claude floor worker\'s transcript', () => {
  it('sums the four responses of the recorded turn: 404 output tokens', () => {
    expect(transcriptUsage(new ClaudeJsonlDecoder(STREAM), fixture(FILE))).toEqual(WHOLE)
  })

  it('reads 334 of them at the report\'s instant (the closing response is missing), which is why the floor waits for the worker to end', () => {
    const all = lines(fixture(FILE))
    // the report's own tool call, by its tool_use name (the ToolSearch call before it names the tool in its query)
    const report = all.findIndex(line => /"name":\s*"mcp__orchestrator__orchestrator_report"/.test(line))
    expect(all[report]).toContain('"msg-3"')
    // The report's tool call ends the Ticket before its result is written. An at-once read calls the decoder's finish(),
    // which settles the report's own open response, so only the closing response (msg-4, not written yet) is missing.
    // (The live tail reader, with no finish(), reads 236 there: the report's response is still open.)
    const cut = Buffer.from(`${all.slice(0, report + 1).join('\n')}\n`)
    expect(transcriptUsage(new ClaudeJsonlDecoder(STREAM), cut)).toEqual({
      inputTokens: 6, outputTokens: 145 + 91 + 98, cacheReadTokens: 28322 + 45878 + 46265, cacheWriteTokens: 17556 + 387 + 492,
    })
    // Its tool result adds nothing: the closing response is what is missing.
    const answered = Buffer.from(`${all.slice(0, report + 2).join('\n')}\n`)
    expect(transcriptUsage(new ClaudeJsonlDecoder(STREAM), answered)?.outputTokens).toBe(145 + 91 + 98)
    const next = all.findIndex(line => line.includes('"msg-4"'))
    expect(transcriptUsage(new ClaudeJsonlDecoder(STREAM), Buffer.from(`${all.slice(0, next + 1).join('\n')}\n`))).toEqual(WHOLE)
  })

  it('is the same sum however the bytes arrive', () => {
    const bytes = fixture(FILE)
    for (const seed of [1, 7, 42, 1009]) {
      const decoder = new ClaudeJsonlDecoder(STREAM), next = rng(seed), changes = []
      for (let i = 0; i < bytes.length;) {
        const n = 1 + Math.floor(next() * 97)
        changes.push(...decoder.feed(bytes.subarray(i, i + n)))
        i += n
      }
      changes.push(...decoder.finish())
      expect(usageOfChanges(changes)).toEqual(WHOLE)
    }
  })

  it('counts a response written as several records once, by its last usage', () => {
    const split = lines(fixture(FILE)).flatMap((line) => {
      const row = JSON.parse(line) as { type: string; uuid: string; message: { id: string; content: unknown[]; usage: Record<string, number> } }
      if (row.type !== 'assistant' || row.message.id !== 'msg-4') return [line]
      // Claude Code writes one record per content block of a response; an earlier block's record may carry a count so far.
      const early = { ...row, uuid: `${row.uuid}-0`, message: { ...row.message, content: [{ type: 'thinking', thinking: 'brief' }], usage: { ...row.message.usage, output_tokens: 3 } } }
      return [JSON.stringify(early), line]
    })
    expect(transcriptUsage(new ClaudeJsonlDecoder(STREAM), Buffer.from(`${split.join('\n')}\n`))).toEqual(WHOLE)
  })

  it('reads the same through the reader the chat service registers', () => {
    const reader = createClaudeReader()
    const ref = { harness: 'claude', path: `/x/projects/-tmp-agency-worker/11111111-2222-4333-8444-555555555555.jsonl`, sessionId: '11111111-2222-4333-8444-555555555555' }
    expect(transcriptUsage(reader.createDecoder(undefined, ref), fixture(FILE))).toEqual(WHOLE)
  })
})
