// Derived from devswha/ovis@741a7f1d (MIT), server/conversation-history.test.ts
// Ported to chat-model: Ovis paged raw transcripts; here the same rules hold for journal entries through the Projector
// and pageTurns. A /clear is the Claude envelope in a command/run (as reader-claude can emit it). Reader-specific cases
// (Pi variants, hidden Pi users, rewound branches, a torn half-line) are in NOT-PORTED.md.
import { describe, expect, it } from 'vitest'
import { PAGE_PROMPTS } from '../../src/api.ts'
import { HistoryChangedError } from '../../src/paging.ts'
import { projectEntries } from '../../src/project.ts'
import { Projector } from '../../src/projector.ts'
import { isContextClear } from '../../src/records.ts'
import type { JournalEntry } from '../../src/journal-contract.ts'
import { append, J, text } from '../helpers/journal.ts'

const ENVELOPE = '<command-name>/clear</command-name>\n<command-message>clear</command-message>\n<command-args></command-args>'
const clear = { type: 'custom', customType: 'context_clear' }
const claudeClear = { type: 'user', message: { role: 'user', content: ENVELOPE } }
const SOURCE = 'claude-jsonl'

const clearRun = (j: J): JournalEntry => j.e('command/run', { kind: 'slash', messageId: `k${j.seq}`, content: [text(ENVELOPE)] })
function prompts(j: J, label: string, n: number, first = 1): JournalEntry[] {
  return Array.from({ length: n }, (_, i) => [j.start(first + i), j.user(first + i, `${label} ${i}`)]).flat()
}
const userTexts = (turns: { parts: { kind: string; text?: string }[] }[]) => turns.map((t) => t.parts.map((p) => p.text ?? '').join(''))

