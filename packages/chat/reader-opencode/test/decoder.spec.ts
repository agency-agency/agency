// The opencode decoder: the row-conversation specs of Ovis's server/opencode.test.ts @741a7f1d, restated as row-stream
// NDJSON and journal events, plus the snapshot rules (unsettled, rewrites) and every reader's invariants (any byte
// split equals one shot; a JSON checkpoint at any line resumes to the same events). Synthetic text only.
import { describe, expect, it } from 'vitest'
import { JournalWindow, textKey } from '@factory-floor/chat-model'
import type { JournalChange, JournalEvent, JournalEventMap, JournalEventType } from '@factory-floor/chat-model'
import { OpencodeDecoder, freshOpencodeState, opencodeReader } from '../src/index.ts'
import type { OpencodeState } from '../src/index.ts'

const T0 = Date.parse('2026-10-07T09:00:00Z')
const PNG = 'iVBORw0KGgo=' // the eight PNG signature bytes

type Row = [id: string, type: string, data: Record<string, unknown>]

/** Rows as the export writes them: one snapshot per line; a repeated id keeps its first seq. */
function ndjson(...rows: (Row | string)[]): string {
  const seqs = new Map<string, number>()
  return rows.map((r) => {
    if (typeof r === 'string') return r + '\n'
    const [id, type, data] = r
    if (!seqs.has(id)) seqs.set(id, 4 + 2 * seqs.size)
    return JSON.stringify({ id, seq: seqs.get(id), type, data }) + '\n'
  }).join('')
}
const user = (id: string, text: string, extra: Record<string, unknown> = {}): Row =>
  [id, 'user', { time: { created: T0 }, text, files: [], agents: [], ...extra }]
const step = (id: string, content: unknown[], extra: Record<string, unknown> = {}): Row =>
  [id, 'assistant', { time: { created: T0 + 10, completed: T0 + 20 }, agent: 'build', content, finish: 'tool-calls', ...extra }]
const answer = (id: string, text: string): Row => step(id, [{ type: 'text', text }], { finish: 'stop' })
const idle = (id: string): Row => [id, 'idle', { time: { created: T0 + 30 }, outcome: 'succeeded' }]
const tool = (name: string, state: Record<string, unknown>, id = 'call_1') =>
  ({ type: 'tool', id, name, executed: false, state, time: { created: T0, completed: T0 } })

function run(text: string, chunk?: number): { d: OpencodeDecoder; changes: JournalChange[]; events: JournalEvent[] } {
  const d = opencodeReader.createDecoder() as OpencodeDecoder
  const bytes = new TextEncoder().encode(text)
  const changes: JournalChange[] = []
  if (chunk === undefined) changes.push(...d.feed(bytes))
  else for (let i = 0; i < bytes.length; i += chunk) changes.push(...d.feed(bytes.subarray(i, i + chunk)))
  changes.push(...d.finish())
  return { d, changes, events: replay(changes) }
}
function replay(changes: readonly JournalChange[]): JournalEvent[] {
  const w = new JournalWindow()
  for (const c of changes) w.apply(c)
  return w.durable()
}
function decode(text: string, chunk?: number): JournalEvent[] { return run(text, chunk).events }
const types = (events: readonly JournalEvent[]) => events.map((e) => e.type)
function ofType<K extends JournalEventType>(events: readonly JournalEvent[], type: K): JournalEventMap[K][] {
  return events.filter((e) => e.type === type).map((e) => e.data as JournalEventMap[K])
}
function lineCuts(bytes: Uint8Array): number[] {
  const out: number[] = []
  for (let i = 0; i < bytes.length; i++) if (bytes[i] === 0x0a && i + 1 < bytes.length) out.push(i + 1)
  return out
}

