// The Codex decoder: Ovis's createCodexTranscriptParser specs (server/codex.test.ts @741a7f1d) restated on Tom's
// journal, plus the spike's invariants (any byte split equals one shot; a JSON checkpoint at any line resumes).
import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { JournalWindow } from '@factory-floor/chat-model/journal-contract'
import { codexCallFailed, codexDecoderFor, codexReader, codexTurnEnd, CodexRolloutDecoder, promptBlocks } from '../src/index.ts'
import type { CodexDecoderState } from '../src/index.ts'
import { chunked, lineCuts, ofType, oneShot, replay } from './helpers.ts'

const ts = '2026-09-22T01:00:00.000Z'
let ordinal = 0
const item = (payload: unknown, timestamp = ts) => ({ type: 'response_item', timestamp, ordinal: ordinal++, payload })
const event = (payload: unknown, timestamp = ts) => ({ type: 'event_msg', timestamp, ordinal: ordinal++, payload })
const message = (role: string, text: string, extra: Record<string, unknown> = {}) => item({
  type: 'message', role, content: [{ type: role === 'user' ? 'input_text' : 'output_text', text }], ...extra,
})
const prompt = (text: string, turn = 'main') => event({ type: 'item_completed', turn_id: turn, item: { type: 'UserMessage', id: `u-${ordinal}`, content: [{ type: 'text', text }] } })
const usage = () => ({ type: 'token_usage_record', timestamp: ts, ordinal: ordinal++, payload: { response_id: `r-${ordinal}`, usage: { input_tokens: 1 } } })
const started = (turn = 'main') => event({ type: 'task_started', turn_id: turn })
const complete = (turn = 'main', extra: Record<string, unknown> = {}) => event({ type: 'task_complete', turn_id: turn, ...extra })
const jsonl = (...records: unknown[]) => records.map(r => JSON.stringify(r)).join('\n') + '\n'
const fixture = (name: string) => readFileSync(new URL(`../fixtures/${name}`, import.meta.url))

function decode(text: string | Buffer) {
  const d = new CodexRolloutDecoder('codex:test')
  const changes = oneShot(d, typeof text === 'string' ? Buffer.from(text) : text)
  return { d, changes, events: replay(changes) }
}
const texts = (blocks: readonly { kind: string; text?: string }[]) => blocks.filter(b => b.kind === 'text').map(b => b.text)

/** A synthetic rollout with every lane: settings, a prompt, reasoning, a tool round trip, an answer, a second turn. */
function sampleRollout(): string {
  ordinal = 0
  return jsonl(
    { type: 'session_meta', timestamp: ts, ordinal: ordinal++, payload: { id: '01a0d000-0000-7000-8000-000000000001', cwd: '/work', source: 'cli', timestamp: ts } },
    { type: 'turn_context', timestamp: ts, ordinal: ordinal++, payload: { model: 'gpt-5.5', approval_policy: 'on-request', effort: 'high', sandbox_policy: { type: 'workspace-write' } } },
    started(),
    message('user', '<environment_context>\n<cwd>/work</cwd>\n</environment_context>'),
    prompt('list the files'),
    item({ type: 'reasoning', summary: [{ type: 'summary_text', text: 'think' }] }),
    item({ type: 'function_call', call_id: 'c1', name: 'shell', arguments: '{"cmd":"ls"}' }),
    usage(),
    item({ type: 'function_call_output', call_id: 'c1', output: 'Process exited with code 0\nOutput:\na b' }),
    message('assistant', 'Two files.', { phase: 'final_answer' }),
    usage(),
    complete('main', { duration_ms: 1200 }),
    started('second'),
    prompt('and now?', 'second'),
    item({ type: 'reasoning', summary: [], encrypted_content: 'gAAAA' }),
    message('assistant', 'Done.'),
    usage(),
    complete('second'),
  )
}

