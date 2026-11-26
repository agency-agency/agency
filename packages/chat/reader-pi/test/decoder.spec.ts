// reader-pi: Ovis's pi scenarios (server/pi.test.ts, server/pi-tree.test.ts, devswha/ovis@741a7f1d, MIT) restated as
// journal assertions, plus the shared reader tests: any byte split, checkpoint resume at every line, stats, detect.
// Synthetic text only.
import { JournalWindow } from '@factory-floor/chat-model'
import type { JournalEvent } from '@factory-floor/chat-model'
import { describe, expect, it } from 'vitest'
import { isPiArgv, piReader } from '../src/index.ts'
import type { PiState } from '../src/index.ts'

const T = (s: number) => `2026-09-30T00:00:${String(s).padStart(2, '0')}.000Z`
const jsonl = (rows: unknown[]) => rows.map((r) => JSON.stringify(r) + '\n').join('')
const entry = (id: string, parentId: string | null, extra: Record<string, unknown>, s = 0) => ({ id, parentId, timestamp: T(s), ...extra })
const user = (id: string, parentId: string | null, text: string) => entry(id, parentId, { type: 'message', message: { role: 'user', content: [{ type: 'text', text }] } })
const assistant = (id: string, parentId: string | null, text: string, stopReason = 'stop') =>
  entry(id, parentId, { type: 'message', message: { role: 'assistant', content: [{ type: 'text', text }], stopReason } })

function decoder(checkpoint?: PiState) { return piReader.createDecoder(checkpoint) }

function decode(text: string, chunk?: number): JournalEvent[] {
  const bytes = new TextEncoder().encode(text)
  const d = decoder()
  const w = new JournalWindow()
  if (chunk === undefined) for (const c of d.feed(bytes)) w.apply(c)
  else for (let i = 0; i < bytes.length; i += chunk) for (const c of d.feed(bytes.subarray(i, i + chunk))) w.apply(c)
  for (const c of d.finish()) w.apply(c)
  return w.durable()
}

const types = (events: JournalEvent[]) => events.map((e) => e.type)
const of = <K extends JournalEvent['type']>(events: JournalEvent[], type: K) =>
  events.filter((e): e is Extract<JournalEvent, { type: K }> => e.type === type)

// pi's own record shapes (Ovis pi.test.ts): a hidden system prompt, a prompt, an assistant turn whose thinking, prose
// and call sit side by side, a result answering by id, and the final answer.
const conversation = [
  { type: 'model_change', id: 'm1', parentId: null, timestamp: T(0), provider: 'test', modelId: 'qwen-test' },
  { type: 'thinking_level_change', id: 't1', parentId: 'm1', timestamp: T(0), thinkingLevel: 'medium' },
  { type: 'message', id: 's1', parentId: 't1', timestamp: T(1), message: { role: 'system', content: 'instructions the chat must not show' } },
  { type: 'message', id: 'u1', parentId: 's1', timestamp: T(2), message: { role: 'user', content: [{ type: 'text', text: 'fix the crash' }] } },
  { type: 'message', id: 'a1', parentId: 'u1', timestamp: T(3), message: {
    role: 'assistant', model: 'qwen-test', provider: 'test', stopReason: 'toolUse',
    usage: { input: 100, output: 20, cacheRead: 300, cacheWrite: 0, totalTokens: 420 },
    content: [
      { type: 'thinking', thinking: 'the null check is missing' },
      { type: 'text', text: "I'll add the guard." },
      { type: 'toolCall', id: 'c1', name: 'read', arguments: { path: 'src/app.ts' } },
    ],
  } },
  { type: 'message', id: 'r1', parentId: 'a1', timestamp: T(4), message: {
    role: 'toolResult', toolCallId: 'c1', toolName: 'read', content: [{ type: 'text', text: 'export const app = null;' }],
  } },
  { type: 'message', id: 'a2', parentId: 'r1', timestamp: T(5), message: {
    role: 'assistant', model: 'qwen-test', provider: 'test', stopReason: 'stop',
    usage: { input: 150, output: 30, totalTokens: 480 },
    content: [{ type: 'text', text: 'Guarded. The crash came from a null export.' }],
  } },
]
const CONVERSATION = jsonl(conversation)

