// One spec per mapping rule of project.ts: journal entries in, Ovis cards out. Synthetic text only.
import { describe, expect, it } from 'vitest'
import { entriesToTurns, projectEntries, TOOL_OUTPUT_CHARS } from '../src/index.ts'
import { failedText } from '../src/project.ts'
import type { ConversationPart, JournalEntry } from '../src/index.ts'
import { J, iso, text } from './helpers/journal.ts'

type Tool = Extract<ConversationPart, { kind: 'tool' }>
const tools = (entries: JournalEntry[]): Tool[] => entriesToTurns(entries).flatMap(t => t.parts).filter((p): p is Tool => p.kind === 'tool')

describe('user/message', () => {
  it('opens a user turn with image parts first, then one text part', () => {
    const j = new J()
    const turns = entriesToTurns([
      j.start(1),
      j.user(1, '', { content: [text('look at'), { kind: 'image', mediaType: 'image/png', ref: 'inline:abc' }, text('this')] }),
    ])
    expect(turns).toEqual([{
      role: 'user', ts: iso(j.time),
      parts: [{ kind: 'image', media_type: 'image/png', ref: 'inline:abc' }, { kind: 'text', text: 'look at\nthis' }],
    }])
  })

  it('keeps a queued prompt as its text plus the notice "queued while working"', () => {
    const j = new J()
    const [turn] = entriesToTurns([j.start(1, 'queued'), j.user(1, 'later please', { placement: 'queued', origin: 'queued' })])
    expect(turn?.parts).toEqual([{ kind: 'text', text: 'later please' }, { kind: 'notice', text: 'queued while working', source: 'queued' }])
  })

  it('draws a steering prompt as its own user turn and starts a new assistant turn after it', () => {
    const j = new J()
    const turns = entriesToTurns([
      j.start(1), j.user(1, 'go'), j.say(1, [text('working')]),
      j.user(1, 'also this', { placement: 'steering' }), j.say(1, [text('done both')]), j.end(1),
    ])
    expect(turns.map(t => t.role)).toEqual(['user', 'assistant', 'user', 'assistant'])
    expect(turns[2]?.parts).toEqual([{ kind: 'text', text: 'also this' }, { kind: 'notice', text: 'sent while working', source: 'steering' }])
    expect(turns[3]?.parts).toEqual([{ kind: 'text', text: 'done both', phase: 'final_answer' }])
  })

  it('turns a prompt that is only hc notes into those notices, a turn each, with distinct anchors', () => {
    const j = new J()
    const p = projectEntries([j.start(1), j.user(1, '<hc>t3 exited (signal 1)</hc>\n<hc>t4 is blocked (waiting)</hc>', {}, 'u1')])
    expect(p.turns.map(t => t.parts)).toEqual([
      [{ kind: 'notice', text: 't3 exited (signal 1)', source: 'hc' }],
      [{ kind: 'notice', text: 't4 is blocked (waiting)', source: 'hc' }],
    ])
    expect(p.anchors).toEqual(['u1', 'u1#1'])
  })

  it('draws a task notification and a relayed prompt as notices, and skips an empty prompt', () => {
    const j = new J()
    const turns = entriesToTurns([
      j.user(1, '<task-notification>done</task-notification>', { origin: 'task-notification' }),
      j.user(2, 'from the lead', { origin: 'relay' }),
      j.user(3, '   '),
    ])
    expect(turns.map(t => t.parts)).toEqual([
      [{ kind: 'notice', text: '<task-notification>done</task-notification>', source: 'task-notification' }],
      [{ kind: 'notice', text: 'from the lead', source: 'relay' }],
    ])
  })
})