describe("opencode's rows as a journal (Ovis opencodeRecord and opencodeTurns)", () => {
  it("folds a prompt's steps, with their thinking, tools and outputs, into one turn", () => {
    const events = decode(ndjson(
      user('msg_u1', 'Create hello.txt'),
      step('msg_a1', [
        { type: 'reasoning', text: 'Write it, then read it.' },
        tool('write', { status: 'completed', input: { path: 'hello.txt', content: 'hi\n' }, content: [{ type: 'text', text: 'Created file successfully: hello.txt' }] }, 'call_w'),
      ], { model: { id: 'm' } }),
      step('msg_a2', [tool('shell', { status: 'completed', input: { command: 'cat hello.txt' }, content: [{ type: 'text', text: 'hi\n' }], metadata: { exit: 0 } }, 'call_s')]),
      answer('msg_a3', 'It says hi.'),
      idle('msg_i1'),
    ))
    expect(types(events)).toEqual([
      'turn/start', 'user/message', 'assistant/message', 'tool/call', 'tool/result', 'assistant/message', 'tool/call',
      'tool/result', 'assistant/message', 'turn/end',
    ])
    expect(events.map((e) => e.seq)).toEqual(events.map((_, i) => i))
    expect(ofType(events, 'turn/start')).toEqual([{ turn: 0, origin: 'human' }])
    expect(ofType(events, 'user/message')).toEqual([{
      turn: 0, messageId: 'msg_u1', placement: 'transcript', origin: 'human',
      correlation: { textKey: textKey('Create hello.txt') }, content: [{ kind: 'text', text: 'Create hello.txt' }],
    }])
    expect(ofType(events, 'assistant/message').map((m) => [m.step, m.content])).toEqual([
      [0, [{ kind: 'reasoning', text: 'Write it, then read it.' }, { kind: 'tool-use', callId: 'call_w', name: 'write' }]],
      [1, [{ kind: 'tool-use', callId: 'call_s', name: 'shell' }]],
      [2, [{ kind: 'text', text: 'It says hi.' }]],
    ])
    expect(ofType(events, 'tool/call')).toEqual([
      { turn: 0, step: 0, callId: 'call_w', name: 'write', input: { path: 'hello.txt', content: 'hi\n' } },
      { turn: 0, step: 1, callId: 'call_s', name: 'shell', input: { command: 'cat hello.txt' } },
    ])
    expect(ofType(events, 'tool/result')).toEqual([
      { turn: 0, step: 0, callId: 'call_w', isError: false, content: [{ kind: 'text', text: 'Created file successfully: hello.txt' }] },
      { turn: 0, step: 1, callId: 'call_s', isError: false, content: [{ kind: 'text', text: 'hi\n' }] },
    ])
    // the `stop` answer ends the turn; the idle row after it adds nothing
    expect(ofType(events, 'turn/end')).toEqual([{ turn: 0, reason: 'completed' }])
    expect(events.at(-1)!.id).toBe('msg_a3:end')
    expect([events[0]!.time, events[2]!.time]).toEqual([T0, T0 + 10])
  })

  it('shows a prompt as typed, with its pasted images, and never a file by its path', () => {
    const events = decode(ndjson(
      user('msg_user1', 'expanded prompt', {
        metadata: { displayText: 'look at [Image 1] @review' },
        files: [
          { data: PNG, mime: 'image/png', source: { type: 'inline' }, name: 'clipboard' },
          { mime: 'image/png', source: { type: 'file', path: '/fixtures/shot.png' }, name: 'shot.png' },
          { data: 'PGh0bWw+', mime: 'text/html', source: { type: 'inline' } },
          { type: 'file', uri: 'data:image/webp;base64,UklGRg==', mime: 'image/webp' },
        ],
        skills: [{ id: 'review', name: 'review', text: '<skill_content>…</skill_content>' }],
      }),
      user('msg_user2', 'plain words', { metadata: { displayText: '   ' } }),
    ))
    const [first, second] = ofType(events, 'user/message')
    expect(first!.content).toEqual([
      { kind: 'image', mediaType: 'image/png', ref: 'opencode:msg_user1:0' },
      { kind: 'image', mediaType: 'image/webp', ref: 'opencode:msg_user1:1' },
      { kind: 'text', text: 'look at [Image 1] @review' },
    ])
    expect(first!.correlation).toEqual({ textKey: textKey('look at [Image 1] @review') })
    // a blank displayText falls back to the text
    expect(second!.content).toEqual([{ kind: 'text', text: 'plain words' }])
    expect(JSON.stringify(events)).not.toContain('/fixtures/shot.png')
  })

  it('skips a prompt with neither text nor images, and opens no turn for it', () => {
    const { d, events } = run(ndjson(user('msg_u0', '  ', { files: [{ mime: 'image/png', source: { type: 'file', path: '/fixtures/a.png' } }] })))
    expect(events).toEqual([])
    expect(d.stats().byKind['user']).toEqual({ seen: 1, mapped: 0, skipped: 1, unknown: 0 })
    expect(d.stats().turnsOpenAtEnd).toBe(0)
  })

  it('marks a failed call and a non-zero exit as errors, with the error message as the output', () => {
    const events = decode(ndjson(
      user('msg_u1', 'fetch and check'),
      step('msg_step1', [
        tool('webfetch', { status: 'error', input: { url: 'https://example.com/' }, error: { type: 'unknown', message: '401 GET https://example.com/' } }, 'call_f'),
        tool('shell', { status: 'completed', input: { command: 'false' }, content: [{ type: 'text', text: '' }], metadata: { exit: 1 } }, 'call_x'),
        tool('read', { status: 'completed', input: { path: 'notes.txt' }, content: [{ type: 'text', text: 'contents' }], metadata: { exit: 0 } }, 'call_r'),
      ]),
    ))
    expect(ofType(events, 'tool/result').map((r) => [r.callId, r.isError, r.content])).toEqual([
      ['call_f', true, [{ kind: 'text', text: '401 GET https://example.com/' }]],
      ['call_x', true, []],
      ['call_r', false, [{ kind: 'text', text: 'contents' }]],
    ])
  })

  it("records each call when it is made, and its result only once it completed or failed", () => {
    const todos = (done: number) => ({ todos: ['a', 'b'].map((content, i) => ({ content, status: i < done ? 'completed' : 'pending', priority: 'medium' })) })
    const { d, events } = run(ndjson(
      user('msg_u1', 'plan it'),
      step('msg_a1', [
        tool('todowrite', { status: 'completed', input: todos(1), content: [{ type: 'text', text: '[]' }] }, 'call_a'),
        tool('todowrite', { status: 'running', input: todos(2), content: [] }, 'call_b'),
        tool('todowrite', { status: 'pending', input: {}, content: [] }, 'call_c'),
        tool('todowrite', { status: 'error', input: todos(2), error: { type: 'unknown', message: 'invalid' } }, 'call_d'),
        // opencode 2 still streaming the call's input
        { type: 'tool', id: 'call_e', name: 'todowrite', state: { status: 'streaming', input: '' }, time: { created: T0 } },
      ]),
    ))
    expect(ofType(events, 'tool/call').map((c) => c.callId)).toEqual(['call_a', 'call_b', 'call_c', 'call_d', 'call_e'])
    expect(ofType(events, 'tool/call')[4]!.input).toBe('')
    expect(ofType(events, 'tool/result').map((r) => [r.callId, r.isError, r.content])).toEqual([
      ['call_a', false, [{ kind: 'text', text: '[]' }]],
      ['call_d', true, [{ kind: 'text', text: 'invalid' }]],
    ])
    expect([d.stats().toolCalls, d.stats().toolResults, d.stats().orphanResults]).toEqual([5, 2, 0])
  })

  it('gives a call without a usable id one from its row and place', () => {
    const events = decode(ndjson(step('msg_a1', [
      { type: 'text', text: 'two reads' },
      { type: 'tool', name: 'read', state: { status: 'pending', input: { path: 'a' } } },
      tool('read', { status: 'pending', input: { path: 'b' } }, 'call_same'),
      tool('read', { status: 'pending', input: { path: 'c' } }, 'call_same'),
      { type: 'tool', id: 7, state: { status: 'pending' } }, // no name: not a call
    ])))
    expect(ofType(events, 'tool/call').map((c) => c.callId)).toEqual(['msg_a1:1', 'call_same', 'msg_a1:3'])
    expect(ofType(events, 'assistant/message')[0]!.content.map((b) => b.kind)).toEqual(['text', 'tool-use', 'tool-use', 'tool-use'])
    expect(new Set(events.map((e) => e.id)).size).toBe(events.length)
  })

  it("offers a tool's pictures by their place among the message's images", () => {
    const events = decode(ndjson(step('msg_pics', [
      tool('read', { status: 'completed', input: { path: 'a.png' }, content: [{ type: 'text', text: 'Image read successfully' }, { type: 'file', uri: `data:image/png;base64,${PNG}`, mime: 'image/png' }] }, 'call_1'),
      tool('read', { status: 'completed', input: { path: 'b.txt' }, content: [{ type: 'file', uri: 'data:text/plain;base64,aGk=', mime: 'text/plain' }] }, 'call_2'),
      tool('read', { status: 'completed', input: { path: 'c.webp' }, content: [{ type: 'file', uri: 'data:image/webp;base64,UklGRg==', mime: 'image/webp' }] }, 'call_3'),
    ])))
    expect(ofType(events, 'tool/result').map((r) => r.content)).toEqual([
      [{ kind: 'text', text: 'Image read successfully' }, { kind: 'image', mediaType: 'image/png', ref: 'opencode:msg_pics:0' }],
      [],
      [{ kind: 'image', mediaType: 'image/webp', ref: 'opencode:msg_pics:1' }],
    ])
  })

  it("shows a subagent's answer without opencode's tag", () => {
    const events = decode(ndjson(step('msg_call', [{
      type: 'tool', name: 'subagent', id: 'call_sub',
      state: {
        status: 'completed', input: { agent: 'explore', description: 'Scan', prompt: 'scan it' },
        content: [{ type: 'text', text: '<subagent sessionID="ses_child" state="completed">\nAll clear.\n</subagent>' }],
        metadata: { sessionID: 'ses_child', status: 'completed' },
      },
    }])))
    expect(ofType(events, 'tool/result')[0]!.content).toEqual([{ kind: 'text', text: 'All clear.' }])
  })

  it('says why a step failed: an api-error attempt and an error turn end, with no empty message', () => {
    const events = decode(ndjson(
      user('msg_u1', 'go'),
      ['msg_fail', 'assistant', { time: { created: T0 + 1 }, content: [], finish: 'error', error: { type: 'api', message: 'Rate limited' } }],
    ))
    expect(types(events)).toEqual(['turn/start', 'user/message', 'assistant/attempt', 'turn/end'])
    expect(ofType(events, 'assistant/attempt')).toEqual([{ turn: 0, step: 0, outcome: 'api-error', detail: 'Rate limited' }])
    expect(ofType(events, 'turn/end')).toEqual([{ turn: 0, reason: 'error', detail: 'Rate limited' }])
  })

  it('ends a turn Esc interrupted as interrupted, keeping what the step had said', () => {
    const events = decode(ndjson(
      user('msg_u1', 'go'),
      ['msg_abort', 'assistant', { time: { created: T0 + 1 }, content: [{ type: 'text', text: 'partial' }], finish: 'error', error: { type: 'aborted', message: 'Step interrupted' } }],
    ))
    expect(types(events)).toEqual(['turn/start', 'user/message', 'assistant/message', 'turn/end'])
    expect(ofType(events, 'assistant/message')[0]!.content).toEqual([{ kind: 'text', text: 'partial' }])
    expect(ofType(events, 'turn/end')).toEqual([{ turn: 0, reason: 'interrupted' }])
  })

  it('ends a turn at idle when no step finished with stop', () => {
    const { d, events } = run(ndjson(
      user('msg_u1', 'one'),
      step('msg_a1', [tool('shell', { status: 'completed', input: { command: 'true' }, content: [] }, 'call_1')]),
      idle('msg_i1'),
      user('msg_u2', 'two'),
      answer('msg_a2', 'done'),
      idle('msg_i2'),
    ))
    expect(events.filter((e) => e.type === 'turn/end').map((e) => [e.id, e.data])).toEqual([
      ['msg_i1:end', { turn: 0, reason: 'completed' }],
      ['msg_a2:end', { turn: 1, reason: 'completed' }],
    ])
    expect(d.stats().byKind['idle']).toEqual({ seen: 2, mapped: 1, skipped: 1, unknown: 0 })
  })

  it('closes a turn no row ended when the next prompt opens one, and opens a turn for a step with no prompt', () => {
    const { d, events } = run(ndjson(
      answer('msg_a0', 'left over'),
      user('msg_u1', 'one'),
      step('msg_a1', [{ type: 'text', text: 'working' }]),
      user('msg_u2', 'two'),
    ))
    expect(ofType(events, 'turn/start')).toEqual([{ turn: 0, origin: 'unknown' }, { turn: 1, origin: 'human' }, { turn: 2, origin: 'human' }])
    expect(events.filter((e) => e.type === 'turn/end').map((e) => [e.id, e.data])).toEqual([
      ['msg_a0:end', { turn: 0, reason: 'completed' }],
      ['msg_u2:end', { turn: 1, reason: 'unterminated' }],
    ])
    expect(d.stats().turnsOpenAtEnd).toBe(1)
  })

  it("puts what woke the model in the user's seat, as a task-notification turn", () => {
    const events = decode(ndjson(
      user('msg_u1', 'run it in the background'),
      answer('msg_a1', 'Started.'),
      idle('msg_i1'),
      ['msg_s1', 'synthetic', {
        metadata: { source: 'shell', shellID: 'sh_1', jobID: 'sh_1', state: 'completed', exit: 0 }, time: { created: T0 + 3 },
        text: '<shell id="sh_1" state="completed" command="sleep 30 && echo ok">\nok\n\n</shell>', description: 'sleep 30 && echo ok',
      }],
      answer('msg_a2', 'It printed ok.'),
      ['msg_s2', 'synthetic', {
        metadata: { source: 'subagent', childID: 'ses_child', agent: 'web-search', state: 'completed' }, time: { created: T0 + 5 },
        text: '<subagent sessionID="ses_child" state="completed" description="Find sources">\nThree sources.\n</subagent>', description: 'Find sources',
      }],
      answer('msg_a3', 'The subagent found three.'),
    ))
    expect(ofType(events, 'turn/start').map((t) => t.origin)).toEqual(['human', 'task-notification', 'task-notification'])
    expect(ofType(events, 'user/message').map((m) => [m.origin, m.correlation, m.content])).toEqual([
      ['human', { textKey: textKey('run it in the background') }, [{ kind: 'text', text: 'run it in the background' }]],
      ['task-notification', {}, [{ kind: 'text', text: 'sleep 30 && echo ok\nok' }]],
      ['task-notification', {}, [{ kind: 'text', text: 'Find sources\nThree sources.' }]],
    ])
    expect(ofType(events, 'turn/end').map((t) => [t.turn, t.reason])).toEqual([[0, 'completed'], [1, 'completed'], [2, 'completed']])
  })

  it('skips the echo of a ! command, which its shell row shows, and a synthetic row with nothing to show', () => {
    const { d, events } = run(ndjson(
      ['msg_s1', 'synthetic', { metadata: { source: 'shell', shellID: 'sh_2', state: 'completed', exit: 0 }, time: { created: T0 }, text: 'The following shell command was executed by the user:\n<shell id="sh_2">\ndiff\n</shell>' }],
      ['msg_s2', 'synthetic', { metadata: {}, time: { created: T0 }, text: '<shell id="sh_3">\n</shell>' }],
    ))
    expect(events).toEqual([])
    expect(d.stats().byKind['synthetic']).toEqual({ seen: 2, mapped: 0, skipped: 2, unknown: 0 })
  })

  it('shows a command the user ran, with its output, and leaves instructions and switches out', () => {
    const { d, events } = run(ndjson(
      ['msg_sh1', 'shell', { metadata: { background: true }, time: { created: T0 }, shellID: 'sh_2', command: 'git diff', status: 'exited', exit: 0, output: { output: 'diff --git a/x b/x\n', size: 19, truncated: false } }],
      ['msg_sys', 'system', { metadata: { notice: 'instructions' }, time: { created: T0 + 2 }, text: 'New instructions apply', description: 'Instructions updated' }],
      ['msg_ag', 'agent-switched', { time: { created: T0 + 3 }, agent: 'plan', previous: 'build' }],
      ['msg_mo', 'model-switched', { time: { created: T0 + 4 }, model: { id: 'other' }, previous: { id: 'm' } }],
      user('msg_u1', 'commit it'),
      // a Windows shell ends its lines with \r\n
      ['msg_sh2', 'shell', { time: { created: T0 + 6 }, command: 'dir', output: { output: 'a.txt\r\nb.txt\r\n' } }],
      ['msg_sh3', 'shell', { time: { created: T0 + 7 }, command: 'true', output: { output: '' } }],
    ))
    expect(types(events)).toEqual(['command/run', 'command/done', 'turn/start', 'user/message', 'command/run', 'command/done', 'command/run'])
    expect(ofType(events, 'command/run')[0]).toEqual({ kind: 'bash', messageId: 'msg_sh1', content: [{ kind: 'text', text: 'git diff' }], command: 'git diff' })
    expect(ofType(events, 'command/done')).toEqual([
      { kind: 'bash', messageId: 'msg_sh1', content: [{ kind: 'text', text: 'diff --git a/x b/x' }], stdout: 'diff --git a/x b/x' },
      { kind: 'bash', messageId: 'msg_sh2', content: [{ kind: 'text', text: 'a.txt\r\nb.txt' }], stdout: 'a.txt\r\nb.txt' },
    ])
    for (const k of ['system', 'agent-switched', 'model-switched']) expect(d.stats().byKind[k]).toEqual({ seen: 1, mapped: 0, skipped: 1, unknown: 0 })
    // what the model was told stays out of the journal
    expect(JSON.stringify(events)).not.toContain('New instructions')
  })

  it('marks where the conversation was compacted, and skips a compaction that failed', () => {
    const events = decode(ndjson(
      ['msg_c1', 'compaction', { time: { created: T0 }, status: 'completed', reason: 'manual', summary: '## Objective\n- tests' }],
      ['msg_c2', 'compaction', { time: { created: T0 + 1 }, status: 'failed', reason: 'auto' }],
    ))
    expect(events.map((e) => [e.type, e.id, e.data])).toEqual([
      ['compaction/summary', 'msg_c1', { turn: 0, messageId: 'msg_c1', content: [{ kind: 'text', text: '## Objective\n- tests' }] }],
      ['compaction/end', 'msg_c1:end', { trigger: 'opencode' }],
    ])
  })

  it('names the model, the usage and the stop reason of a step when it has them', () => {
    const events = decode(ndjson(
      step('msg_a1', [{ type: 'text', text: 'one' }], { modelID: 'model-a', model: { id: 'model-b' }, tokens: { input: 10, output: 5, reasoning: 1, cache: { read: 100, write: 0 } } }),
      step('msg_a2', [{ type: 'text', text: 'two' }], { model: { id: 'model-b', variant: 'default' }, finish: 'length' }),
      ['msg_a3', 'assistant', { time: { created: T0, completed: T0 + 1 }, content: [{ type: 'text', text: 'three' }] }],
    ))
    const [a1, a2, a3] = ofType(events, 'assistant/message')
    expect(a1).toMatchObject({ model: 'model-a', stopReason: 'tool-calls', usage: { input: 10, output: 5, reasoning: 1 } })
    expect([a2!.model, a2!.stopReason, a2!.usage]).toEqual(['model-b', 'length', undefined])
    expect(Object.keys(a3!)).toEqual(['turn', 'step', 'messageId', 'content'])
  })
})

