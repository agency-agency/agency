// reader-grok: Ovis's grok scenarios (server/grok.test.ts, devswha/ovis@741a7f1d, MIT) restated as journal
// assertions, plus the shared reader tests. The two fixtures are Ovis's fictional captures (fixtures/README.md);
// everything else is synthetic.
import { readFileSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { JournalWindow } from '@factory-floor/chat-model'
import type { JournalEvent } from '@factory-floor/chat-model'
import { describe, expect, it } from 'vitest'
import { grokReader } from '../src/index.ts'
import type { GrokState } from '../src/index.ts'

const session = 'fictional-session'
const event = (update: object, extension = false, sessionId = session) =>
  JSON.stringify({ timestamp: 1700000000, method: extension ? '_x.ai/session/update' : 'session/update', params: { sessionId, update } }) + '\n'
const user = (index: number, text = `prompt ${index}`, meta = {}) =>
  event({ sessionUpdate: 'user_message_chunk', content: { type: 'text', text }, _meta: { promptIndex: index, modelId: 'fictional-model', ...meta } })
const answer = (text = 'fictional answer') => event({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text } })
const thought = (text = 'fictional thought') => event({ sessionUpdate: 'agent_thought_chunk', content: { type: 'text', text } })
const rewind = (target: number) => event({ sessionUpdate: 'rewind_marker', target_prompt_index: target }, true)
const tool = (id = 'call-1') => event({ sessionUpdate: 'tool_call', toolCallId: id, title: 'Read file', name: 'read_file', rawInput: { path: 'fiction.txt' }, content: [], status: 'pending' })
const update = (output: string, id = 'call-1', status = 'completed') =>
  event({ sessionUpdate: 'tool_call_update', toolCallId: id, status, content: [{ type: 'content', content: { type: 'text', text: output } }] })
const done = () => event({ sessionUpdate: 'turn_completed' }, true)
const fixture = (name: string) => readFileSync(new URL(`../fixtures/${name}`, import.meta.url), 'utf8')

function run(text: string, chunk?: number) {
  const bytes = new TextEncoder().encode(text)
  const d = grokReader.createDecoder()
  const w = new JournalWindow()
  if (chunk === undefined) for (const c of d.feed(bytes)) w.apply(c)
  else for (let i = 0; i < bytes.length; i += chunk) for (const c of d.feed(bytes.subarray(i, i + chunk))) w.apply(c)
  for (const c of d.finish()) w.apply(c)
  return { events: w.durable(), d }
}
const decode = (text: string, chunk?: number) => run(text, chunk).events
const types = (events: JournalEvent[]) => events.map((e) => e.type)
const of = <K extends JournalEvent['type']>(events: JournalEvent[], type: K) =>
  events.filter((e): e is Extract<JournalEvent, { type: K }> => e.type === type)