describe('Codex rollout to journal (Ovis rollout rules)', () => {
  it('reads prompts from the item lane and answers from the response lane, once each', () => {
    const { events, d } = decode(sampleRollout())
    expect(ofType(events, 'user/message').map(e => texts(e.data.content))).toEqual([['list the files'], ['and now?']])
    expect(ofType(events, 'assistant/message').map(e => e.data.content.map(b => b.kind))).toEqual([['reasoning', 'tool-use'], ['text'], ['reasoning', 'text']])
    expect(ofType(events, 'tool/result')[0]!.data).toMatchObject({ callId: 'c1', isError: false })
    expect(ofType(events, 'turn/end').map(e => e.data.reason)).toEqual(['completed', 'completed'])
    expect(d.turnEnd()).toBe('answered')
    expect(d.meta()).toMatchObject({ threadId: '01a0d000-0000-7000-8000-000000000001', cwd: '/work' })
  })

  it('journals turn settings under the metadata names, reasoning_effort for effort', () => {
    const { events } = decode(sampleRollout())
    expect(Object.fromEntries(ofType(events, 'settings/change').map(e => [e.data.key, e.data.value]))).toMatchObject({ model: 'gpt-5.5', reasoning_effort: 'high', sandbox: 'workspace-write' })
  })

  it('makes encrypted reasoning a thinking block with no text', () => {
    const { events } = decode(sampleRollout())
    expect(ofType(events, 'assistant/message')[2]!.data.content[0]).toEqual({ kind: 'reasoning', text: '', redacted: true })
  })

  it('drops context-only user envelopes: they are model context, not prompts', () => {
    ordinal = 0
    const agents = '# AGENTS.md instructions for /work\n\n<INSTRUCTIONS>\nbe nice\n</INSTRUCTIONS>\n<environment_context>\n<cwd>/work</cwd>\n</environment_context>'
    const { events } = decode(jsonl(started(), prompt(agents), prompt('<permissions instructions>\nsandboxed\n</permissions instructions>'), prompt('real question')))
    expect(ofType(events, 'user/message').map(e => texts(e.data.content))).toEqual([['real question']])
    expect(ofType(events, 'context/inject').filter(e => e.data.kind === 'context-only')).toHaveLength(2)
    expect(JSON.stringify(events)).not.toContain('be nice')
  })

  it('shows an answer to queued questions as the answers', () => {
    const reply = '<send_user_message_question_reply>[{"answer":"Yes","question":"Proceed?","questionItemId":"q1"},{"answer":"blue","question":"Colour?","questionItemId":"q2"}]</send_user_message_question_reply>'
    expect(texts(promptBlocks([{ type: 'text', text: reply }]))).toEqual(['Yes\nblue'])
    expect(texts(promptBlocks('<send_user_message_question_reply>not json</send_user_message_question_reply>'))).toEqual(['<send_user_message_question_reply>not json</send_user_message_question_reply>'])
  })

  it('leaves the image envelope text out of a prompt and keeps the image', () => {
    const blocks = promptBlocks([
      { type: 'input_text', text: '<image name=[Image #1] path="/tmp/a.png">' }, { type: 'local_image', path: '/tmp/a.png' }, { type: 'input_text', text: '</image>' },
      { type: 'input_text', text: 'what is this?' },
    ])
    expect(blocks).toEqual([{ kind: 'image', ref: '/tmp/a.png' }, { kind: 'text', text: 'what is this?' }])
  })

  it('takes a legacy user_message event only when it is plain', () => {
    ordinal = 0
    const { events } = decode(jsonl(started(), event({ type: 'user_message', message: 'plain one' }), event({ type: 'user_message', message: 'review', kind: 'review' }), event({ type: 'user_message', message: 'typed plain', kind: 'plain' })))
    expect(ofType(events, 'user/message').map(e => texts(e.data.content))).toEqual([['plain one'], ['typed plain']])
  })

  it('reads the analysis channel as reasoning and skips a message to another recipient', () => {
    ordinal = 0
    const { events } = decode(jsonl(started(), prompt('q'), message('assistant', 'pondering', { channel: 'analysis' }), message('assistant', 'to the tool', { recipient: 'functions.shell' }), message('assistant', 'answer'), usage(), complete()))
    const content = ofType(events, 'assistant/message')[0]!.data.content
    expect(content).toEqual([{ kind: 'reasoning', text: 'pondering' }, { kind: 'text', text: 'answer' }])
    expect(JSON.stringify(events)).not.toContain('to the tool')
  })

  it('hides memory citations from answers, also unfinished ones, and drops a citation-only message', () => {
    ordinal = 0
    const citation = '<oai-mem-citation>\n<citation_entries>\nMEMORY.md:1-2|note=[context]\n</citation_entries>\n</oai-mem-citation>'
    const { events } = decode(jsonl(started(), prompt('q'),
      message('assistant', `Done\n${citation}`), usage(),
      message('assistant', 'Before<oai-mem-citation>one</oai-mem-citation> after<oai-mem-citation>two</oai-mem-citation>'), usage(),
      message('assistant', '<oai-mem-citation>metadata only</oai-mem-citation>'), usage(), complete()))
    expect(ofType(events, 'assistant/message').map(e => texts(e.data.content))).toEqual([['Done'], ['Before after']])
  })

  it('keeps memory markup a user quoted or a tool returned', () => {
    ordinal = 0
    const text = '<oai-mem-citation>quoted metadata</oai-mem-citation>'
    const { events } = decode(jsonl(started(), prompt(text), item({ type: 'function_call', call_id: 'read', name: 'read', arguments: '{}' }), usage(), item({ type: 'function_call_output', call_id: 'read', output: text })))
    expect(texts(ofType(events, 'user/message')[0]!.data.content)).toEqual([text])
    expect(ofType(events, 'tool/result')[0]!.data.content).toEqual([{ kind: 'text', text }])
  })

  it('reads a failure from the output Codex records, judging a completed script as a whole', () => {
    expect(codexCallFailed('Chunk ID: 1\nWall time: 0.0 seconds\nProcess exited with code 1\nOutput:\n')).toBe(true)
    expect(codexCallFailed('Process exited with code 0\nOutput:\nok')).toBe(false)
    expect(codexCallFailed('{"output":"boom","metadata":{"exit_code":2}}')).toBe(true)
    expect(codexCallFailed('Script failed\nError: x')).toBe(true)
    expect(codexCallFailed('apply_patch verification failed: Failed to find expected lines in /x')).toBe(true)
    expect(codexCallFailed('Script completed\nProcess exited with code 1')).toBe(false)
    expect(codexCallFailed('{"accepted":true}')).toBe(false)
    ordinal = 0
    const { events } = decode(jsonl(started(), prompt('q'), item({ type: 'custom_tool_call', call_id: 'p', name: 'apply_patch', input: '*** Begin Patch' }), usage(), item({ type: 'custom_tool_call_output', call_id: 'p', output: 'apply_patch verification failed: no match' })))
    expect(ofType(events, 'tool/result')[0]!.data.isError).toBe(true)
  })

  it('shows the error Codex recorded on a failed turn (codex-cli 0.167.0 at its usage limit, Ovis fixture)', () => {
    const { events, d } = decode(fixture('codex-usage-limit-0.167.0-rollout.jsonl'))
    expect(ofType(events, 'user/message')).toHaveLength(1)
    expect(ofType(events, 'assistant/message')).toHaveLength(0)
    expect(ofType(events, 'turn/end')[0]!.data).toMatchObject({
      reason: 'error',
      detail: 'You’ve hit your usage limit. Visit https://chatgpt.com/settings/usage to purchase more credits or try again at Nov 13th, 2026 6:05 PM.',
    })
    expect(d.turnEnd()).toBe('failed')
    expect(codexTurnEnd(fixture('codex-usage-limit-0.167.0-rollout.jsonl').toString('utf8'))).toBe('failed')
    expect(Object.values(d.stats().byKind).reduce((n, k) => n + k.unknown, 0)).toBe(0)
  })

  it('takes no end or item of a sub-agent\'s turn for this turn\'s', () => {
    ordinal = 0
    const other = event({ type: 'task_complete', turn_id: 'subagent', last_agent_message: null, error: { message: 'Sub-agent failed' } })
    const foreignPrompt = prompt('sub-agent prompt', 'subagent')
    const { events, d } = decode(jsonl(started('main'), prompt('Hi'), other, foreignPrompt))
    expect(JSON.stringify(events)).not.toContain('Sub-agent failed')
    expect(JSON.stringify(events)).not.toContain('sub-agent prompt')
    expect(ofType(events, 'turn/end')).toHaveLength(0)
    expect(d.turnEnd()).toBe('running')
    const sub = JSON.stringify(event({ type: 'task_complete', turn_id: 'sub', root_turn_id: 'main', last_agent_message: null, error: { message: 'Sub-agent failed' } }))
    expect(codexTurnEnd(`${sub}\n`)).toBeNull()
  })

  it('tells a running, an answered and an interrupted turn apart', () => {
    ordinal = 0
    expect(codexTurnEnd(jsonl(started()))).toBe('running')
    expect(codexTurnEnd(jsonl(started(), complete()))).toBe('answered')
    const aborted = decode(jsonl(started(), prompt('q'), event({ type: 'turn_aborted', turn_id: 'main', reason: 'interrupted' })))
    expect(ofType(aborted.events, 'turn/end')[0]!.data).toMatchObject({ reason: 'interrupted', detail: 'interrupted' })
    expect(aborted.d.turnEnd()).toBe('answered')
  })

  for (const [name, bytes] of [['the sample rollout', () => Buffer.from(sampleRollout())], ['the usage-limit fixture', () => fixture('codex-usage-limit-0.167.0-rollout.jsonl')]] as const) {
    it(`gives the same journal for any byte split of ${name}`, () => {
      const b = bytes()
      const whole = replay(oneShot(new CodexRolloutDecoder('codex:x'), b))
      for (const [seed, max] of [[1, 3], [2, 50], [3, 900], [4, 1]] as const) expect(replay(chunked(new CodexRolloutDecoder('codex:x'), b, seed, max))).toEqual(whole)
    })

    it(`resumes from a JSON checkpoint at every line of ${name}`, () => {
      const b = bytes()
      const whole = replay(oneShot(new CodexRolloutDecoder('codex:x'), b))
      for (const cut of lineCuts(b)) {
        const a = new CodexRolloutDecoder('codex:x')
        const before = a.feed(b.subarray(0, cut))
        const state = JSON.parse(JSON.stringify(a.checkpoint())) as CodexDecoderState
        const r = CodexRolloutDecoder.resume(state)
        expect(replay([...before, ...r.feed(b.subarray(cut)), ...r.finish()])).toEqual(whole)
      }
    })
  }

  it('journals the activity items Codex 0.169.0 writes inside a tool call (ImageView, CollabAgentToolCall)', () => {
    ordinal = 0
    const { events, d } = decode(jsonl(started(), prompt('q'), item({ type: 'function_call', call_id: 'v', name: 'view_image', arguments: '{}' }), usage(),
      event({ type: 'item_completed', turn_id: 'main', item: { type: 'ImageView', id: 'iv1', path: '/tmp/a.png' } }),
      event({ type: 'item_completed', turn_id: 'main', item: { type: 'CollabAgentToolCall', id: 'cw1', tool: 'wait', status: 'completed', receiver_thread_ids: [] } })))
    expect(ofType(events, 'tool/activity').map(e => [e.data.kind, e.data.callId, e.data.status])).toEqual([['ImageView', 'v', undefined], ['CollabAgentToolCall.wait', 'v', 'completed']])
    expect(Object.values(d.stats().byKind).reduce((n, k) => n + k.unknown, 0)).toBe(0)
  })

  it('settles each live answer overlay, so none is left once the response is billed', () => {
    const { changes } = decode(sampleRollout())
    const live = changes.flatMap(c => c.kind === 'append' ? c.entries.filter(e => e.type === 'transient') : [])
    expect(live.length).toBeGreaterThan(0)
    const settles = changes.filter(c => c.kind === 'settle-assistant')
    expect(settles).toHaveLength(3)
    const w = new JournalWindow()
    for (const c of changes) w.apply(c)
    expect(w.transientCount()).toBe(0)
  })
})

