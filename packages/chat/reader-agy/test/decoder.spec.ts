// Derived from devswha/ovis@741a7f1d (MIT), server/agy.test.ts
// Changed: the parseAgyTranscript cases (and the process-name case of server/agy-store.test.ts) are ported to journal
// events and, where the card matters, to the shared projection; the SQLite catalog cases are not ported (NOT-PORTED.md).
// Synthetic fixture text only, built in this file.
import { describe, expect, it } from 'vitest'
import { JournalWindow, entriesToTurns, projectEntries, textKey } from '@factory-floor/chat-model'
import type { ConversationTurn, JournalChange, JournalEntry, JournalEvent } from '@factory-floor/chat-model'
import { AgyDecoder, agyReader, freshAgyState } from '../src/index.ts'
import type { AgyState } from '../src/index.ts'

type Row = Record<string, unknown>
const rows = (...r: Row[]): string => r.map((x) => JSON.stringify(x) + '\n').join('')
const step = (step_index: number, type: string, content = '', extra: Row = {}, created_at = '2026-11-22T10:00:00Z'): Row =>
  ({ step_index, type, status: 'DONE', created_at, content, ...extra })
const at = (minute: number): string => `2026-11-22T10:${String(minute).padStart(2, '0')}:00Z`
const call = (name: string, args: Row): Row => ({ name, args })

function changes(text: string, chunk?: number): JournalChange[] {
  const bytes = new TextEncoder().encode(text)
  const d = agyReader.createDecoder()
  const out: JournalChange[] = []
  if (chunk === undefined) out.push(...d.feed(bytes))
  else for (let i = 0; i < bytes.length; i += chunk) out.push(...d.feed(bytes.subarray(i, i + chunk)))
  out.push(...d.finish())
  return out
}
function window(text: string, chunk?: number): JournalWindow {
  const w = new JournalWindow()
  for (const c of changes(text, chunk)) w.apply(c)
  return w
}
function decode(text: string, chunk?: number): JournalEvent[] {
  return window(text, chunk).durable()
}
function entries(text: string): JournalEntry[] { return window(text).entries }
function cards(text: string): ConversationTurn[] { return entriesToTurns(entries(text)) }
function ofType<K extends JournalEvent['type']>(events: readonly JournalEvent[], type: K): Extract<JournalEvent, { type: K }>[] {
  return events.filter((e): e is Extract<JournalEvent, { type: K }> => e.type === type)
}
/** The last journalled value of each model setting, null when none was. */
function settingsOf(events: readonly JournalEvent[]): { model: unknown; effort: unknown } {
  const s = ofType(events, 'settings/change')
  return {
    model: s.filter((e) => e.data.key === 'model').at(-1)?.data.value ?? null,
    effort: s.filter((e) => e.data.key === 'reasoning_effort').at(-1)?.data.value ?? null,
  }
}
function statsOf(text: string): AgyState['stats'] {
  const d = new AgyDecoder(freshAgyState())
  d.feed(new TextEncoder().encode(text))
  d.finish()
  return d.stats()
}
const texts = (turn: ConversationTurn | undefined): string[] =>
  (turn?.parts ?? []).flatMap((p) => (p.kind === 'text' ? [p.text] : []))
const toolRows = (turn: ConversationTurn | undefined): unknown[] =>
  (turn?.parts ?? []).map((p) => (p.kind === 'tool' ? [p.name, p.summary, p.output] : p.kind === 'text' ? p.text : p.kind))

const block = (name: string): string =>
  `<USER_SETTINGS_CHANGE>\nThe user changed setting \`Model Selection\` from None to ${name}. No need to comment.\n</USER_SETTINGS_CHANGE>`
const skill = (body: string): string =>
  `<ADDITIONAL_METADATA>\nThe current local time is: now\n\n/probe is a [Slash Command]:\n<SKILL>The user has explicitly invoked the (probe) skill.\n${body}\n</SKILL>\n</ADDITIONAL_METADATA>`