describe('grok session updates as journal events', () => {
  it('joins a prompt of two chunks into one user message', () => {
    const events = decode(user(0, 'fix the ') + user(0, 'widget') + answer() + done())
    const prompts = of(events, 'user/message')
    expect(prompts).toHaveLength(1)
    expect(prompts[0]?.data.content).toEqual([{ kind: 'text', text: 'fix the widget' }])
  })

  it('joins two answer chunks into one assistant message and ends the turn on turn_completed', () => {
    const events = decode(user(0) + answer('part one, ') + answer('part two') + done())
    expect(types(events)).toEqual(['turn/start', 'user/message', 'assistant/message', 'turn/end'])
    expect(of(events, 'assistant/message')[0]?.data.content).toEqual([{ kind: 'text', text: 'part one, part two' }])
    expect(of(events, 'turn/end')[0]?.data).toEqual({ turn: 0, reason: 'completed' })
  })

  it('reads a thought chunk as a reasoning block before the text', () => {
    const events = decode(user(0) + thought('consider the widget') + answer('done') + done())
    expect(of(events, 'assistant/message')[0]?.data.content).toEqual([
      { kind: 'reasoning', text: 'consider the widget' },
      { kind: 'text', text: 'done' },
    ])
  })

  it('puts the text before a call and the call in one message, then answers the call from its update', () => {
    const events = decode(user(0) + answer('I will read it.') + tool() + update('fictional contents') + answer('read') + done())
    expect(types(events)).toEqual([
      'turn/start', 'user/message',
      'assistant/message', 'tool/call', 'tool/result',
      'assistant/message', 'turn/end',
    ])
    const [first, second] = of(events, 'assistant/message')
    expect(first?.data.content).toEqual([{ kind: 'text', text: 'I will read it.' }, { kind: 'tool-use', callId: 'call-1', name: 'read_file' }])
    expect([first?.data.step, second?.data.step]).toEqual([0, 1])
    expect(of(events, 'tool/call')[0]?.data).toEqual({ turn: 0, step: 0, callId: 'call-1', name: 'read_file', input: { path: 'fiction.txt' } })
    expect(of(events, 'tool/result')[0]?.data).toEqual({ turn: 0, step: 0, callId: 'call-1', isError: false, content: [{ kind: 'text', text: 'fictional contents' }] })
  })

  it('marks a failed update as an error result', () => {
    const events = decode(user(0) + tool() + update('no such file', 'call-1', 'failed') + done())
    expect(of(events, 'tool/result')[0]?.data.isError).toBe(true)
  })

  it('skips an in-progress update and a second update after completion', () => {
    const { events, d } = run(user(0) + tool() + update('partial', 'call-1', 'in_progress') + update('first') + update('late background result') + done())
    expect(of(events, 'tool/result').map((e) => e.data.content)).toEqual([[{ kind: 'text', text: 'first' }]])
    expect(d.stats().byKind['update.tool_call_update']).toEqual({ seen: 3, mapped: 1, skipped: 2, unknown: 0 })
  })

  it('closes an open turn as unterminated when a new prompt index starts', () => {
    const events = decode(user(0) + answer() + user(1) + answer('second') + done())
    expect(of(events, 'turn/end').map((e) => e.data.reason)).toEqual(['unterminated', 'completed'])
    expect(of(events, 'turn/start').map((e) => e.data.turn)).toEqual([0, 1])
    expect(of(events, 'user/message').map((e) => e.data.content)).toEqual([
      [{ kind: 'text', text: 'prompt 0' }], [{ kind: 'text', text: 'prompt 1' }],
    ])
  })

  it('fails closed at a rewind marker and reads nothing after it', () => {
    const { events, d } = run(user(0) + answer() + done() + user(1) + rewind(1) + user(1, 'replacement') + answer('again'))
    expect(of(events, 'notice').map((e) => e.data)).toEqual([{ kind: 'grok-unreadable', level: 'error' }])
    expect(JSON.stringify(events)).not.toContain('replacement')
    expect(d.checkpoint().stats.extra['failClosed']).toBe(1)
    expect(d.stats().byKind['failed']?.skipped).toBe(2)
  })

  it('fails closed on an answer before any prompt', () => {
    const { events, d } = run(answer('orphan') + user(0))
    expect(types(events)).toEqual(['notice'])
    expect(d.checkpoint().failed).toBe(true)
  })

  it('fails closed when the session id changes', () => {
    const events = decode(user(0) + answer() + event({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'x' } }, false, 'another-session'))
    // The answer still being drafted when the log turned unreadable is dropped, not guessed at.
    expect(types(events)).toEqual(['turn/start', 'user/message', 'notice'])
  })

  it('skips a line whose method is not a session update', () => {
    const { events, d } = run(JSON.stringify({ jsonrpc: '2.0', method: 'session/prompt', params: {} }) + '\n' + user(0) + done())
    expect(types(events)).toEqual(['turn/start', 'user/message', 'turn/end'])
    expect(d.stats().byKind['method.session/prompt']).toEqual({ seen: 1, mapped: 0, skipped: 1, unknown: 0 })
  })

  it('names a prompt picture by the sha256 of its bytes', () => {
    const data = Buffer.from('fictional picture bytes').toString('base64')
    const events = decode(user(0, 'see this') + event({ sessionUpdate: 'user_message_chunk', content: { type: 'image', mimeType: 'image/png', data }, _meta: { promptIndex: 0 } }) + done())
    const digest = createHash('sha256').update(Buffer.from(data, 'base64')).digest('hex')
    expect(of(events, 'user/message')[0]?.data.content).toEqual([
      { kind: 'text', text: 'see this' },
      { kind: 'image', mediaType: 'image/png', ref: `grok-image:${digest}` },
    ])
  })

  it('keeps a hidden prompt chunk out of the text', () => {
    const events = decode(user(0, 'shown') + user(0, ' hidden context', { hideFromScrollback: true }) + done())
    expect(of(events, 'user/message')[0]?.data.content).toEqual([{ kind: 'text', text: 'shown' }])
  })

  it('replaces the plan as a whole', () => {
    const events = decode(user(0) + event({ sessionUpdate: 'plan', entries: [{ content: 'read', status: 'completed' }, { content: 'write', status: 'pending' }] }) + done())
    expect(of(events, 'plan/update')[0]?.data).toEqual({ turn: 0, items: [{ text: 'read', status: 'completed' }, { text: 'write', status: 'pending' }] })
  })

  it('replays Ovis native-tool capture: the call, its output and the stream name', () => {
    const events = decode(fixture('native-tool.jsonl'))
    expect(of(events, 'tool/call').map((e) => e.data.name)).toEqual(['run_terminal_command'])
    expect(of(events, 'tool/result')[0]?.data.content).toEqual([{ kind: 'text', text: 'FICTIONAL_TOOL_OUTPUT\n' }])
    expect(of(events, 'assistant/message').at(-1)?.data.content).toEqual([{ kind: 'text', text: 'FICTIONAL_AFTER_TOOL' }])
    expect(events.every((e) => e.stream === 'grok:fictional-session')).toBe(true)
    expect(types(events).at(-1)).toBe('turn/end')
  })

  it('reads Ovis native-replay capture without failing closed and counts its unknown kinds', () => {
    const { events, d } = run(fixture('native-replay.jsonl'))
    expect(of(events, 'notice')).toHaveLength(0)
    expect(of(events, 'user/message')[0]?.data.content).toEqual([{ kind: 'text', text: 'FIXTURE_FINAL_REPLACEMENT' }])
    const unknown = Object.entries(d.stats().byKind).filter(([, k]) => k.unknown > 0).map(([key]) => key).sort()
    expect(unknown).toEqual(['update.auto_compact_completed', 'update.compaction_checkpoint'])
  })
})