describe('pi transcripts as journal events', () => {
  it('reads prompts, thinking, tool results and recorded settings', () => {
    const events = decode(CONVERSATION)
    expect(types(events)).toEqual([
      'settings/change', 'settings/change', 'settings/change',
      'turn/start', 'user/message',
      'assistant/message', 'tool/call', 'tool/result',
      'assistant/message', 'turn/end',
    ])
    expect(of(events, 'settings/change').map((e) => [e.data.key, e.data.value]))
      .toEqual([['model', 'qwen-test'], ['provider', 'test'], ['reasoning_effort', 'medium']])
    const [prompt] = of(events, 'user/message')
    expect(prompt?.data.content).toEqual([{ kind: 'text', text: 'fix the crash' }])
    expect(prompt?.data.origin).toBe('human')
    const answers = of(events, 'assistant/message')
    expect(answers.map((a) => a.data.step)).toEqual([0, 1])
    expect(answers[0]?.data.content).toEqual([
      { kind: 'reasoning', text: 'the null check is missing' },
      { kind: 'text', text: "I'll add the guard." },
      { kind: 'tool-use', callId: 'c1', name: 'read' },
    ])
    expect(answers[0]?.data.model).toBe('qwen-test')
    expect(answers[0]?.data.usage).toEqual({ input: 100, output: 20, cacheRead: 300, cacheWrite: 0, totalTokens: 420 })
    expect(of(events, 'tool/call')[0]?.data).toEqual({ turn: 0, step: 0, callId: 'c1', name: 'read', input: { path: 'src/app.ts' } })
    expect(of(events, 'tool/result')[0]?.data).toEqual({ turn: 0, step: 0, callId: 'c1', isError: false, content: [{ kind: 'text', text: 'export const app = null;' }] })
    expect(of(events, 'turn/end')[0]?.data).toEqual({ turn: 0, reason: 'completed' })
    // the system prompt is hidden context, never an event
    expect(JSON.stringify(events)).not.toContain('instructions the chat must not show')
  })

  it('shows a failed request instead of a prompt with no answer', () => {
    const events = decode(jsonl([
      user('u1', null, 'hello'),
      entry('a1', 'u1', { type: 'message', message: { role: 'assistant', content: [], stopReason: 'error', errorMessage: '401 unauthorized' } }),
    ]))
    expect(types(events)).toEqual(['turn/start', 'user/message', 'assistant/message', 'assistant/attempt', 'turn/end'])
    expect(of(events, 'assistant/attempt')[0]?.data).toEqual({ turn: 0, step: 0, outcome: 'api-error', detail: '401 unauthorized' })
    expect(of(events, 'turn/end')[0]?.data).toEqual({ turn: 0, reason: 'error', detail: '401 unauthorized' })
  })

  it('maps the other stop reasons to their turn ends and keeps a toolUse turn open', () => {
    const events = decode(jsonl([
      user('u1', null, 'one'), assistant('a1', 'u1', 'stopped', 'aborted'),
      user('u2', 'a1', 'two'), assistant('a2', 'u2', 'cut', 'length'),
      user('u3', 'a2', 'three'), assistant('a3', 'u3', 'working', 'toolUse'),
    ]))
    expect(of(events, 'turn/end').map((e) => e.data.reason)).toEqual(['interrupted', 'max-tokens'])
    expect(piReader.createDecoder().stats().turnsOpenAtEnd).toBe(0)
    const d = decoder()
    d.feed(new TextEncoder().encode(jsonl([user('u1', null, 'one'), assistant('a1', 'u1', 'working', 'toolUse')])))
    d.finish()
    expect(d.stats().turnsOpenAtEnd).toBe(1)
  })

  it('marks where /compact folded the conversation, with its summary and token counts', () => {
    const events = decode(jsonl([
      user('u1', null, 'first'), assistant('a1', 'u1', 'answer'),
      entry('k1', 'a1', { type: 'compaction', summary: 'The user asked for a fix.', tokensBefore: 50_000, tokensAfter: 0 }),
    ]))
    expect(of(events, 'compaction/summary')[0]?.data).toEqual({ turn: 0, messageId: 'k1', content: [{ kind: 'text', text: 'The user asked for a fix.' }] })
    expect(of(events, 'compaction/end')[0]?.data).toEqual({ trigger: 'pi', preTokens: 50_000 })
  })

  it('shows nothing for a compaction whose summary was never written', () => {
    const d = decoder()
    const w = new JournalWindow()
    for (const c of [...d.feed(new TextEncoder().encode(jsonl([entry('k1', null, { type: 'compaction', summary: '   ' })]))), ...d.finish()]) w.apply(c)
    expect(w.durable()).toEqual([])
    expect(d.stats().byKind['compaction']).toEqual({ seen: 1, mapped: 0, skipped: 1, unknown: 0 })
  })

  it('starts a fresh history at a context clear: the open turn closes', () => {
    const events = decode(jsonl([
      user('u1', null, 'before'), assistant('a1', 'u1', 'working', 'toolUse'),
      entry('x1', 'a1', { type: 'custom', customType: 'context_clear' }),
      user('u2', 'x1', 'after'),
    ]))
    expect(types(events)).toEqual([
      'turn/start', 'user/message', 'assistant/message',
      'turn/end', 'notice',
      'turn/start', 'user/message',
    ])
    expect(of(events, 'turn/end')[0]?.data.reason).toBe('unterminated')
    expect(of(events, 'notice')[0]?.data).toEqual({ kind: 'context-clear' })
  })

  it('shows a prompt that is only a picture, by its prompt and place', () => {
    const events = decode(jsonl([
      entry('u1', null, { type: 'message', message: { role: 'user', content: [{ type: 'image', mimeType: 'image/png', data: 'iVBORw0KGgo=' }] } }),
    ]))
    expect(of(events, 'user/message')[0]?.data.content).toEqual([{ kind: 'image', mediaType: 'image/png', ref: 'pi-prompt:u1:0' }])
  })

  it('addresses the image a call returned by its call id and place', () => {
    const events = decode(jsonl([
      user('u1', null, 'look at it'),
      entry('a1', 'u1', { type: 'message', message: { role: 'assistant', stopReason: 'toolUse', content: [{ type: 'toolCall', id: 'c9', name: 'read', arguments: { path: 'shot.png' } }] } }),
      entry('r1', 'a1', { type: 'message', message: { role: 'toolResult', toolCallId: 'c9', content: [{ type: 'text', text: 'Read image' }, { type: 'image', mimeType: 'image/png', data: 'AAAA' }, { type: 'image', mimeType: 'image/jpeg', data: 'BBBB' }] } }),
    ]))
    expect(of(events, 'tool/result')[0]?.data.content).toEqual([
      { kind: 'text', text: 'Read image' },
      { kind: 'image', mediaType: 'image/png', ref: 'pi:c9:0' },
      { kind: 'image', mediaType: 'image/jpeg', ref: 'pi:c9:1' },
    ])
  })

  it('finds a result the assistant record carried itself, in any provider spelling', () => {
    const events = decode(jsonl([
      user('u1', null, 'run it'),
      entry('a1', 'u1', { type: 'message', message: { role: 'assistant', stopReason: 'stop', content: [
        { type: 'toolCall', toolCallId: 'k1', toolName: 'bash', toolInput: { command: 'ls' } },
        { type: 'toolResult', callId: 'k1', output: 'a.txt', isError: true },
        { type: 'text', text: 'listed' },
      ] } }),
    ]))
    expect(of(events, 'tool/call')[0]?.data).toEqual({ turn: 0, step: 0, callId: 'k1', name: 'bash', input: { command: 'ls' } })
    expect(of(events, 'tool/result')[0]?.data).toEqual({ turn: 0, step: 0, callId: 'k1', isError: true, content: [{ kind: 'text', text: 'a.txt' }] })
    expect(types(events).slice(-1)).toEqual(['turn/end'])
  })

  it('opens a task-notification turn for a runtime notice, and skips IRC deliveries and hidden ones', () => {
    const events = decode(jsonl([
      entry('n1', null, { type: 'custom_message', customType: 'async-result', content: '<system-notice>job 3 finished</system-notice>', display: true }),
      entry('n2', 'n1', { type: 'custom_message', customType: 'irc:incoming', content: 'hi from another pane', attribution: 'agent' }),
      entry('n3', 'n2', { type: 'custom_message', customType: 'async-result', content: 'hidden', display: false }),
      entry('n4', 'n3', { type: 'custom_message', customType: 'irc:incoming', content: 'typed by a person', attribution: 'user' }),
    ]))
    const prompts = of(events, 'user/message')
    expect(prompts.map((p) => [p.data.origin, p.data.content])).toEqual([
      ['task-notification', [{ kind: 'text', text: 'job 3 finished' }]],
      ['task-notification', [{ kind: 'text', text: 'typed by a person' }]],
    ])
    expect(of(events, 'turn/start').map((e) => e.data.origin)).toEqual(['task-notification', 'task-notification'])
  })

  it('says where /tree moved the leaf (the entry tree is not rebuilt)', () => {
    const rows = [
      entry('s', null, { type: 'session', version: 3, id: 's' }),
      user('u1', 's', 'the question'),
      assistant('a-gone', 'u1', 'the abandoned answer'),
      user('u2', 's', 'the retried question'),
      assistant('a-live', 'u2', 'the answer in play'),
    ]
    const d = decoder()
    const w = new JournalWindow()
    for (const c of [...d.feed(new TextEncoder().encode(jsonl(rows))), ...d.finish()]) w.apply(c)
    const notices = of(w.durable(), 'notice')
    expect(notices.map((n) => [n.id, n.data])).toEqual([['u2:branch', { kind: 'pi-branch-moved', level: 'warning' }]])
    expect(d.checkpoint().stats.extra['branchMoves']).toBe(1)
  })

  it('names the stream after the session header', () => {
    const events = decode(jsonl([entry('0198-sess', null, { type: 'session', version: 3 }), user('u1', '0198-sess', 'hi')]))
    expect(events.every((e) => e.stream === 'pi:0198-sess')).toBe(true)
  })

  it('closes an open turn as unterminated when a new prompt arrives', () => {
    const events = decode(jsonl([user('u1', null, 'one'), assistant('a1', 'u1', 'working', 'toolUse'), user('u2', 'a1', 'two')]))
    expect(of(events, 'turn/end').map((e) => [e.id, e.data])).toEqual([['u2:close', { turn: 0, reason: 'unterminated' }]])
    expect(of(events, 'turn/start').map((e) => e.data.turn)).toEqual([0, 1])
  })

  it('counts a tool result whose call it never saw as an orphan', () => {
    const d = decoder()
    d.feed(new TextEncoder().encode(jsonl([
      user('u1', null, 'go'),
      entry('r1', 'u1', { type: 'message', message: { role: 'toolResult', toolCallId: 'nowhere', content: 'late' } }),
    ])))
    d.finish()
    expect(d.stats().orphanResults).toBe(1)
    expect(d.stats().toolResults).toBe(1)
  })

  it('opens an unknown-origin turn for an answer with no prompt before it', () => {
    const events = decode(jsonl([assistant('a1', null, 'woke up')]))
    expect(types(events)).toEqual(['turn/start', 'assistant/message', 'turn/end'])
    expect(of(events, 'turn/start')[0]?.data.origin).toBe('unknown')
  })
})