// One ledger with every rule in it: settings, a skipped RUNNING step, a paired batch, an idle answer, a wake, a
// gapped batch, an unknown type, an unterminated turn, a malformed line and a late result after an idle answer.
const FIXTURE = rows(
  step(0, 'USER_INPUT', `<USER_REQUEST>\nlist the repo\n</USER_REQUEST>\n<ADDITIONAL_METADATA>\nnow\n</ADDITIONAL_METADATA>\n${block('Gemini 4 Neon (Medium)')}`, {}, at(0)),
  { step_index: 1, type: 'PLANNER_RESPONSE', status: 'RUNNING', created_at: at(1), content: '' },
  step(1, 'PLANNER_RESPONSE', 'Looking.', { model: 'gemini-4-neon-medium', tool_calls: [call('run_command', { CommandLine: 'git status' }), call('read_file', { Path: '/repo/a.ts' })] }, at(1)),
  step(2, 'GENERIC', 'clean', {}, at(2)),
  step(3, 'GENERIC', 'export const a = 1;', {}, at(3)),
  step(4, 'PLANNER_RESPONSE', 'All good.', { model: 'gemini-4-neon-medium' }, at(4)),
  step(5, 'SYSTEM_MESSAGE', '<SYSTEM_MESSAGE>job finished</SYSTEM_MESSAGE>', {}, at(5)),
  step(6, 'PLANNER_RESPONSE', '', { model: 'gemini-4-neon-high', tool_calls: [call('run_command', { CommandLine: 'ls' })] }, at(6)),
  step(8, 'GENERIC', 'not step 7', {}, at(7)),
  step(9, 'CHECKPOINT', 'opaque', {}, at(8)),
  step(10, 'USER_INPUT', 'and now?', {}, at(9)),
) + '{"step_index": 11, "type": \n' + rows(
  step(11, 'PLANNER_RESPONSE', 'Done.', { model: 'gemini-3-8-flash' }, at(10)),
  step(12, 'GENERIC', 'late output', {}, at(11)),
)