describe('grok decoder plumbing', () => {
  const LOG = user(0, 'fix ') + user(0, 'it') + thought() + answer('reading') + tool() + update('contents') + answer('fixed') + done()
    + user(1) + tool('call-2') + update('boom', 'call-2', 'failed') + answer('could not') + done()
  const whole = decode(LOG)

  it('decodes the same events for any byte split', () => {
    for (const chunk of [1, 5, 64]) expect(decode(LOG, chunk)).toEqual(whole)
  })

  it('resumes from a JSON checkpoint at every line boundary, mid-draft included', () => {
    const bytes = new TextEncoder().encode(LOG)
    for (let b = 0; b < bytes.length; b++) {
      if (bytes[b] !== 0x0a) continue
      const cut = b + 1
      const first = grokReader.createDecoder()
      const w = new JournalWindow()
      for (const c of first.feed(bytes.subarray(0, cut))) w.apply(c)
      const saved = JSON.parse(JSON.stringify(first.checkpoint())) as GrokState
      expect(saved.consumedTo).toBe(cut)
      const resumed = grokReader.createDecoder(saved)
      for (const c of [...resumed.feed(bytes.subarray(saved.consumedTo)), ...resumed.finish()]) w.apply(c)
      expect(w.durable()).toEqual(whole)
    }
  })

  it('counts records, a malformed line and an unknown update kind', () => {
    const { d } = run(LOG + '{broken\n' + event({ sessionUpdate: 'available_commands_update' }))
    const st = d.stats()
    expect(st.records).toBe(LOG.split('\n').length - 1 + 2)
    expect(st.malformed).toBe(1)
    expect(st.byKind['update.available_commands_update']).toEqual({ seen: 1, mapped: 0, skipped: 0, unknown: 1 })
    expect([st.toolCalls, st.toolResults, st.turnsOpenAtEnd]).toEqual([2, 2, 0])
  })

  it('detects grok by its executable or the status app', async () => {
    expect(grokReader.detect({ worker: 'w', id: 't1', argv: ['/opt/bin/grok'] })).toBe(true)
    expect(grokReader.detect({ worker: 'w', id: 't1', app: 'grok' })).toBe(true)
    expect(grokReader.detect({ worker: 'w', id: 't1', argv: ['fish'] })).toBe(false)
    expect([grokReader.source, grokReader.echoesClientId]).toEqual(['grok-updates', false])
    expect(await grokReader.locate({ worker: 'w', id: 't1' })).toBeUndefined()
  })
})