describe('pi decoder plumbing', () => {
  const whole = decode(CONVERSATION)

  it('decodes the same events for any byte split', () => {
    for (const chunk of [1, 5, 64]) expect(decode(CONVERSATION, chunk)).toEqual(whole)
  })

  it('resumes from a JSON checkpoint at every line boundary', () => {
    const bytes = new TextEncoder().encode(CONVERSATION)
    const boundaries: number[] = []
    for (let i = 0; i < bytes.length; i++) if (bytes[i] === 0x0a) boundaries.push(i + 1)
    for (const b of boundaries) {
      const first = decoder()
      const w = new JournalWindow()
      for (const c of first.feed(bytes.subarray(0, b))) w.apply(c)
      const saved = JSON.parse(JSON.stringify(first.checkpoint())) as PiState
      expect(saved.consumedTo).toBe(b)
      const resumed = decoder(saved)
      for (const c of [...resumed.feed(bytes.subarray(saved.consumedTo)), ...resumed.finish()]) w.apply(c)
      expect(w.durable()).toEqual(whole)
    }
  })

  it('counts records, a malformed line and an unknown record type', () => {
    const d = decoder()
    d.feed(new TextEncoder().encode(CONVERSATION + '{not json\n' + JSON.stringify({ type: 'label', id: 'l1', parentId: 'a2' }) + '\n'))
    d.finish()
    const st = d.stats()
    expect(st.records).toBe(conversation.length + 2)
    expect(st.malformed).toBe(1)
    expect(st.byKind['label']).toEqual({ seen: 1, mapped: 0, skipped: 0, unknown: 1 })
    expect(st.byKind['message.system']).toEqual({ seen: 1, mapped: 0, skipped: 1, unknown: 0 })
    expect(st.toolCalls).toBe(1)
    expect(st.orphanResults).toBe(0)
  })

  it('detects pi by its executable, its npm bundle entry or the status app', () => {
    expect(piReader.detect({ worker: 'w', id: 't1', argv: ['/usr/bin/pi'] })).toBe(true)
    expect(piReader.detect({ worker: 'w', id: 't1', argv: ['node', '/x/node_modules/@earendil-works/pi-coding-agent/dist/bundle/cli.js'] })).toBe(true)
    expect(piReader.detect({ worker: 'w', id: 't1', argv: ['fish'] })).toBe(false)
    expect(piReader.detect({ worker: 'w', id: 't1', app: 'pi' })).toBe(true)
    expect(isPiArgv(['pipx'])).toBe(false)
    expect(piReader.source).toBe('pi-jsonl')
    expect(piReader.echoesClientId).toBe(false)
  })

  it('locates nothing yet: binding is a later task', async () => {
    expect(await piReader.locate({ worker: 'w', id: 't1', argv: ['pi'] })).toBeUndefined()
  })
})
