// The Claude decoder: the spike's skeleton behaviours and each ported Ovis rule, over synthetic fixtures.
import { describe, expect, it } from 'vitest'
import type { JournalChange } from '@factory-floor/chat-model/journal-contract'
import { projectEntries } from '@factory-floor/chat-model/project'
import { decode, fixture, jsonl, ofType, STREAM, types } from './helpers.ts'

const S = '11111111-2222-4333-8444-555555555555'

describe('spike skeleton', () => {
  it('decodes one turn: prompt, settled response, tool call and result, answer, turn end', () => {
    const { events, decoder } = decode(fixture('synthetic/basic-turn.jsonl'))
    expect(types(events).filter(t => t !== 'settings/change')).toEqual([
      'turn/start', 'user/message', 'step/start', 'assistant/message', 'tool/call', 'tool/result',
      'step/end', 'step/start', 'assistant/message', 'step/end', 'turn/end', 'session/title',
    ])
    expect(events.map(e => e.seq)).toEqual(events.map((_, i) => i))
    const [first] = ofType(events, 'assistant/message')
    expect(first?.content.map(b => b.kind)).toEqual(['reasoning', 'text', 'tool-use'])
    expect(ofType(events, 'turn/end')).toEqual([{ turn: 1, reason: 'completed', durationMs: 5000 }])
    expect(ofType(events, 'session/title')).toEqual([{ title: 'List repo files' }])
    expect(decoder.stats().malformed).toBe(0)
    expect(decoder.stats().byKind['last-prompt']?.skipped).toBe(1)
  })

  it('holds an open response as transient rows and settles it into one assistant/message', () => {
    const { changes } = decode(fixture('synthetic/basic-turn.jsonl'))
    const settles = changes.filter((c): c is Extract<JournalChange, { kind: 'settle-assistant' }> => c.kind === 'settle-assistant')
    expect(settles.map(s => s.attemptId)).toEqual(['m1', 'm2'])
    const transient = changes.flatMap(c => c.kind === 'append' ? c.entries : []).filter(e => e.type === 'transient')
    expect(transient.length).toBeGreaterThan(0)
  })

  it('pairs a tool result with its call and keeps the call input', () => {
    const { events } = decode(fixture('synthetic/basic-turn.jsonl'))
    expect(ofType(events, 'tool/call')).toEqual([{ turn: 1, step: 1, callId: 'call-1', name: 'Bash', input: { command: 'ls', description: 'List files' } }])
    expect(ofType(events, 'tool/result')[0]).toMatchObject({ callId: 'call-1', isError: false, content: [{ kind: 'text', text: 'README.md\nsrc' }] })
  })

  it('correlates a prompt by promptId and a whitespace-normalised text key', () => {
    const { events } = decode(fixture('synthetic/basic-turn.jsonl'))
    const [u] = ofType(events, 'user/message')
    expect(u?.correlation.promptId).toBe('p-u1')
    expect(u?.correlation.textKey).toMatch(/^[0-9a-f]{16}$/)
    expect(u?.placement).toBe('transcript')
    expect(u?.origin).toBe('human')
  })

  it('counts a torn line as malformed and goes on', () => {
    const bytes = Buffer.concat([Buffer.from('{"type":"user","mess\n'), fixture('synthetic/basic-turn.jsonl')])
    const { decoder, events } = decode(bytes)
    expect(decoder.stats().malformed).toBe(1)
    expect(ofType(events, 'turn/end')).toHaveLength(1)
  })

  it('classifies an unseen record type as unknown, and skips a sidechain row in a main file', () => {
    const { decoder } = decode(jsonl({ type: 'brand-new-thing' }, { type: 'user', isSidechain: true, message: { role: 'user', content: 'x' } }))
    expect(decoder.stats().byKind['brand-new-thing']).toMatchObject({ unknown: 1 })
    expect(decoder.stats().byKind['sidechain-row.user']).toMatchObject({ skipped: 1 })
  })
})