describe('assistant/message', () => {
  it('merges the messages of one journal turn into one assistant turn, commentary then final_answer, end_ts at turn/end', () => {
    const j = new J()
    const entries = [j.start(1), j.user(1, 'hi'), j.say(1, [text('first')]), j.say(1, [text('second')])]
    const working = entriesToTurns(entries)
    expect(working[1]?.parts).toEqual([{ kind: 'text', text: 'first', phase: 'commentary' }, { kind: 'text', text: 'second', phase: 'commentary' }])
    entries.push(j.end(1))
    const done = entriesToTurns(entries)
    expect(done).toHaveLength(2)
    expect(done[1]).toEqual({
      role: 'assistant', ts: iso(j.time - 2000), end_ts: iso(j.time),
      parts: [{ kind: 'text', text: 'first', phase: 'commentary' }, { kind: 'text', text: 'second', phase: 'final_answer' }],
    })
  })

  it('takes a message that stops with end_turn and calls no tool as the answer before turn/end', () => {
    const j = new J()
    const turns = entriesToTurns([j.start(1), j.user(1, 'q'), j.say(1, [text('a')], { stopReason: 'end_turn' })])
    expect(turns[1]?.parts).toEqual([{ kind: 'text', text: 'a', phase: 'final_answer' }])
  })

  it('never takes a message that called a tool for the answer, and demotes an earlier answer when work goes on', () => {
    const j = new J()
    const turns = entriesToTurns([
      j.start(1), j.user(1, 'q'),
      j.say(1, [text('early')], { stopReason: 'end_turn' }),
      j.say(1, [text('checking'), { kind: 'tool-use', callId: 'c1', name: 'Bash' }]),
      j.end(1),
    ])
    expect(turns[1]?.parts.filter(p => p.kind === 'text')).toEqual([
      { kind: 'text', text: 'early', phase: 'commentary' }, { kind: 'text', text: 'checking', phase: 'commentary' },
    ])
  })

  it('maps reasoning to a thinking part, keeps redacted reasoning as an empty one, and drops empty text', () => {
    const j = new J()
    const turns = entriesToTurns([j.start(1), j.say(1, [{ kind: 'reasoning', text: 'hmm' }, { kind: 'reasoning', text: '', redacted: true }, text(''), { kind: 'reasoning', text: '' }])])
    expect(turns[0]?.parts).toEqual([{ kind: 'thinking', text: 'hmm' }, { kind: 'thinking', text: '' }])
  })

  it('feeds model and context use into the metadata, and session/title into the title', () => {
    const j = new J()
    const p = projectEntries([
      j.say(1, [text('a')], { model: 'claude-test-1', usage: { input_tokens: 5, cache_creation_input_tokens: 10, cache_read_input_tokens: 100, output_tokens: 7 } }),
      j.say(1, [text('b')], { model: '<synthetic>' }),
      j.e('session/title', { title: 'Fix the build' }),
    ])
    expect(p.metadata).toEqual({ model: 'claude-test-1', reasoning_effort: null, context: { used: 115, window: null } })
    expect(p.title).toBe('Fix the build')
  })

  it('feeds settings/change into model, reasoning_effort, permission_mode, provider and the context window', () => {
    const j = new J()
    const p = projectEntries([
      j.e('settings/change', { key: 'model', value: 'gpt-test' }),
      j.e('settings/change', { key: 'effort', value: 'undefined' }),
      j.e('settings/change', { key: 'effort', value: 'high' }),
      j.e('settings/change', { key: 'permission_mode', value: 'acceptEdits' }),
      j.e('settings/change', { key: 'provider', value: 'openai' }),
      j.e('settings/change', { key: 'model_context_window', value: 272000 }),
      j.say(1, [text('a')], { usage: { input_tokens: 9 } }),
      j.e('settings/change', { key: 'model/selection', value: { model: 'dsh-test', reasoningEffort: 'max' } }),
      j.e('settings/change', { key: 'sandbox', value: 'workspace-write' }),
    ])
    expect(p.metadata).toEqual({
      model: 'dsh-test', reasoning_effort: 'max', permission_mode: 'acceptEdits', provider: 'openai', context: { used: 9, window: 272000 },
    })
  })
})

