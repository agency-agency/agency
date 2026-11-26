// Derived from devswha/ovis@741a7f1d (MIT), server/claude-turn-boundaries.test.ts
// Ported to reader-claude's decoder plus chat-model's projection. Both cases fail today (GAPS.md items 1 and 2): a
// completed answer that a hook or a background notification resumes is folded into one assistant turn with the work
// that follows, and its texts stay commentary.
import { describe, expect, it } from 'vitest'
import { splitTurn, turnsOf } from './project.ts'

const reply = (text: string, timestamp: string) => ({ type: 'assistant', timestamp, message: { content: [{ type: 'text', text }], stop_reason: 'end_turn' } })

describe('Claude completed turns', () => {
  for (const [name, content] of [
    ['Stop hook feedback', 'Stop hook feedback: Verify the fictional catalog.'],
    ['hook additional context', [{ type: 'text', text: '<system-reminder>Additional hook context: verify the fictional catalog.</system-reminder>' }]],
    ['task notification', '<task-notification><task-id>catalog</task-id><status>completed</status><summary>Catalog check finished.</summary></task-notification>'],
  ] as const) {
    it.fails(`keeps a completed answer separate when ${name} resumes tool work`, () => {
      const turns = turnsOf(
        { type: 'user', message: { content: 'Check the fictional library.' } },
        { type: 'assistant', message: { content: [{ type: 'text', text: 'Checking the catalog.' }, { type: 'tool_use', id: 'read', name: 'Read', input: { file_path: 'catalog.txt' } }], stop_reason: 'tool_use' } },
        { type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 'read', content: 'Three books' }] } },
        { type: 'assistant', message: { content: [{ type: 'text', text: 'The library has three books.' }, { type: 'text', text: 'Two are available.' }], stop_reason: 'end_turn' } },
        { type: 'user', isMeta: true, userType: 'external', message: { role: 'user', content } },
        { type: 'system', subtype: 'stop_hook_summary' },
        { type: 'assistant', message: { content: [{ type: 'text', text: 'Verifying the catalog.' }, { type: 'tool_use', id: 'verify', name: 'Read', input: { file_path: 'catalog.txt' } }], stop_reason: 'tool_use' } },
        { type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 'verify', content: 'Three books confirmed' }] } },
        reply('Verified.', '2026-01-01T12:02:00Z'),
      )
      expect(turns.map((turn) => turn.role)).toEqual(['user', 'assistant', 'assistant'])
      expect(turns.slice(1).map((turn) => splitTurn(turn.parts).answer.map((part) => part.text))).toEqual([
        ['Checking the catalog.', 'The library has three books.', 'Two are available.'],
        ['Verifying the catalog.', 'Verified.'],
      ])
      expect(turns.slice(1).map((turn) => splitTurn(turn.parts).work.map((part) => part.kind))).toEqual([['tool'], ['tool']])
      expect(turns.slice(1).flatMap((turn) => turn.parts.flatMap((part) => (part.kind === 'tool' ? [part.output] : [])))).toEqual(['Three books', 'Three books confirmed'])
    })
  }

  it.fails('keeps replies and their times separate across background notifications', () => {
    const turns = turnsOf(
      reply('The catalog has three books.', '2026-01-01T12:00:00Z'),
      { type: 'user', message: { content: '<task-notification><task-id>catalog</task-id><status>completed</status><summary>Catalog check finished.</summary></task-notification>' } },
      { type: 'assistant', timestamp: '2026-01-01T12:01:00Z', message: { content: [{ type: 'text', text: 'Checking availability.' }, { type: 'tool_use', id: 'check', name: 'Bash', input: { command: 'true' } }], stop_reason: 'tool_use' } },
      { type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 'check', content: 'Two available' }] } },
      reply('Two books are available.', '2026-01-01T12:02:00Z'),
      { type: 'user', isMeta: true, userType: 'external', message: { content: 'Background command catalog-check failed with exit code 124' } },
      reply('The background check timed out.', '2026-01-01T12:03:00Z'),
    )
    // Ovis drops the notification row; factory-floor shows it as a notice turn, so compare the assistant turns
    const answers = turns.filter((turn) => turn.role === 'assistant')
    expect(answers.map((turn) => splitTurn(turn.parts).answer.map((part) => part.text))).toEqual([
      ['The catalog has three books.'], ['Checking availability.', 'Two books are available.'], ['The background check timed out.'],
    ])
    expect(answers.map((turn) => turn.end_ts)).toEqual(['2026-01-01T12:00:00.000Z', '2026-01-01T12:02:00.000Z', '2026-01-01T12:03:00.000Z'])
    expect(splitTurn(answers[1]!.parts).work.find((part) => part.kind === 'tool')).toMatchObject({ output: 'Two available' })
  })
})