describe('conversation history', () => {
  it('only explicit complete reset records clear history; compaction and quoted commands do not', () => {
    expect(isContextClear(clear, 'omp-transcript')).toBe(true)
    expect(isContextClear(claudeClear, 'claude-transcript')).toBe(true)
    for (const content of ['Please explain /clear', '<command-name>/clear', 'quoted <command-name>/clear</command-name>', '<command-name>/clear</command-name>\nextra', '<command-name>/clear</command-name>\n<command-args>argument</command-args>']) {
      expect(isContextClear({ ...claudeClear, message: { role: 'user', content } }, 'claude-transcript')).toBe(false)
      // the journal side: a command/run quoting /clear is a shell part, never a reset
      const j = new J()
      const p = projectEntries([...prompts(j, 'kept', 2), j.e('command/run', { kind: 'slash', messageId: 'q', content: [text(content)] })])
      expect(p.clears, content).toBe(0)
      expect(userTexts(p.turns.slice(0, 2))).toEqual(['kept 0', 'kept 1'])
    }
    expect(isContextClear({ ...claudeClear, isCompactSummary: true }, 'claude-transcript')).toBe(false)
    expect(isContextClear({ ...claudeClear, isMeta: true }, 'claude-transcript')).toBe(false)
    expect(isContextClear(clear, 'codex-transcript')).toBe(false)
    // a compaction is no reset either
    const j = new J()
    const compacted = projectEntries([...prompts(j, 'kept', 1), j.e('compaction/end', { trigger: 'manual' }), j.e('compaction/summary', { turn: 1, messageId: 's', content: [text('summary')] })])
    expect(compacted.clears).toBe(0)
    expect(userTexts(compacted.turns.slice(0, 1))).toEqual(['kept 0'])
  })

  it('claude-transcript: clear invalidates held/cached cursors and metadata, even before the next prompt', () => {
    const j = new J()
    const p = new Projector({ historyBase: 'f' })
    p.apply(append(...prompts(j, 'old', 130)))
    const before = p.conversation(SOURCE)
    expect(typeof before.cursor).toBe('string')
    expect(before.turns).toHaveLength(PAGE_PROMPTS)
    p.conversation(SOURCE, { before: before.cursor! })
    p.apply(append(clearRun(j)))
    const cleared = p.conversation(SOURCE)
    expect(cleared.turns).toEqual([])
    expect(cleared.cursor).toBeNull()
    expect(cleared.history_id).not.toBe(before.history_id)
    expect(() => p.conversation(SOURCE, { before: before.cursor! })).toThrow(HistoryChangedError)
    p.apply(append(...prompts(j, 'new', 80, 131)))
    const latest = p.conversation(SOURCE)
    expect(latest.history_id).toBe(cleared.history_id)
    const older = p.conversation(SOURCE, { before: latest.cursor! })
    expect(older.cursor).toBeNull()
    expect([...older.turns, ...latest.turns]).toHaveLength(80)
    expect(JSON.stringify([...older.turns, ...latest.turns])).not.toContain('old ')
  })

  it.fails('reset scanning crosses chunk boundaries, excludes pre-clear full outputs and pending tools', () => {
    // chat-model draws the late result of a call made before the /clear as an orphan tool card ("an earlier call")
    const j = new J()
    const entries = [
      j.start(1), j.user(1, 'read it'),
      j.say(1, [{ kind: 'tool-use', callId: 'old', name: 'Read' }], { stopReason: 'tool_use' }),
      j.call(1, 'old', 'Read', { file_path: 'a.ts' }),
      j.result(1, 'old', 'old output'),
      clearRun(j),
      j.result(1, 'old', 'late'),
      j.start(2), j.user(2, 'new'),
    ]
    const expected = projectEntries(entries).turns
    expect(expected).toHaveLength(1)
    expect(expected[0]).toMatchObject({ role: 'user', parts: [{ kind: 'text', text: 'new' }] })
    // fed one entry at a time, the projection is the same
    const p = new Projector({ historyBase: 'f' })
    for (const e of entries) p.apply(append(e))
    expect(p.turns()).toEqual(expected)
  })

  it('omp-transcript: a thinking-level change between the metadata head and the newest page sets the reasoning shown', () => {
    const j = new J()
    const p = new Projector({ historyBase: 'f' })
    p.apply(append(
      j.e('settings/change', { key: 'model', value: 'first' }), j.e('settings/change', { key: 'reasoning_effort', value: 'high' }),
      ...prompts(j, 'start', 1),
      j.e('settings/change', { key: 'model', value: 'second' }), j.e('settings/change', { key: 'reasoning_effort', value: 'medium' }),
      ...prompts(j, 'turn', 130, 2),
    ))
    const page = p.conversation(SOURCE)
    expect(typeof page.cursor).toBe('string')
    expect(page.metadata).toMatchObject({ model: 'second', reasoning_effort: 'medium' })
    p.apply(append(j.e('settings/change', { key: 'reasoning_effort', value: 'low' })))
    expect(p.conversation(SOURCE).metadata?.reasoning_effort).toBe('low')
  })

  it('claude-transcript: the model and effort /model and /effort set past the metadata head stay when the newest page has no answer', () => {
    const j = new J()
    const p = new Projector({ historyBase: 'f' })
    p.apply(append(
      ...prompts(j, 'start', 1), j.say(1, [text('ok')], { model: 'claude-opus-5-5', stopReason: 'end_turn' }), j.end(1),
      j.e('settings/change', { key: 'model', value: 'claude-sonnet-5-5' }), j.e('settings/change', { key: 'effort', value: 'high' }),
    ))
    const sonnet = { model: 'claude-sonnet-5-5', reasoning_effort: 'high' }
    expect(p.metadata()).toMatchObject(sonnet)
    p.apply(append(...prompts(j, 'turn', 130, 2)))
    const page = p.conversation(SOURCE)
    expect(typeof page.cursor).toBe('string')
    expect(page.metadata).toMatchObject(sonnet)
    p.apply(append(...prompts(j, 'on haiku', 1, 200), j.say(200, [text('ok')], { model: 'claude-haiku-5-5', stopReason: 'end_turn' })))
    expect(p.metadata().model).toBe('claude-haiku-5-5')
  })

  it('metadata clears old context and ignores hidden assistant usage (the context part)', () => {
    const j = new J()
    const p = projectEntries([
      j.e('settings/change', { key: 'model', value: 'old' }),
      ...prompts(j, 'q', 1),
      j.say(1, [text('answer')], { model: 'old', usage: { input_tokens: 123 }, stopReason: 'end_turn' }),
    ])
    expect(p.metadata.context?.used).toBe(123)
    const cleared = projectEntries([
      j.e('settings/change', { key: 'model', value: 'old' }),
      ...prompts(new J(), 'q', 1),
      j.say(1, [text('answer')], { model: 'old', usage: { input_tokens: 123 }, stopReason: 'end_turn' }),
      clearRun(j),
    ])
    expect(cleared.metadata.context).toBeUndefined()
  })

  it.fails('metadata clears old context and ignores hidden assistant usage', () => {
    // Ovis: after a reset the metadata is {model: null, reasoning_effort: null}; chat-model keeps model and effort
    const j = new J()
    const p = projectEntries([
      j.e('settings/change', { key: 'model', value: 'old' }),
      ...prompts(j, 'q', 1),
      j.say(1, [text('answer')], { model: 'old', usage: { input_tokens: 123 }, stopReason: 'end_turn' }),
      clearRun(j),
    ])
    expect(p.metadata).toEqual({ model: null, reasoning_effort: null })
  })
})