describe('Ovis rules', () => {
  it('skips isMeta rows: they are model context (context/inject), never a prompt or a turn', () => {
    const { events } = decode(jsonl(
      { type: 'user', uuid: 'm1', isMeta: true, message: { role: 'user', content: '<system-reminder>context</system-reminder>' } },
    ))
    expect(types(events)).toEqual(['context/inject'])
    expect(events[0]?.ignorable).toBe(true)
  })

  it('keeps a scheduled meta prompt as a prompt (spike rule)', () => {
    const { events } = decode(jsonl({ type: 'user', uuid: 'm1', isMeta: true, turnOrigin: 'scheduled', message: { role: 'user', content: 'nightly check' } }))
    expect(ofType(events, 'turn/start')).toEqual([{ turn: 1, origin: 'scheduled' }])
    expect(ofType(events, 'user/message')).toHaveLength(1)
  })

  it('starts a fresh history at the /clear envelope: a replace, then seq and turns from 0', () => {
    const { events, changes, decoder } = decode(fixture('synthetic/meta-and-clear.jsonl'))
    expect(changes.some(c => c.kind === 'replace' && c.entries.length === 0)).toBe(true)
    expect(decoder.clears()).toBe(1)
    expect(events.map(e => e.seq)).toEqual(events.map((_, i) => i))
    const prompts = ofType(events, 'user/message')
    expect(prompts).toHaveLength(1)
    expect(prompts[0]?.content).toEqual([{ kind: 'text', text: 'A question after the clear.' }])
    expect(ofType(events, 'turn/start')).toEqual([{ turn: 1, origin: 'human' }])
    // the restated settings head the fresh history
    expect(events[0]?.type).toBe('settings/change')
  })

  it('drops the result of a call made before a /clear: it belongs to the history the clear ended, not to a card', () => {
    const at = (s: number) => `2026-11-26T01:00:${String(s).padStart(2, '0')}.000Z`
    const prompt = (uuid: string, text: string, s: number) => ({ type: 'user', uuid, timestamp: at(s), sessionId: S, origin: { kind: 'human' }, message: { role: 'user', content: text } })
    const { events, window, decoder } = decode(jsonl(
      prompt('u1', 'Read a.ts.', 1),
      { type: 'assistant', uuid: 'a1', timestamp: at(2), sessionId: S, message: { id: 'm1', role: 'assistant', content: [{ type: 'tool_use', id: 'old', name: 'Read', input: { file_path: 'a.ts' } }], stop_reason: 'tool_use' } },
      prompt('u2', '<command-name>/clear</command-name>\n<command-message>clear</command-message>\n<command-args></command-args>', 3),
      { type: 'user', uuid: 'r1', timestamp: at(4), sessionId: S, message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'old', content: 'late output' }] } },
      prompt('u3', 'A new question.', 5),
    ))
    expect(decoder.clears()).toBe(1)
    expect(ofType(events, 'tool/result')).toEqual([])
    const turns = projectEntries(window.entries).turns
    expect(turns.map((turn) => turn.parts.map((part) => part.kind))).toEqual([['text']])
    expect(JSON.stringify(turns)).not.toContain('late output')
  })

  it('does not reset on /clear quoted in prose', () => {
    const { changes } = decode(jsonl({ type: 'user', uuid: 'u1', origin: { kind: 'human' }, message: { role: 'user', content: 'what does <command-name>/clear</command-name> do?' } }))
    expect(changes.some(c => c.kind === 'replace')).toBe(false)
  })

  it('turns isCompactSummary into compaction/summary, after compaction/end', () => {
    const { events } = decode(fixture('synthetic/compact.jsonl'))
    expect(ofType(events, 'compaction/end')).toEqual([{ trigger: 'manual', preTokens: 150000, postTokens: 8000 }])
    expect(ofType(events, 'compaction/summary')).toHaveLength(1)
    expect(ofType(events, 'user/message')).toHaveLength(2)
  })

  it('shows a prompt typed while working once, with placement queued, origin human or none', () => {
    const { events } = decode(fixture('synthetic/queued.jsonl'))
    const queued = ofType(events, 'user/message').filter(u => u.placement === 'queued')
    expect(queued.map(u => [u.origin, u.content])).toEqual([
      ['human', [{ kind: 'text', text: 'also update the changelog' }]],
      ['unknown', [{ kind: 'text', text: 'and run lint' }]],
    ])
    expect(queued[0]?.correlation.deliveryId).toBe('d-1')
    // a steering prompt opens no turn
    expect(ofType(events, 'turn/start')).toHaveLength(1)
  })

  it('records the queue-operation enqueue as inbox/op with the text key of the prompt it queues', () => {
    const { events } = decode(fixture('synthetic/queued.jsonl'))
    const ops = ofType(events, 'inbox/op')
    expect(ops.map(o => o.op)).toEqual(['enqueue', 'remove', 'enqueue', 'remove'])
    const queued = ofType(events, 'user/message').filter(u => u.placement === 'queued')
    expect(ops[0]?.textKey).toBe(queued[0]?.correlation.textKey)
    // where it lands (mid-turn or the next turn) is not known at the enqueue, so no target is claimed
    expect(ops[0]?.target).toBeUndefined()
  })

  it('turns a local_command system row into a notice with its words, and an empty one into nothing', () => {
    const { events, decoder } = decode(fixture('synthetic/notices.jsonl'))
    const notices = ofType(events, 'notice')
    expect(notices[0]).toEqual({ kind: 'local_command', level: 'info', text: 'Unknown skill: frobnicate', source: 'local-command' })
    expect(decoder.stats().byKind['system.local_command.empty']).toMatchObject({ skipped: 1 })
  })

  it('reads the same words from the other kind, written within 1 s, as one notice', () => {
    const { events, decoder } = decode(fixture('synthetic/notices.jsonl'))
    const texts = ofType(events, 'notice').map(n => n.text)
    expect(texts.filter(t => t === 'Unknown skill: frobnicate')).toHaveLength(1)
    expect(decoder.stats().extra['notice.said-by-other-kind']).toBe(1)
  })

  it('turns an informational row into a notice without its terminal controls', () => {
    const { events } = decode(fixture('synthetic/notices.jsonl'))
    expect(ofType(events, 'notice')).toContainEqual({ kind: 'informational', level: 'warning', text: 'Usage limit reached; resets at 3am', source: 'informational' })
    expect(ofType(events, 'notice')).toContainEqual({ kind: 'away_summary', text: 'While you were away: the build finished.', source: 'away-summary' })
  })

  it('maps the system notices and bookkeeping rows first seen in the 2.1.33x corpus', () => {
    const { events, decoder } = decode(jsonl(
      { type: 'system', subtype: 'agents_killed', uuid: 's1', isMeta: false },
      { type: 'system', subtype: 'model_refusal_no_fallback', uuid: 's2', level: 'warning', content: 'The model declined this request.' },
      { type: 'fork-context-ref', agentId: 'a1', parentSessionId: 'p', parentLastUuid: 'u', contextLength: 3 },
      { type: 'bridge-session', sessionId: 'p', lastSequenceNum: 4 },
      { type: 'frame-link', sessionId: 'p', artifactCount: 1 },
    ))
    expect(ofType(events, 'notice')).toEqual([
      { kind: 'agents_killed', text: 'Background agents were stopped', source: 'agents-killed' },
      { kind: 'model_refusal_no_fallback', level: 'warning', text: 'The model declined this request.', source: 'model-refusal-no-fallback' },
    ])
    expect(Object.values(decoder.stats().byKind).reduce((n, k) => n + k.unknown, 0)).toBe(0)
  })

  it('skips a clean stop_hook_summary and keeps a failed or blocking one as a notice (C12, 2.1.331)', () => {
    const summary = { type: 'system', subtype: 'stop_hook_summary', level: 'suggestion', content: null, hookCount: 1, hookInfos: [{ command: 'node', durationMs: 40 }], stopReason: '', hasOutput: false }
    const { events, decoder } = decode(jsonl(
      { ...summary, uuid: 's1', hookErrors: [], preventedContinuation: false },
      { ...summary, uuid: 's2', hookErrors: ['exit 1'], preventedContinuation: false },
      { ...summary, uuid: 's3', hookErrors: [], preventedContinuation: true, stopReason: 'Tests must pass first' },
    ))
    expect(ofType(events, 'notice')).toEqual([
      { kind: 'stop_hook_summary', level: 'suggestion', text: 'A Stop hook failed (1 error)', source: 'stop-hook' },
      { kind: 'stop_hook_summary', level: 'suggestion', text: 'Tests must pass first', source: 'stop-hook' },
    ])
    expect(decoder.stats().byKind['system.stop_hook_summary']).toEqual({ seen: 3, mapped: 2, skipped: 1, unknown: 0 })
  })

  it('turns bash mode into command/run and command/done with the command and its streams', () => {
    const { events } = decode(fixture('synthetic/bash-mode.jsonl'))
    expect(ofType(events, 'command/run').map(c => [c.kind, c.command])).toEqual([['bash', 'git status']])
    expect(ofType(events, 'command/done').map(c => [c.kind, c.stdout, c.stderr])).toEqual([['bash', 'On branch main clean', '']])
  })

  it('keeps a typed prompt that holds bash tags as a prompt', () => {
    const { events } = decode(fixture('synthetic/bash-mode.jsonl'))
    expect(ofType(events, 'user/message').map(u => u.content)).toEqual([[{ kind: 'text', text: '<bash-stdout>ok</bash-stdout> please explain this output' }]])
  })

  it('decodes a slash command echo and its local-command output', () => {
    const { events } = decode(fixture('synthetic/settings.jsonl'))
    expect(ofType(events, 'command/run').map(c => c.command)).toEqual(['/model', '/effort xhigh'])
    expect(ofType(events, 'command/done').map(c => c.stdout)).toEqual([
      'Set model to `Sonnet 5.5` and saved as your default for new sessions',
      'Set effort level to xhigh (saved as your default for new sessions)',
    ])
  })

  it('ends the turn as interrupted at the stop mark, and shows Stopped when no turn is open', () => {
    const { events } = decode(fixture('synthetic/stop.jsonl'))
    expect(ofType(events, 'turn/end').map(t => t.reason)).toEqual(['interrupted', 'completed'])
    expect(ofType(events, 'notice')).toEqual([{ kind: 'stopped', text: 'Stopped', source: 'stopped' }])
  })

  it('reads a typed "[Request interrupted by user]" prompt as a prompt, not as a stop', () => {
    const { events } = decode(fixture('synthetic/stop.jsonl'))
    expect(ofType(events, 'user/message').map(u => u.content)).toContainEqual([{ kind: 'text', text: '[Request interrupted by user]' }])
  })

  it('ends a turn at interruptedMessageId (spike rule)', () => {
    const { events } = decode(jsonl(
      { type: 'user', uuid: 'u1', origin: { kind: 'human' }, message: { role: 'user', content: 'go' } },
      { type: 'assistant', uuid: 'a1', message: { id: 'm1', role: 'assistant', content: [{ type: 'text', text: 'going' }] } },
      { type: 'user', uuid: 'u2', interruptedMessageId: 'm1', message: { role: 'user', content: [{ type: 'text', text: '[Request interrupted by user]' }] } },
    ))
    expect(ofType(events, 'turn/end')).toEqual([{ turn: 1, reason: 'interrupted' }])
  })

  it('shows another session\'s message as a peer notice, once per delivery', () => {
    const { events, decoder } = decode(fixture('synthetic/peers-tasks.jsonl'))
    expect(ofType(events, 'notice').filter(n => n.kind === 'peer')).toEqual([{ kind: 'peer', text: 'The review is done.', source: 'peer:reviewer' }])
    expect(decoder.stats().byKind['attachment.queued_command.peer-repeat']).toMatchObject({ skipped: 1 })
  })

  it('shows a task notification as a notice once, from its enqueue, and lets its own turn open', () => {
    const { events } = decode(fixture('synthetic/peers-tasks.jsonl'))
    const tasks = ofType(events, 'notice').filter(n => n.kind === 'task-notification')
    expect(tasks).toEqual([
      { kind: 'task-notification', text: 'Background command "sleep 1" completed (exit code 0)', source: 'task', level: 'completed' },
      { kind: 'task-notification', text: 'Background command "make" failed (exit code 2)', source: 'task', level: 'failed' },
    ])
    expect(ofType(events, 'turn/start').map(t => t.origin)).toEqual(['human', 'task-notification'])
    expect(ofType(events, 'user/message').every(u => !JSON.stringify(u.content).includes('task-notification'))).toBe(true)
  })

  it('records an API error as an attempt with its text and ends the turn in that error', () => {
    const { events, decoder } = decode(Buffer.concat([fixture('claude-api-error-2.1.321.jsonl'), jsonl({ type: 'system', subtype: 'turn_duration', uuid: 's1' })]))
    const [attempt] = ofType(events, 'assistant/attempt')
    expect(attempt?.outcome).toBe('api-error')
    expect(attempt?.detail).toMatch(/^API Error: Request rejected \(429\)/)
    expect(ofType(events, 'turn/end')[0]).toMatchObject({ reason: 'error', detail: attempt?.detail })
    expect(decoder.turnState()).toBe('failed')
  })

  it('tracks the turn end: answered, running at a tool call, running at a queued prompt', () => {
    expect(decode(fixture('synthetic/basic-turn.jsonl')).decoder.turnState()).toBe('answered')
    const open = decode(jsonl(
      { type: 'user', uuid: 'u1', origin: { kind: 'human' }, message: { role: 'user', content: 'go' } },
      { type: 'assistant', uuid: 'a1', message: { id: 'm1', role: 'assistant', stop_reason: 'tool_use', content: [{ type: 'tool_use', id: 't1', name: 'Bash', input: {} }] } },
    ))
    expect(open.decoder.turnState()).toBe('running')
    const queued = decode(jsonl(
      { type: 'assistant', uuid: 'a1', message: { id: 'm1', role: 'assistant', stop_reason: 'end_turn', content: [{ type: 'text', text: 'Done' }] } },
      { type: 'attachment', uuid: 'q1', attachment: { type: 'queued_command', commandMode: 'prompt', prompt: 'and this', origin: { kind: 'human' } } },
    ))
    expect(queued.decoder.turnState()).toBe('running')
  })

  it('states model, effort and permission mode as settings/change when they change', () => {
    const { events, decoder } = decode(fixture('synthetic/settings.jsonl'))
    expect(ofType(events, 'settings/change')).toEqual([
      { key: 'model', value: 'claude-sonnet-5-5' },
      { key: 'reasoning_effort', value: 'xhigh' },
      { key: 'permission_mode', value: 'acceptEdits' },
    ])
    expect(decoder.settings()).toEqual({ model: 'claude-sonnet-5-5', reasoning_effort: 'xhigh', permission_mode: 'acceptEdits' })
  })

  it('takes the /model and /effort answers of the Ovis 2.1.311 recording', () => {
    const { decoder } = decode(fixture('claude-model-2.1.311.jsonl'))
    expect(decoder.settings()).toMatchObject({ model: 'claude-haiku-5-5', reasoning_effort: 'xhigh' })
  })

  it('reads an "updates" record\'s thinking as narration text, as the terminal shows it', () => {
    const { events } = decode(jsonl(
      { type: 'user', uuid: 'u1', origin: { kind: 'human' }, message: { role: 'user', content: 'go' } },
      { type: 'assistant', uuid: 'a1', thinkingDisplay: 'updates', message: { id: 'm1', role: 'assistant', content: [{ type: 'thinking', thinking: 'Checking the tests' }] } },
    ))
    expect(ofType(events, 'assistant/message')[0]?.content).toEqual([{ kind: 'text', text: 'Checking the tests' }])
  })

  it('takes Claude\'s paste wrapper off a prompt', () => {
    const { events } = decode(jsonl({ type: 'user', uuid: 'u1', origin: { kind: 'human' }, message: { role: 'user', content: 'see:\n<pasted_content id="p1">\nline one\nline two\n</pasted_content id="p1">' } }))
    expect(ofType(events, 'user/message')[0]?.content).toEqual([{ kind: 'text', text: 'see:\nline one\nline two' }])
  })

  it('names a subagent stream from the reader and keeps its rows', () => {
    const { events } = decode(jsonl(
      { type: 'user', uuid: 'u1', isSidechain: true, message: { role: 'user', content: 'subtask' } },
      { type: 'assistant', uuid: 'a1', isSidechain: true, message: { id: 'm1', role: 'assistant', stop_reason: 'end_turn', content: [{ type: 'text', text: 'done' }] } },
    ), `${STREAM.replace(/^claude:/, `claude:`)}/agent-abc`)
    expect(ofType(events, 'turn/start')).toEqual([{ turn: 1, origin: 'subagent-task' }])
    expect(events[0]?.stream).toBe(`claude:${S}/agent-abc`)
  })
})