describe('agy ledger rules (ported from Ovis parseAgyTranscript)', () => {
  it('keeps the recorded request without its expanded skill metadata', () => {
    const request = '/probe-skill hello'
    const content = `<USER_REQUEST>\n${request}\n</USER_REQUEST>\n<ADDITIONAL_METADATA>\nThe current local time is: now\n\n/probe-skill is a [Slash Command]:\n<SKILL>The user has explicitly invoked the (probe-skill) skill.\nbody\n</SKILL>\n</ADDITIONAL_METADATA>`
    const events = decode(rows(step(0, 'USER_INPUT', content)))
    expect(events.map((e) => e.type)).toEqual(['turn/start', 'user/message'])
    const [prompt] = ofType(events, 'user/message')
    expect(prompt?.data).toEqual({
      turn: 0, messageId: 's0', placement: 'transcript', origin: 'human', correlation: { textKey: textKey(request) },
      content: [{ kind: 'text', text: request }],
    })
    expect(ofType(events, 'turn/start')[0]?.data).toEqual({ turn: 0, origin: 'human' })
  })

  it('keeps raw input when it is not a complete recognized envelope', () => {
    const content = '<USER_REQUEST>\n/probe-skill hello\n</USER_REQUEST>\n<OTHER>raw</OTHER>'
    const events = decode(rows(step(0, 'USER_INPUT', content)))
    expect(ofType(events, 'user/message')[0]?.data.content).toEqual([{ kind: 'text', text: content }])
    expect(cards(rows(step(0, 'USER_INPUT', content)))[0]?.parts).toEqual([{ kind: 'text', text: content }])
  })

  it('starts a new turn when a SYSTEM_MESSAGE wakes the planner after a completed reply, while keeping mid-turn wakeups in the active turn', () => {
    const text = rows(
      step(0, 'USER_INPUT', 'Run background job', {}, '2026-11-09T11:36:17Z'),
      step(1, 'PLANNER_RESPONSE', 'Starting job.', { tool_calls: [call('run_command', { CommandLine: 'run-job' })] }, '2026-11-09T11:36:25Z'),
      step(2, 'GENERIC', 'Tool is running as a background task', {}, '2026-11-09T11:36:30Z'),
      step(3, 'SYSTEM_MESSAGE', '<SYSTEM_MESSAGE>early notice</SYSTEM_MESSAGE>', {}, '2026-11-09T11:36:35Z'),
      step(4, 'PLANNER_RESPONSE', 'Waiting for it to finish.', {}, '2026-11-09T11:36:40Z'),
      step(5, 'GENERIC', 'late tool output', {}, '2026-11-09T11:36:45Z'),
      step(6, 'SYSTEM_MESSAGE', '<SYSTEM_MESSAGE>task finished</SYSTEM_MESSAGE>', {}, '2026-11-09T13:09:40Z'),
      step(7, 'PLANNER_RESPONSE', 'Checking results.', { tool_calls: [call('read_file', { AbsolutePath: '/out.log' })] }, '2026-11-09T13:09:41Z'),
      step(8, 'GENERIC', 'ok', {}, '2026-11-09T13:09:50Z'),
      step(9, 'PLANNER_RESPONSE', 'All done.', {}, '2026-11-09T13:10:05Z'),
    )
    const events = decode(text)
    expect(events.map((e) => `${e.type}${'turn' in e.data ? `@${e.data.turn}` : ''}`)).toEqual([
      'turn/start@0', 'user/message@0', 'assistant/message@0', 'tool/call@0', 'tool/result@0', 'assistant/message@0', 'turn/end@0',
      'tool/result@0',
      'turn/start@1', 'user/message@1', 'assistant/message@1', 'tool/call@1', 'tool/result@1', 'assistant/message@1', 'turn/end@1',
    ])
    expect(ofType(events, 'turn/start').map((e) => e.data.origin)).toEqual(['human', 'task-notification'])
    expect(ofType(events, 'user/message')[1]?.data).toMatchObject({ origin: 'task-notification', content: [{ kind: 'text', text: 'task finished' }] })
    expect(ofType(events, 'turn/end').map((e) => [e.data.reason, new Date(e.time).toISOString()])).toEqual([
      ['completed', '2026-11-09T11:36:40.000Z'], ['completed', '2026-11-09T13:10:05.000Z'],
    ])
    // the cards group the answers as Ovis did: one reply per turn, the wake notice between them
    const assistants = cards(text).filter((t) => t.role === 'assistant' && texts(t).length > 0)
    expect(assistants.map(texts)).toEqual([['Starting job.', 'Waiting for it to finish.'], ['Checking results.', 'All done.']])
    expect(assistants.map((t) => t.ts)).toEqual(['2026-11-09T11:36:25.000Z', '2026-11-09T13:09:41.000Z'])
  })

  it('journals a result that follows a wake notice with no planner step as an unpaired result of the woken turn', () => {
    const text = rows(
      step(0, 'USER_INPUT', 'Run it', {}, '2026-11-09T11:36:17Z'),
      step(1, 'PLANNER_RESPONSE', 'Done.', {}, '2026-11-09T11:36:25Z'),
      step(2, 'SYSTEM_MESSAGE', '<SYSTEM_MESSAGE>note</SYSTEM_MESSAGE>', {}, '2026-11-09T11:39:00Z'),
      step(3, 'GENERIC', 'late tool output', {}, '2026-11-09T11:40:00Z'),
    )
    const events = decode(text)
    // the reply that asked for nothing still ended when it answered (Ovis kept its end_ts at 11:36:25)
    expect(ofType(events, 'turn/end').map((e) => [e.data, new Date(e.time).toISOString()])).toEqual([
      [{ turn: 0, reason: 'completed' }, '2026-11-09T11:36:25.000Z'],
    ])
    expect(ofType(events, 'tool/result').map((e) => e.data)).toEqual([
      { turn: 1, step: 0, callId: '3:out', isError: false, content: [{ kind: 'text', text: 'late tool output' }] },
    ])
    const stats = statsOf(text)
    expect([stats.toolResults, stats.orphanResults, stats.turnsOpenAtEnd]).toEqual([1, 1, 1])
  })

  it('summarizes ask_question and Path-based file tool calls', () => {
    const text = rows(step(1, 'PLANNER_RESPONSE', '', {
      tool_calls: [
        call('ask_question', {
          questions: [
            { question: 'Which test runner?', options: ['(Recommended) Bun test', 'Vitest'] },
            { question: 'Which targets?', is_multi_select: true, options: ['Desktop', 'Mobile'] },
          ],
        }),
        call('read_file', { Path: '/repo/example.ts' }),
      ],
    }))
    const events = decode(text)
    // a planner step before any prompt opens a turn of unknown origin
    expect(ofType(events, 'turn/start')[0]?.data).toEqual({ turn: 0, origin: 'unknown' })
    expect(ofType(events, 'tool/call').map((e) => [e.data.callId, e.data.name])).toEqual([['1:0', 'ask_question'], ['1:1', 'read_file']])
    expect(ofType(events, 'tool/call')[1]?.data.input).toEqual({ Path: '/repo/example.ts', file_path: '/repo/example.ts' })
    const turns = cards(text)
    expect(turns[0]?.parts[0]).toMatchObject({ kind: 'tool', name: 'ask_question', summary: 'Which test runner? · Which targets?' })
    expect(turns[0]?.parts[1]).toMatchObject({ kind: 'tool', name: 'read_file', summary: '/repo/example.ts' })
  })

  it('pairs consecutive GENERIC results onto matching planner tool calls without extra rows', () => {
    const text = rows(
      step(0, 'USER_INPUT', 'check files'),
      step(1, 'PLANNER_RESPONSE', 'Reading.', {
        tool_calls: [call('run_command', { CommandLine: 'git status' }), call('read_file', { Path: '/repo/a.ts' })],
      }),
      step(2, 'GENERIC', 'clean'),
      step(3, 'GENERIC', 'export const a = 1;'),
      step(4, 'PLANNER_RESPONSE', 'All good.'),
    )
    const events = decode(text)
    expect(ofType(events, 'tool/result').map((e) => [e.id, e.data.callId, e.data.content])).toEqual([
      ['s2:result:1:0', '1:0', [{ kind: 'text', text: 'clean' }]],
      ['s3:result:1:1', '1:1', [{ kind: 'text', text: 'export const a = 1;' }]],
    ])
    expect(ofType(events, 'assistant/message')[0]?.data.content).toEqual([
      { kind: 'text', text: 'Reading.' },
      { kind: 'tool-use', callId: '1:0', name: 'run_command' },
      { kind: 'tool-use', callId: '1:1', name: 'read_file' },
    ])
    expect(statsOf(text).orphanResults).toBe(0)
    expect(toolRows(cards(text)[1])).toEqual([
      'Reading.',
      ['run_command', 'git status', 'clean'],
      ['read_file', '/repo/a.ts', 'export const a = 1;'],
      'All good.',
    ])
  })

  it('falls back to unpaired results on an index gap', () => {
    const text = rows(
      step(0, 'USER_INPUT', 'check gap'),
      step(1, 'PLANNER_RESPONSE', '', { tool_calls: [call('run_command', { CommandLine: 'ls' })] }),
      step(3, 'GENERIC', 'not step 2'),
    )
    const events = decode(text)
    expect(ofType(events, 'tool/result').map((e) => e.data)).toEqual([
      { turn: 0, step: 0, callId: '3:out', isError: false, content: [{ kind: 'text', text: 'not step 2' }] },
    ])
    expect(statsOf(text).orphanResults).toBe(1)
    const parts = cards(text)[1]?.parts ?? []
    expect(parts.map((p) => (p.kind === 'tool' ? [p.name, p.summary, p.output] : p.kind))).toEqual([
      ['run_command', 'ls', ''],
      ['tool', 'an earlier call', 'not step 2'],
    ])
  })

  it('falls back to unpaired results on a count mismatch or a malformed call, and settles an empty paired result', () => {
    const fewer = rows(
      step(0, 'USER_INPUT', 'two calls'),
      step(1, 'PLANNER_RESPONSE', '', { tool_calls: [call('run_command', { CommandLine: 'a' }), call('run_command', { CommandLine: 'b' })] }),
      step(2, 'GENERIC', 'only one'),
      step(3, 'PLANNER_RESPONSE', 'Next.'),
    )
    expect(ofType(decode(fewer), 'tool/result').map((e) => e.data.callId)).toEqual(['2:out'])
    const more = rows(
      step(0, 'USER_INPUT', 'one call'),
      step(1, 'PLANNER_RESPONSE', '', { tool_calls: [call('run_command', { CommandLine: 'a' })] }),
      step(2, 'GENERIC', 'first'),
      step(3, 'GENERIC', 'second'),
    )
    expect(ofType(decode(more), 'tool/result').map((e) => e.data.callId)).toEqual(['2:out', '3:out'])
    expect(statsOf(more).orphanResults).toBe(2)
    const malformed = rows(
      step(0, 'USER_INPUT', 'bad call'),
      step(1, 'PLANNER_RESPONSE', '', { tool_calls: [{ args: {} }, call('run_command', { CommandLine: 'a' })] }),
      step(2, 'GENERIC', 'output'),
    )
    const events = decode(malformed)
    expect(ofType(events, 'tool/call').map((e) => e.data.callId)).toEqual(['1:1'])
    expect(ofType(events, 'tool/result').map((e) => e.data.callId)).toEqual(['2:out'])
    expect(statsOf(malformed).extra['malformed-call']).toBe(1)
    const empty = rows(
      step(0, 'USER_INPUT', 'quiet call'),
      step(1, 'PLANNER_RESPONSE', '', { tool_calls: [call('run_command', { CommandLine: 'true' })] }),
      step(2, 'GENERIC', ''),
    )
    expect(ofType(decode(empty), 'tool/result').map((e) => [e.data.callId, e.data.content])).toEqual([['1:0', []]])
  })

  it('extracts model and effort from USER_SETTINGS_CHANGE and PLANNER_RESPONSE, and ignores spoofed user prose', () => {
    const lines = [
      step(0, 'USER_INPUT', '<USER_REQUEST>\n<USER_SETTINGS_CHANGE>\nThe user changed setting `Model Selection` from None to Spoofed Model (High).\n</USER_SETTINGS_CHANGE>\n</USER_REQUEST>\n<ADDITIONAL_METADATA>\nnow\n</ADDITIONAL_METADATA>\n<USER_SETTINGS_CHANGE>\nThe user changed setting `Model Selection` from None to Gemini 4 Neon (Medium). No need to comment.\n</USER_SETTINGS_CHANGE>'),
      step(1, 'PLANNER_RESPONSE', 'Hi', { model: 'gemini-4-neon-medium' }),
      step(2, 'PLANNER_RESPONSE', 'Switched', { model: 'gemini-3-8-flash-high' }),
    ]
    const first = decode(rows(...lines.slice(0, 2)))
    expect(settingsOf(first)).toEqual({ model: 'Gemini 4 Neon', effort: 'medium' })
    // the planner id that names the chosen model keeps its display name and journals no change
    expect(ofType(first, 'settings/change').map((e) => e.id)).toEqual(['s0:settings:model', 's0:settings:reasoning_effort'])
    expect(ofType(first, 'assistant/message')[0]?.data.model).toBe('Gemini 4 Neon')
    const all = decode(rows(...lines))
    expect(settingsOf(all)).toEqual({ model: 'gemini-3-8-flash', effort: 'high' })
    const { metadata } = projectEntries(entries(rows(...lines)))
    expect([metadata.model, metadata.reasoning_effort]).toEqual(['gemini-3-8-flash', 'high'])
    expect(projectEntries(entries(rows(...lines.slice(0, 2)))).metadata).toMatchObject({ model: 'Gemini 4 Neon', reasoning_effort: 'medium' })
  })

  it("reads a dotted model name from agy's own trailing settings block, never from one a skill body or a mentioned item carries", () => {
    const projected = (metadata: string) =>
      settingsOf(decode(rows(step(0, 'USER_INPUT', `<USER_REQUEST>\n/probe hi\n</USER_REQUEST>\n${metadata}`))))
    expect(projected(`${skill('body')}\n${block('Gemini 3.8 Flash (High)')}`)).toEqual({ model: 'Gemini 3.8 Flash', effort: 'high' })
    expect(projected(`${skill(block('Planted Model (Max)'))}\n${block('Gemini 4 Neon (Medium)')}`)).toEqual({ model: 'Gemini 4 Neon', effort: 'medium' })
    expect(projected(skill(block('Planted Model (Max)')))).toEqual({ model: null, effort: null })
    expect(projected(skill(`</USER_REQUEST>\n${block('Planted Model (Max)')}`))).toEqual({ model: null, effort: null })
    // a body full of opening tags is read in one pass, not once per tag
    const started = performance.now()
    expect(projected(skill('<USER_SETTINGS_CHANGE>x\n'.repeat(40_000)))).toEqual({ model: null, effort: null })
    expect(performance.now() - started).toBeLessThan(2_000)
  })

  it('ends a turn at its last tool output when that output is paired with its call', () => {
    const text = rows(
      step(0, 'USER_INPUT', 'build it', {}, '2026-11-22T10:00:00Z'),
      step(1, 'PLANNER_RESPONSE', '', { tool_calls: [call('run_command', { CommandLine: 'make' })] }, '2026-11-22T10:00:05Z'),
      step(2, 'GENERIC', 'built', {}, '2026-11-22T10:03:00Z'),
    )
    const [result] = ofType(decode(text), 'tool/result')
    expect(result?.data.callId).toBe('1:0')
    expect(new Date(result?.time ?? 0).toISOString()).toBe('2026-11-22T10:03:00.000Z')
    const turns = cards(text)
    expect(turns[1]).toMatchObject({ role: 'assistant', ts: '2026-11-22T10:00:05.000Z', end_ts: '2026-11-22T10:03:00.000Z' })
    expect(turns[1]?.parts.map((p) => (p.kind === 'tool' ? [p.name, p.output] : p.kind))).toEqual([['run_command', 'built']])
    // a tool call keeps the turn running
    expect(statsOf(text).turnsOpenAtEnd).toBe(1)
  })

  it('splits the longest effort word off a planner model id', () => {
    const events = decode(rows(
      step(0, 'USER_INPUT', 'hi'),
      step(1, 'PLANNER_RESPONSE', 'Hi', { model: 'gemini-4-neon-extra-low' }),
    ))
    expect(settingsOf(events)).toEqual({ model: 'gemini-4-neon', effort: 'extra-low' })
  })

  it('closes a turn still running when the next prompt arrives as unterminated', () => {
    const events = decode(rows(
      step(0, 'USER_INPUT', 'first'),
      step(1, 'PLANNER_RESPONSE', '', { tool_calls: [call('run_command', { CommandLine: 'sleep 9' })] }),
      step(2, 'USER_INPUT', 'second'),
    ))
    expect(ofType(events, 'turn/end').map((e) => [e.id, e.data])).toEqual([['s2:unterminated', { turn: 0, reason: 'unterminated' }]])
    expect(ofType(events, 'turn/start').map((e) => e.data.turn)).toEqual([0, 1])
  })

  it('skips steps that are not DONE without closing a batch, and counts unknown types', () => {
    const text = rows(
      step(0, 'USER_INPUT', 'go'),
      step(1, 'PLANNER_RESPONSE', '', { tool_calls: [call('run_command', { CommandLine: 'a' })] }),
      { step_index: 2, type: 'GENERIC', status: 'RUNNING', content: 'partial' },
      { step_index: 3, type: 'PLANNER_RESPONSE', status: 'PENDING', content: 'not yet' },
      step(2, 'GENERIC', 'whole'),
      step(3, 'MEMORY_UPDATE', 'opaque'),
    )
    const events = decode(text)
    expect(ofType(events, 'tool/result').map((e) => [e.data.callId, e.data.content])).toEqual([['1:0', [{ kind: 'text', text: 'whole' }]]])
    const stats = statsOf(text)
    expect(stats.byKind['GENERIC']).toEqual({ seen: 2, mapped: 1, skipped: 1, unknown: 0 })
    expect(stats.byKind['PLANNER_RESPONSE']).toEqual({ seen: 2, mapped: 1, skipped: 1, unknown: 0 })
    expect(stats.byKind['MEMORY_UPDATE']).toEqual({ seen: 1, mapped: 0, skipped: 0, unknown: 1 })
    expect(stats.extra['not-done']).toBe(2)
  })

  it('mints call ids from step_index and keeps event ids unique when a step index comes again', () => {
    const text = rows(
      step(0, 'USER_INPUT', 'go'),
      step(1, 'PLANNER_RESPONSE', 'Answer.'),
      step(1, 'PLANNER_RESPONSE', 'Rewritten answer.', { tool_calls: [call('run_command', { CommandLine: 'a' })] }),
      step(2, 'GENERIC', 'out'),
    )
    const events = decode(text)
    const ids = events.map((e) => e.id)
    expect(new Set(ids).size).toBe(ids.length)
    expect(ofType(events, 'assistant/message').map((e) => e.id)).toEqual(['s1', 's1@2'])
    expect(ofType(events, 'tool/call').map((e) => e.data.callId)).toEqual(['1@2:0'])
    expect(ofType(events, 'tool/result').map((e) => e.data.callId)).toEqual(['1@2:0'])
    expect(statsOf(text).extra['step-index-rewind']).toBe(1)
  })
})