describe('row snapshots', () => {
  const streaming = ndjson(
    user('msg_u1', 'write it'),
    ['msg_a1', 'assistant', { time: { created: T0 + 1 }, content: [{ type: 'text', text: 'Wri' }] }],
    ['msg_a1', 'assistant', { time: { created: T0 + 1 }, content: [{ type: 'text', text: 'Writing' }] }],
    ['msg_a1', 'assistant', { time: { created: T0 + 1, completed: T0 + 2 }, content: [{ type: 'text', text: 'Writing done' }], finish: 'stop' }],
  )

  it('emits a streaming step once, when it settles, and keeps its latest snapshot until then', () => {
    const { d, events } = run(streaming)
    expect(ofType(events, 'assistant/message').map((m) => m.content)).toEqual([[{ kind: 'text', text: 'Writing done' }]])
    expect(d.stats().extra['unsettledSnapshots']).toBe(2)
    expect(d.stats().byKind['assistant']).toEqual({ seen: 3, mapped: 1, skipped: 2, unknown: 0 })
    expect(d.stats().pendingAttemptsAtEnd).toBe(0)

    const bytes = new TextEncoder().encode(streaming)
    const cut = lineCuts(bytes)[2]!
    const early = new OpencodeDecoder(freshOpencodeState('opencode:test'))
    expect(replay([...early.feed(bytes.subarray(0, cut)), ...early.finish()]).map((e) => e.type)).toEqual(['turn/start', 'user/message'])
    expect(early.checkpoint().rows['msg_a1']).toEqual({ type: 'assistant', done: false, latest: { time: { created: T0 + 1 }, content: [{ type: 'text', text: 'Writing' }] } })
    expect(early.stats().pendingAttemptsAtEnd).toBe(1)
  })

  it('emits the result a rewrite completes, once, at the step that made the call', () => {
    const running = tool('shell', { status: 'running', input: { command: 'make' }, content: [] }, 'call_s')
    const finished = tool('shell', { status: 'completed', input: { command: 'make' }, content: [{ type: 'text', text: 'ok' }], metadata: { exit: 0 } }, 'call_s')
    const { d, events } = run(ndjson(
      user('msg_u1', 'build'),
      step('msg_a1', [running]),
      step('msg_a1', [finished]),
      step('msg_a1', [finished]),
      answer('msg_a2', 'built'),
    ))
    expect(types(events)).toEqual(['turn/start', 'user/message', 'assistant/message', 'tool/call', 'tool/result', 'assistant/message', 'turn/end'])
    expect(events.filter((e) => e.type === 'tool/result').map((e) => [e.id, e.data])).toEqual([
      ['msg_a1:result:call_s', { turn: 0, step: 0, callId: 'call_s', isError: false, content: [{ kind: 'text', text: 'ok' }] }],
    ])
    expect(ofType(events, 'assistant/message').map((m) => m.step)).toEqual([0, 1])
    expect(d.stats().extra['rewrites']).toBe(2)
    expect(d.stats().byKind['assistant']).toEqual({ seen: 4, mapped: 3, skipped: 1, unknown: 0 })
    expect([d.stats().toolCalls, d.stats().toolResults, d.stats().orphanResults]).toEqual([1, 1, 0])
  })

  it('ignores a repeated prompt, idle or synthetic row; a shell or compaction row adds only what it lacked', () => {
    const wake = { metadata: { source: 'shell', jobID: 'sh_1' }, time: { created: T0 }, text: 'done', description: 'job' }
    const { d, events } = run(ndjson(
      user('msg_u1', 'first words'),
      user('msg_u1', 'other words'),
      idle('msg_i1'),
      idle('msg_i1'),
      ['msg_s1', 'synthetic', wake],
      ['msg_s1', 'synthetic', { ...wake, text: 'again' }],
      ['msg_sh1', 'shell', { time: { created: T0 }, command: 'make', status: 'running' }],
      ['msg_sh1', 'shell', { time: { created: T0 }, command: 'make', status: 'exited', output: { output: 'built\n' } }],
      ['msg_sh1', 'shell', { time: { created: T0 }, command: 'make', status: 'exited', output: { output: 'built\n' } }],
      ['msg_c1', 'compaction', { time: { created: T0 }, status: 'running' }],
      ['msg_c1', 'compaction', { time: { created: T0 }, status: 'completed', summary: 'S' }],
      ['msg_c1', 'compaction', { time: { created: T0 }, status: 'completed', summary: 'S' }],
    ))
    expect(types(events)).toEqual([
      'turn/start', 'user/message', 'turn/end', 'turn/start', 'user/message', 'command/run', 'command/done',
      'compaction/summary', 'compaction/end',
    ])
    expect(ofType(events, 'user/message').map((m) => m.content)).toEqual([[{ kind: 'text', text: 'first words' }], [{ kind: 'text', text: 'job\ndone' }]])
    expect(ofType(events, 'command/done')[0]!.stdout).toBe('built')
    expect(ofType(events, 'compaction/summary')[0]!.turn).toBe(1)
    expect(d.stats().extra['rewrites']).toBe(7)
  })
})