describe('tools', () => {
  it('makes a pending tool part at the tool-use block and fills it from tool/call: name, summary, input', () => {
    const j = new J()
    const turns = entriesToTurns([
      j.start(1), j.user(1, 'q'),
      j.say(1, [text('let me look'), { kind: 'tool-use', callId: 'c1', name: 'Bash' }, text('and read')]),
      j.call(1, 'c1', 'Bash', { command: 'ls -la', description: 'List files' }),
    ])
    expect(turns[1]?.parts).toEqual([
      { kind: 'text', text: 'let me look', phase: 'commentary' },
      { kind: 'tool', name: 'Bash', summary: 'List files', input: '{\n  "command": "ls -la",\n  "description": "List files"\n}', output: '', call_id: 'c1', state: 'pending' },
      { kind: 'text', text: 'and read', phase: 'commentary' },
    ])
  })

  it('makes the tool part from tool/call alone when no tool-use block named it', () => {
    const j = new J()
    expect(tools([j.start(1), j.call(1, 'c9', 'Read', { file_path: '/etc/hostname' })])).toEqual([
      { kind: 'tool', name: 'Read', summary: '/etc/hostname', input: '{\n  "file_path": "/etc/hostname"\n}', output: '', call_id: 'c9', state: 'pending' },
    ])
  })

  it('matches tool/result by call id: output, state ok or error, the error flag', () => {
    const j = new J()
    const parts = tools([
      j.start(1),
      j.say(1, [{ kind: 'tool-use', callId: 'a', name: 'Bash' }, { kind: 'tool-use', callId: 'b', name: 'Bash' }]),
      j.call(1, 'a', 'Bash', { command: 'true' }), j.call(1, 'b', 'Bash', { command: 'false' }),
      j.result(1, 'b', 'exit 1', true), j.result(1, 'a', 'fine'),
    ])
    expect(parts.map(p => [p.call_id, p.output, p.state, p.error])).toEqual([['a', 'fine', 'ok', undefined], ['b', 'exit 1', 'error', true]])
  })

  it('trims a long output to TOOL_OUTPUT_CHARS with output_ref and output_size, and keeps result images', () => {
    const j = new J()
    const [part] = tools([
      j.start(1), j.call(1, 'c1', 'Bash', { command: 'yes' }),
      j.e('tool/result', { turn: 1, step: 1, callId: 'c1', isError: false, content: [text('y'.repeat(TOOL_OUTPUT_CHARS + 10)), { kind: 'image', mediaType: 'image/png', ref: 'inline:i1' }] }),
    ])
    expect(part?.output).toBe(`${'y'.repeat(TOOL_OUTPUT_CHARS)}\n… trimmed`)
    expect(part?.output_ref).toBe('c1')
    expect(part?.output_size).toBe(TOOL_OUTPUT_CHARS + 10)
    expect(part?.images).toEqual([{ media_type: 'image/png', ref: 'inline:i1' }])
  })

  it('sets edits for Edit, MultiEdit and Write when the result is ok, and none when it failed', () => {
    const j = new J()
    const parts = tools([
      j.start(1),
      j.call(1, 'e', 'Edit', { file_path: '/a.ts', old_string: 'x = 1', new_string: 'x = 2' }),
      j.call(1, 'w', 'Write', { file_path: '/b.ts', content: 'export {}\n' }),
      j.call(1, 'm', 'MultiEdit', { file_path: '/c.ts', edits: [{ old_string: 'a', new_string: 'b' }, { old_string: 'c', new_string: 'd' }] }),
      j.call(1, 'f', 'Edit', { file_path: '/d.ts', old_string: 'p', new_string: 'q' }),
      j.result(1, 'e', 'ok'), j.result(1, 'w', 'ok'), j.result(1, 'm', 'ok'), j.result(1, 'f', 'no match', true),
    ])
    expect(parts.map(p => p.edits)).toEqual([
      [{ path: '/a.ts', before: 'x = 1', after: 'x = 2' }],
      [{ path: '/b.ts', before: '', after: 'export {}\n' }],
      [{ path: '/c.ts', before: 'a', after: 'b' }, { path: '/c.ts', before: 'c', after: 'd' }],
      undefined,
    ])
  })

  it('draws a result whose call the window never saw as a tool part of its own', () => {
    const j = new J()
    const turns = entriesToTurns([j.start(2), j.result(2, 'old', 'late output')])
    expect(turns).toEqual([{
      role: 'assistant', ts: iso(j.time), end_ts: iso(j.time),
      parts: [{ kind: 'tool', name: 'tool', summary: 'an earlier call', input: '', output: 'late output', call_id: 'old', state: 'ok' }],
    }])
  })

  it('adds a subagent or workflow link to the call summary, once, and draws an unmatched link as a tool part', () => {
    const j = new J()
    const parts = tools([
      j.start(1),
      j.call(1, 't1', 'Task', { prompt: 'look around', description: 'Survey the repo' }),
      j.e('subagent/link', { turn: 1, callId: 't1', kind: 'agent', agentId: 'ag7', child: 'claude:s/agent-ag7', async: true }),
      j.e('subagent/link', { turn: 1, callId: 't1', kind: 'agent', agentId: 'ag7', child: 'claude:s/agent-ag7', async: true }),
      j.e('subagent/link', { turn: 1, callId: 'w1', kind: 'workflow', runId: 'run-3' }),
    ])
    expect(parts.map(p => [p.name, p.summary])).toEqual([['Task', 'Survey the repo · subagent ag7 (background)'], ['workflow', 'workflow run-3']])
  })
})