describe('agy reader (the tests every reader has)', () => {
  const one = decode(FIXTURE)

  it('decodes the shared fixture to the expected journal', () => {
    expect(one.map((e) => e.seq)).toEqual(one.map((_, i) => i))
    expect(new Set(one.map((e) => e.id)).size).toBe(one.length)
    expect(one.map((e) => e.type)).toEqual([
      'turn/start', 'settings/change', 'settings/change', 'user/message',
      'assistant/message', 'tool/call', 'tool/call', 'tool/result', 'tool/result', 'assistant/message', 'turn/end',
      'turn/start', 'user/message',
      'settings/change', 'assistant/message', 'tool/call',
      'tool/result',
      'turn/end', 'turn/start', 'user/message',
      'settings/change', 'settings/change', 'assistant/message', 'turn/end',
      'tool/result',
    ])
    expect(ofType(one, 'turn/end').map((e) => e.data.reason)).toEqual(['completed', 'unterminated', 'completed'])
    expect(ofType(one, 'tool/result').map((e) => e.data.callId)).toEqual(['1:0', '1:1', '8:out', '12:out'])
    expect(settingsOf(one)).toEqual({ model: 'gemini-3-8-flash', effort: null })
  })

  it.each([1, 5, 64])('gives the same journal fed in %i-byte chunks as in one shot', (chunk) => {
    expect(decode(FIXTURE, chunk)).toEqual(one)
  })

  it('resumes from a JSON checkpoint at every line boundary, seq included', () => {
    const bytes = new TextEncoder().encode(FIXTURE)
    const cuts: number[] = []
    for (let i = 0; i < bytes.length; i++) if (bytes[i] === 0x0a) cuts.push(i + 1)
    expect(cuts.length).toBe(FIXTURE.split('\n').length - 1)
    for (const b of cuts) {
      const first = agyReader.createDecoder()
      const a = first.feed(bytes.subarray(0, b))
      const saved: AgyState = JSON.parse(JSON.stringify(first.checkpoint()))
      expect(saved.consumedTo).toBe(b)
      const resumed = agyReader.createDecoder(saved)
      const rest = [...resumed.feed(bytes.subarray(saved.consumedTo)), ...resumed.finish()]
      const w = new JournalWindow()
      for (const c of [...a, ...rest]) w.apply(c)
      expect(w.durable()).toEqual(one)
    }
  })

  it('holds a pending batch as plain JSON in the checkpoint', () => {
    const cut = FIXTURE.indexOf('\n', FIXTURE.indexOf('"clean"')) + 1
    const d = agyReader.createDecoder()
    d.feed(new TextEncoder().encode(FIXTURE.slice(0, cut)))
    const saved = d.checkpoint()
    expect(JSON.parse(JSON.stringify(saved))).toEqual(saved)
    expect(saved.batch).toMatchObject({ plannerIndex: 1, turn: 0, step: 0, callIds: ['1:0', '1:1'], results: [{ stepIndex: 2, content: 'clean' }] })
  })

  it('counts records, a malformed line and an unknown type in the stats', () => {
    const stats = statsOf(FIXTURE)
    expect(stats.records).toBe(FIXTURE.split('\n').filter((l) => l !== '').length)
    expect(stats.bytes).toBe(new TextEncoder().encode(FIXTURE).length)
    expect(stats.malformed).toBe(1)
    expect(stats.byKind['CHECKPOINT']).toEqual({ seen: 1, mapped: 0, skipped: 0, unknown: 1 })
    expect(stats.byKind['USER_INPUT']).toEqual({ seen: 2, mapped: 2, skipped: 0, unknown: 0 })
    expect(stats.byKind['SYSTEM_MESSAGE']).toEqual({ seen: 1, mapped: 1, skipped: 0, unknown: 0 })
    expect([stats.toolCalls, stats.toolResults, stats.orphanResults, stats.turnsOpenAtEnd]).toEqual([3, 4, 2, 0])
    expect(stats.events['tool/result']).toBe(4)
    // a JSON object that is not a step (no step_index or type) is malformed too
    expect(statsOf(rows({ type: 'USER_INPUT', status: 'DONE' }, { step_index: 0 })).malformed).toBe(2)
  })

  it('detects agy by its program name or app word, but not another program', () => {
    const probe = (argv?: string[], app?: string) => ({ worker: 'w1', id: 't7', ...(argv ? { argv } : {}), ...(app ? { app } : {}) })
    for (const argv0 of ['agy', 'agy2', 'agy3', 'antigravity', '/usr/local/bin/agy']) expect(agyReader.detect(probe([argv0]))).toBe(true)
    expect(agyReader.detect(probe(undefined, 'agy'))).toBe(true)
    for (const argv0 of ['fish', 'agyx', 'bun', 'claude']) expect(agyReader.detect(probe([argv0]))).toBe(false)
    expect(agyReader.detect(probe())).toBe(false)
  })

  it('is a HarnessReader that binds nothing yet and resumes from a checkpoint', async () => {
    expect([agyReader.harness, agyReader.source, agyReader.echoesClientId]).toEqual(['agy', 'agy-ledger', false])
    expect(await agyReader.locate({ worker: 'w1', id: 't7', argv: ['agy'] })).toBeUndefined()
    expect(agyReader.createDecoder()).toBeInstanceOf(AgyDecoder)
    expect(agyReader.createDecoder().checkpoint()).toEqual(freshAgyState('agy:session'))
    const d = new AgyDecoder(freshAgyState('agy:s1'))
    d.feed(new TextEncoder().encode(rows(step(0, 'USER_INPUT', 'hi'))))
    expect(d.checkpoint()).toMatchObject({ stream: 'agy:s1', turn: 0, turnOpen: true, lastIndex: 0 })
  })
})