describe('codexReader', () => {
  it('detects the codex binary, its npm launcher and the codex app word, but not a non-session subcommand', () => {
    expect(codexReader.detect({ worker: 'w', id: 't1', argv: ['/nix/store/x-codex-0.169.0/libexec/codex/bin/codex'] })).toBe(true)
    expect(codexReader.detect({ worker: 'w', id: 't1', argv: ['node', '/usr/lib/node_modules/@openai/codex/bin/codex.js', '--model', 'gpt-5.5'] })).toBe(true)
    expect(codexReader.detect({ worker: 'w', id: 't1', app: 'codex' })).toBe(true)
    expect(codexReader.detect({ worker: 'w', id: 't1', argv: ['codex', 'login'] })).toBe(false)
    expect(codexReader.detect({ worker: 'w', id: 't1', argv: ['codex', 'exec', 'hi'] })).toBe(false)
    expect(codexReader.detect({ worker: 'w', id: 't1', argv: ['claude'] })).toBe(false)
    expect(codexReader).toMatchObject({ harness: 'codex', source: 'codex-rollout', echoesClientId: false })
  })

  it('decodes through createDecoder and codexDecoderFor; a decoder given its rollout names the thread as its stream', () => {
    expect(ofType(replay(oneShot(codexReader.createDecoder(), Buffer.from(sampleRollout()))), 'user/message')).toHaveLength(2)
    const events = replay(oneShot(codexDecoderFor({ sessionId: 'abc' }), Buffer.from(sampleRollout())))
    expect(events[0]!.stream).toBe('codex:abc')
    const ref = { harness: 'codex', path: '/codex/sessions/rollout.jsonl', sessionId: 'abc' }
    expect(replay(oneShot(codexReader.createDecoder(undefined, ref), Buffer.from(sampleRollout())))[0]!.stream).toBe('codex:abc')
    expect(replay(oneShot(codexReader.createDecoder(), Buffer.from(sampleRollout())))[0]!.stream).toBe('codex:unbound')
  })
})