describe('compaction, commands, notices', () => {
  it('pairs compaction/end and compaction/summary into one compact part in a user-role turn, in either order', () => {
    const j = new J()
    const turns = entriesToTurns([
      j.e('compaction/end', { trigger: 'auto', preTokens: 150000, postTokens: 9000 }),
      j.e('compaction/summary', { turn: 1, messageId: 's1', content: [text('We fixed the parser.')] }),
      j.e('compaction/summary', { turn: 2, messageId: 's2', content: [text('Then the tests.')] }),
      j.e('compaction/end', { preTokens: 120000 }),
      j.e('compaction/end', { failed: true }),
    ])
    expect(turns.map(t => [t.role, t.parts])).toEqual([
      ['user', [{ kind: 'compact', text: 'We fixed the parser.', tokens_before: 150000, tokens_after: 9000 }]],
      ['user', [{ kind: 'compact', text: 'Then the tests.', tokens_before: 120000 }]],
      ['user', [{ kind: 'notice', text: 'Compaction failed', source: 'compaction' }]],
    ])
  })

  it('makes a bash command/run and its command/done one shell part', () => {
    const j = new J()
    const turns = entriesToTurns([
      j.e('command/run', { kind: 'bash', messageId: 'b1', content: [text('<bash-input>git status</bash-input>')] }),
      j.e('command/done', { kind: 'bash', messageId: 'b2', content: [text('<bash-stdout>clean</bash-stdout><bash-stderr>warn</bash-stderr>')] }),
    ])
    expect(turns.map(t => t.parts)).toEqual([[{ kind: 'shell', command: 'git status', stdout: 'clean', stderr: 'warn' }]])
  })

  it('draws a slash command as a shell part with its arguments and output, and skips the caveat preamble', () => {
    const j = new J()
    const turns = entriesToTurns([
      j.e('command/done', { kind: 'slash', messageId: 'c0', content: [text('<local-command-caveat>Caveat: generated locally.</local-command-caveat>')] }),
      j.e('command/run', { kind: 'slash', messageId: 'c1', content: [text('<command-name>/model</command-name>\n<command-message>model</command-message>\n<command-args>opus</command-args>')] }),
      j.e('command/done', { kind: 'slash', messageId: 'c2', content: [text('<local-command-stdout>Set model to opus</local-command-stdout>')] }),
      j.e('command/done', { kind: 'slash', messageId: 'c3', content: [text('<local-command-stdout>Unknown command</local-command-stdout>')] }),
    ])
    expect(turns.map(t => t.parts)).toEqual([
      [{ kind: 'shell', command: '/model opus', stdout: 'Set model to opus', stderr: '' }],
      [{ kind: 'notice', text: 'Unknown command', source: 'local-command' }],
    ])
  })

  it('clears the history on the /clear envelope, but not on /clear quoted in prose', () => {
    const j = new J()
    const p = projectEntries([
      j.start(1), j.user(1, 'please run /clear now'), j.say(1, [text('no')]), j.end(1),
      j.e('command/run', { kind: 'slash', messageId: 'k', content: [text('<command-name>/clear</command-name>\n            <command-message>clear</command-message>\n            <command-args></command-args>')] }),
      j.start(2), j.user(2, 'fresh start'),
    ])
    expect(p.clears).toBe(1)
    expect(p.turns.map(t => t.parts)).toEqual([[{ kind: 'text', text: 'fresh start' }]])
  })

  it('draws a notice with text, or of a known kind, or at warning level; drops the rest', () => {
    const j = new J()
    const turns = entriesToTurns([
      j.e('notice', { kind: 'informational', text: 'Usage limit resets at 5pm' } as never),
      j.e('notice', { kind: 'llm/retry', level: 'warning' }),
      j.e('notice', { kind: 'hook/invoked' }),
      j.e('notice', { kind: 'rate_limit', level: 'error' }),
    ])
    expect(turns.map(t => t.parts)).toEqual([
      [{ kind: 'notice', text: 'Usage limit resets at 5pm', source: 'informational' }],
      [{ kind: 'notice', text: 'Retrying the model request', source: 'llm/retry' }],
      [{ kind: 'notice', text: 'Rate limit', source: 'rate-limit' }],
    ])
  })

  it('puts approval/asked and approval/decided inline in the open assistant turn', () => {
    const j = new J()
    const turns = entriesToTurns([
      j.start(1), j.say(1, [{ kind: 'tool-use', callId: 'c1', name: 'Bash' }]),
      j.e('approval/asked', { turn: 1, approvalId: 'p1', callId: 'c1', toolName: 'Bash' }),
      j.e('approval/decided', { turn: 1, approvalId: 'p1', outcome: 'allow' }),
    ])
    expect(turns).toHaveLength(1)
    expect(turns[0]?.parts.slice(1)).toEqual([
      { kind: 'notice', text: 'Approval asked: Bash', source: 'approval' },
      { kind: 'notice', text: 'Approval: allow', source: 'approval' },
    ])
  })
})