describe('reader invariants', () => {
  const FULL = ndjson(
    user('msg_u1', 'Create hello.txt', { files: [{ data: PNG, mime: 'image/png', source: { type: 'inline' } }] }),
    ['msg_a1', 'assistant', { time: { created: T0 + 10 }, content: [{ type: 'reasoning', text: 'Write' }] }],
    step('msg_a1', [{ type: 'reasoning', text: 'Write it.' }, tool('write', { status: 'running', input: { path: 'hello.txt' } }, 'call_w')], { modelID: 'm', tokens: { input: 3 } }),
    step('msg_a1', [{ type: 'reasoning', text: 'Write it.' }, tool('write', { status: 'completed', input: { path: 'hello.txt' }, content: [{ type: 'text', text: 'Created' }] }, 'call_w')], { modelID: 'm' }),
    step('msg_a2', [tool('shell', { status: 'completed', input: { command: 'false' }, content: [], metadata: { exit: 1 } }, 'call_s')]),
    'this line is not JSON',
    answer('msg_a3', 'It says hi.'),
    idle('msg_i1'),
    ['msg_sh1', 'shell', { time: { created: T0 + 40 }, command: 'ls', status: 'running' }],
    ['msg_sh1', 'shell', { time: { created: T0 + 40 }, command: 'ls', status: 'exited', output: { output: 'hello.txt\n' } }],
    ['msg_s1', 'synthetic', { metadata: { source: 'subagent', childID: 'ses_c' }, time: { created: T0 + 50 }, text: '<subagent state="completed">\nFound it.\n</subagent>', description: 'Search' }],
    ['msg_x1', 'hologram', { time: { created: T0 + 51 } }],
    ['msg_fail', 'assistant', { time: { created: T0 + 60 }, content: [], finish: 'error', error: { type: 'api', message: 'Rate limited' } }],
    ['msg_c1', 'compaction', { time: { created: T0 + 70 }, status: 'completed', summary: 'Summary.' }],
    user('msg_u2', 'again'),
    ['msg_ab', 'assistant', { time: { created: T0 + 80 }, content: [{ type: 'text', text: 'partial' }], error: { type: 'aborted' } }],
    user('msg_u3', 'last'),
    ['msg_a9', 'assistant', { time: { created: T0 + 90 }, content: [{ type: 'text', text: 'still streaming' }] }],
  )

  it('decodes the same events for chunk sizes 1, 5 and 64 as in one shot', () => {
    const whole = decode(FULL)
    expect(types(whole)).toEqual([
      'turn/start', 'user/message', 'assistant/message', 'tool/call', 'tool/result', 'assistant/message', 'tool/call',
      'tool/result', 'assistant/message', 'turn/end', 'command/run', 'command/done', 'turn/start', 'user/message',
      'assistant/attempt', 'turn/end', 'compaction/summary', 'compaction/end', 'turn/start', 'user/message',
      'assistant/message', 'turn/end', 'turn/start', 'user/message',
    ]) // msg_a9 is still streaming at the end: nothing yet
    expect(new Set(whole.map((e) => e.id)).size).toBe(whole.length)
    for (const chunk of [1, 5, 64]) expect(decode(FULL, chunk)).toEqual(whole)
  })

  it('resumes from a JSON checkpoint at every line boundary to the same events, seq numbers included', () => {
    const { d: wholeDecoder, events: whole } = run(FULL)
    const bytes = new TextEncoder().encode(FULL)
    const cuts = lineCuts(bytes)
    expect(cuts.length).toBe(FULL.split('\n').length - 2)
    for (const b of cuts) {
      const first = opencodeReader.createDecoder()
      const a = first.feed(bytes.subarray(0, b))
      const saved: OpencodeState = JSON.parse(JSON.stringify(first.checkpoint()))
      expect(saved.consumedTo).toBe(b)
      const second = opencodeReader.createDecoder(saved)
      const rest = [...second.feed(bytes.subarray(saved.consumedTo)), ...second.finish()]
      expect(replay([...a, ...rest])).toEqual(whole)
      expect(second.stats()).toEqual(wholeDecoder.stats())
    }
  })

  it('counts rows, a malformed line, an unknown type, a row without an id and an export out of seq order', () => {
    const rows = [
      JSON.stringify({ id: 'msg_u1', seq: 10, type: 'user', data: { time: { created: T0 }, text: 'hi' } }),
      'not json at all',
      '[1, 2]',
      '',
      JSON.stringify({ id: 'msg_x', seq: 11, type: 'hologram', data: {} }),
      JSON.stringify({ seq: 12, type: 'user', data: { text: 'no id' } }),
      JSON.stringify({ id: 'msg_u0', seq: 3, type: 'user', data: { text: 'late' } }),
    ].join('\n') + '\n'
    const { d, events } = run(rows)
    const st = d.stats()
    expect([st.records, st.malformed, st.bytes]).toEqual([6, 2, new TextEncoder().encode(rows).length])
    expect(st.byKind['hologram']).toEqual({ seen: 1, mapped: 0, skipped: 0, unknown: 1 })
    expect(st.byKind['user']).toEqual({ seen: 3, mapped: 2, skipped: 1, unknown: 0 })
    expect(st.extra).toMatchObject({ rowsWithoutId: 1, seqBackwards: 1 })
    expect(st.events).toEqual({ 'turn/start': 2, 'user/message': 2, 'turn/end': 1 })
    expect(ofType(events, 'user/message').map((m) => m.messageId)).toEqual(['msg_u1', 'msg_u0'])
  })

  it('detects opencode by its binary or its reported app, and locates nothing yet', async () => {
    const probe = { worker: 'w1', id: 't1' }
    expect(opencodeReader.detect({ ...probe, argv: ['opencode'] })).toBe(true)
    expect(opencodeReader.detect({ ...probe, argv: ['/opt/bin/opencode', '--continue'] })).toBe(true)
    expect(opencodeReader.detect({ ...probe, app: 'opencode' })).toBe(true)
    expect(opencodeReader.detect({ ...probe, argv: ['fish'] })).toBe(false)
    expect(opencodeReader.detect({ ...probe, argv: ['opencode-helper'] })).toBe(false)
    expect(opencodeReader.detect(probe)).toBe(false)
    expect(await opencodeReader.locate({ ...probe, argv: ['opencode'] })).toBeUndefined()
    expect([opencodeReader.harness, opencodeReader.source, opencodeReader.echoesClientId]).toEqual(['opencode', 'opencode-rows', false])
  })
})