describe('turn/end and failures', () => {
  it('adds the notice "Stopped" after an interrupt, once, and leaves the cut-short text a commentary', () => {
    const j = new J()
    const turns = entriesToTurns([j.start(1), j.user(1, 'q'), j.say(1, [text('partial')]), j.end(1, 'interrupted'), j.e('notice', { kind: 'stopped' })])
    expect(turns.map(t => [t.role, t.parts])).toEqual([
      ['user', [{ kind: 'text', text: 'q' }]],
      ['assistant', [{ kind: 'text', text: 'partial', phase: 'commentary' }]],
      ['user', [{ kind: 'notice', text: 'Stopped', source: 'stopped' }]],
    ])
  })

  it('marks the last text failed on turn/end error, or adds a failed text when the turn ended on a tool', () => {
    const j = new J()
    const turns = entriesToTurns([
      j.start(1), j.say(1, [text('trying')]), j.end(1, 'error', 'overloaded'),
      j.start(2), j.say(2, [{ kind: 'tool-use', callId: 'x', name: 'Bash' }]), j.end(2, 'error', 'overloaded'),
    ])
    expect(turns[0]?.parts).toEqual([{ kind: 'text', text: 'trying', failed: true }])
    expect(turns[1]?.parts[1]).toEqual({ kind: 'text', text: 'Error: overloaded', failed: true })
  })

  it('adds a failed text for an api-error attempt, nothing for a no-response one', () => {
    const j = new J()
    const turns = entriesToTurns([
      j.start(1),
      j.e('assistant/attempt', { turn: 1, step: 1, outcome: 'api-error', detail: '529 overloaded' }),
      j.e('assistant/attempt', { turn: 1, step: 2, outcome: 'no-response' }),
    ])
    expect(turns.map(t => t.parts)).toEqual([[{ kind: 'text', text: 'Error: 529 overloaded', failed: true }]])
  })

  it('adds no second "Error:" to a recorded error that already names one (Claude Code\'s "API Error: …")', () => {
    const j = new J()
    const turns = entriesToTurns([
      j.start(1), j.e('assistant/attempt', { turn: 1, step: 1, outcome: 'api-error', detail: 'API Error: 529 Overloaded.' }),
      j.start(2), j.say(2, [{ kind: 'tool-use', callId: 'x', name: 'Bash' }]), j.end(2, 'error', 'rate_limit_error: slow down'),
    ])
    expect(turns[0]?.parts).toEqual([{ kind: 'text', text: 'API Error: 529 Overloaded.', failed: true }])
    expect(turns[1]?.parts[1]).toEqual({ kind: 'text', text: 'rate_limit_error: slow down', failed: true })
    expect([failedText('Error: x', 'f'), failedText('Request failed: 500', 'f'), failedText(undefined, 'the turn failed')])
      .toEqual(['Error: x', 'Error: Request failed: 500', 'Error: the turn failed'])
  })

  it('adds a notice for aborted, blocked and max-tokens ends, and nothing for forked', () => {
    const j = new J()
    const turns = entriesToTurns([j.end(1, 'aborted', 'parent'), j.end(2, 'blocked'), j.end(3, 'max-tokens'), j.end(4, 'forked')])
    expect(turns.map(t => t.parts[0])).toEqual([
      { kind: 'notice', text: 'Aborted: parent', source: 'turn-end' },
      { kind: 'notice', text: 'Blocked', source: 'turn-end' },
      { kind: 'notice', text: 'Stopped at the output limit', source: 'turn-end' },
    ])
  })
})

describe('live rows', () => {
  it('draws live rows over the open assistant turn, and the settled message replaces them', () => {
    const j = new J()
    const entries: JournalEntry[] = [j.start(1), j.user(1, 'q'), j.say(1, [text('step one')]), j.live('m2', text('step two')), j.live('m2', { kind: 'tool-use', callId: 'c2', name: 'Read' }), j.live('m2', { kind: 'tool-result', callId: 'c2' })]
    const live = entriesToTurns(entries)
    expect(live).toHaveLength(2)
    expect(live[1]?.parts).toEqual([
      { kind: 'text', text: 'step one', phase: 'commentary' },
      { kind: 'text', text: 'step two', phase: 'commentary' },
      { kind: 'tool', name: 'Read', summary: 'Read', input: '', output: '', call_id: 'c2', state: 'pending' },
    ])
    const settled = [...entries.slice(0, 3), j.say(1, [text('step two'), { kind: 'tool-use', callId: 'c2', name: 'Read' }])]
    expect(entriesToTurns(settled)[1]?.parts).toEqual(live[1]?.parts)
  })

  it('opens a new assistant turn for live rows after a user turn, anchored live:<attemptId>', () => {
    const j = new J()
    const p = projectEntries([j.start(1), j.user(1, 'q', {}, 'u1'), j.live('att', { kind: 'reasoning', text: 'pondering' })])
    expect(p.anchors).toEqual(['u1', 'live:att'])
    expect(p.turns[1]).toEqual({ role: 'assistant', ts: iso(j.time), end_ts: iso(j.time), parts: [{ kind: 'thinking', text: 'pondering' }] })
  })
})
