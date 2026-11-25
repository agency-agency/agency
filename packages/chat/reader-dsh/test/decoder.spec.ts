// The dsh decoder: Ovis's projectDsh specs (server/dsh.test.ts @741a7f1d) restated on Tom's journal, plus the spike's
// invariants (any byte split equals one shot; a JSON checkpoint at any line resumes to the same events).
import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { DshLogDecoder, dshDecoderFor, dshReader } from '../src/index.ts'
import type { DshDecoderState } from '../src/index.ts'
import { chunked, lineCuts, ofType, oneShot, replay } from './helpers.ts'

const id = '12345678-1234-1234-1234-123456789abc'
const header = { type: 'session', version: 4, id, delegationDepth: 0 }
const event = (type: string, data: unknown, seq: number, extra: Record<string, unknown> = {}) => ({ type, data, seq, time: 1700000000000 + seq, ...extra })
const message = (text: string) => ({ role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text }] })
const assistant = (...content: unknown[]) => ({ message: { role: 'assistant', content } })
const log = (...rows: unknown[]) => [header, ...rows].map(r => JSON.stringify(r)).join('\n') + '\n'
const fixture = (name: string) => readFileSync(new URL(`../fixtures/${name}`, import.meta.url))
const FIXTURES = ['dsh-headless-0.2.1-rc.5.jsonl', 'dsh-tui-0.17.0-dsh-0.2.1-rc.5.jsonl', 'dsh-tui-0.19.0-dsh-0.2.2-rc.1-error.jsonl']

function decode(text: string | Buffer, expectedSession?: string) {
  const d = new DshLogDecoder('dsh:test', undefined, expectedSession ? { expectedSession } : {})
  const changes = oneShot(d, typeof text === 'string' ? Buffer.from(text) : text)
  return { d, changes, events: replay(changes) }
}

describe('dsh v4 log to journal (Ovis projectDsh rules)', () => {
  it('shows human messages, reasoning and tools without runtime instructions', () => {
    const { events, d } = decode(log(
      event('user/message', message('hello'), 0),
      event('user/message', { ...message('hidden'), source: { kind: 'agent-instructions' } }, 1),
      event('assistant/message', assistant({ type: 'reasoning', text: 'reason' }, { type: 'text', text: 'answer' }, { type: 'tool-call', id: 't', name: 'shell' }), 2),
      event('tool/call', { callId: 't', name: 'shell', arguments: '{}' }, 3),
      event('tool/result', { message: { toolCallId: 't', content: [{ type: 'text', text: 'done' }] } }, 4),
      event('turn/end', { reason: { kind: 'completed' } }, 5),
    ))
    expect(d.unavailable()).toBeNull()
    const users = ofType(events, 'user/message')
    expect(users).toHaveLength(1)
    expect(users[0]!.data.content).toEqual([{ kind: 'text', text: 'hello' }])
    expect(JSON.stringify(events)).not.toContain('hidden')
    expect(ofType(events, 'context/inject').map(e => e.data.kind)).toEqual(['agent-instructions'])
    expect(ofType(events, 'assistant/message')[0]!.data.content.map(b => b.kind)).toEqual(['reasoning', 'text', 'tool-use'])
    expect(ofType(events, 'tool/result')[0]!.data).toMatchObject({ callId: 't', isError: false, content: [{ kind: 'text', text: 'done' }] })
    expect(ofType(events, 'turn/end')[0]!.data.reason).toBe('completed')
  })

  it('rejects unsupported versions, wrong sessions, and missing event sequences', () => {
    expect(decode(JSON.stringify({ ...header, version: 5 }) + '\n').d.unavailable()).toEqual({ reason: 'version', detail: '5' })
    expect(decode(log(), 'other').d.unavailable()?.reason).toBe('session-mismatch')
    expect(decode(log(event('user/message', message('x'), 1))).d.unavailable()?.reason).toBe('seq')
    expect(decode(log(), id).d.unavailable()).toBeNull()
  })

  it('rejects a repeated seq and a row without one', () => {
    expect(decode(log(event('user/message', message('a'), 0), event('user/message', message('b'), 0))).d.unavailable()?.reason).toBe('seq')
    expect(decode(log({ type: 'user/message', data: message('a'), time: 1 })).d.unavailable()?.reason).toBe('seq')
  })

  it('refuses a delegated (subagent) log and a log without its header', () => {
    expect(decode(JSON.stringify({ ...header, delegationDepth: 1 }) + '\n').d.unavailable()?.reason).toBe('delegated')
    expect(decode(JSON.stringify(event('user/message', message('x'), 0)) + '\n').d.unavailable()?.reason).toBe('no-header')
  })

  it('rejects malformed event and content values with the terminal fallback', () => {
    expect(decode(log(null)).d.unavailable()?.reason).toBe('malformed')
    expect(decode(log(event('user/message', { ...message('x'), content: [null] }, 0))).d.unavailable()?.reason).toBe('content')
    expect(decode(log(event('assistant/message', { message: { role: 'user', content: [] } }, 0))).d.unavailable()?.reason).toBe('content')
    expect(decode(log(event('assistant/message', assistant({ type: 'hologram' }), 0))).d.unavailable()?.reason).toBe('content')
  })

  it('refuses a surface event it does not know, but skips and counts a plain unknown row', () => {
    const surface = decode(log(event('team/wormhole', {}, 0, { surfaceOp: 'append' })))
    expect(surface.d.unavailable()).toEqual({ reason: 'unknown-surface', detail: 'team/wormhole' })
    const plain = decode(log(event('team/wormhole', {}, 0), event('user/message', message('still here'), 1)))
    expect(plain.d.unavailable()).toBeNull()
    expect(plain.d.stats().byKind['team/wormhole']).toMatchObject({ seen: 1, unknown: 1 })
    expect(ofType(plain.events, 'user/message')).toHaveLength(1)
    // system and developer messages may carry surface ops
    expect(decode(log(event('system/message', { message: { id: 's' } }, 0, { surfaceOp: 'append' }))).d.unavailable()).toBeNull()
  })

  it('refuses a malformed or repeated tool call and a result for no call', () => {
    expect(decode(log(event('tool/call', { callId: 'a', name: 'shell', arguments: {} }, 0))).d.unavailable()?.reason).toBe('tool')
    expect(decode(log(event('tool/call', { callId: 'a', name: 'shell', arguments: '{}' }, 0), event('tool/call', { callId: 'a', name: 'shell', arguments: '{}' }, 1))).d.unavailable()?.reason).toBe('tool')
    expect(decode(log(event('tool/result', { message: { toolCallId: 'nobody', content: [] } }, 0))).d.unavailable()?.reason).toBe('tool')
  })

  it('emits one replace with no entries when it refuses, then nothing, also after a checkpoint resume', () => {
    const d = new DshLogDecoder('dsh:test')
    const first = d.feed(Buffer.from(log(event('user/message', message('shown first'), 0))))
    expect(ofType(replay(first), 'user/message')).toHaveLength(1)
    const refused = d.feed(Buffer.from(JSON.stringify(event('user/message', message('gap'), 7)) + '\n'))
    expect(refused).toEqual([{ kind: 'replace', entries: [] }])
    expect(replay([...first, ...refused])).toEqual([])
    expect(d.feed(Buffer.from(JSON.stringify(event('user/message', message('later'), 8)) + '\n'))).toEqual([])
    expect(d.finish()).toEqual([])
    const resumed = DshLogDecoder.resume(JSON.parse(JSON.stringify(d.checkpoint())) as DshDecoderState)
    expect(resumed.unavailable()).toEqual({ reason: 'seq', detail: '7 after 0' })
    expect(resumed.feed(Buffer.from(JSON.stringify(event('user/message', message('x'), 1)) + '\n'))).toEqual([])
  })

  it('reads plain logs and waits for an unfinished JSONL line', () => {
    const d = new DshLogDecoder('dsh:test')
    const changes = [...d.feed(Buffer.from(log(event('user/message', message('hello'), 0)) + '{unfinished')), ...d.finish()]
    expect(d.unavailable()).toBeNull()
    expect(ofType(replay(changes), 'user/message')).toHaveLength(1)
  })

  it('keeps prior human turns across compaction and names an unknown end', () => {
    const { events, d } = decode(log(
      event('user/message', message('original'), 0),
      event('user/message', { ...message('summary'), source: { kind: 'compact-checkpoint' } }, 1),
      event('assistant/message', assistant({ type: 'text', text: 'partial' }), 2),
      event('turn/end', { reason: { kind: 'cancelled' } }, 3),
    ))
    expect(d.unavailable()).toBeNull()
    expect(ofType(events, 'user/message').map(e => e.data.content)).toEqual([[{ kind: 'text', text: 'original' }]])
    expect(ofType(events, 'compaction/summary')[0]!.data.content).toEqual([{ kind: 'text', text: 'summary' }])
    expect(ofType(events, 'turn/end')[0]!.data).toMatchObject({ reason: 'unterminated', detail: 'unknown:cancelled' })
  })

  it('keeps long tool output whole in the journal (trimming is the projector\'s)', () => {
    const { events } = decode(log(
      event('tool/call', { callId: 'a', name: 'shell', arguments: '{}' }, 0),
      event('tool/result', { message: { toolCallId: 'a', content: [{ type: 'text', text: 'x'.repeat(5000) }] } }, 1),
    ))
    const content = ofType(events, 'tool/result')[0]!.data.content[0]
    expect(content?.kind === 'text' && content.text.length).toBe(5000)
  })

  it('shows a turn that failed before any reply with the error dsh recorded', () => {
    const { events } = decode(log(event('user/message', message('hello'), 0), event('turn/end', { turn: 1, reason: { kind: 'error', error: { message: '429: rate limited' } } }, 1)))
    expect(ofType(events, 'turn/end')[0]!.data).toEqual({ turn: 1, reason: 'error', detail: '429: rate limited' })
    expect(ofType(events, 'assistant/message')).toHaveLength(0)
  })

  it('shows the error a recorded dsh-tui turn ended on (a provider with no balance)', () => {
    // dsh-tui 0.19.0 with dsh-core 0.2.2-rc.1, its DeepSeek route at no balance, as Ovis recorded it
    const { events, d } = decode(fixture('dsh-tui-0.19.0-dsh-0.2.2-rc.1-error.jsonl'))
    expect(d.unavailable()).toBeNull()
    const sent = events.findIndex(e => e.type === 'user/message' && e.data.content.some(b => b.kind === 'text' && b.text === 'Reply with exactly: SHOULD-FAIL'))
    expect(sent).toBeGreaterThan(0)
    const end = events.slice(sent).find(e => e.type === 'turn/end')
    expect(end?.data).toMatchObject({ reason: 'error', detail: 'Insufficient Balance (request_id: ef4dff0b-9860-485e-bf1e-2adc49608099)' })
    // a later prompt still opens its own turn
    expect(events.slice(sent + 1).some(e => e.type === 'user/message')).toBe(true)
  })

  it('names a turn stopped by the user as such, and another abort as aborted', () => {
    const stopped = decode(log(event('user/message', message('hello'), 0), event('turn/end', { turn: 1, reason: { kind: 'aborted', reason: { kind: 'user' } } }, 1)))
    expect(ofType(stopped.events, 'turn/end')[0]!.data).toMatchObject({ reason: 'interrupted', detail: 'user' })
    const aborted = decode(log(event('user/message', message('hello'), 0), event('assistant/message', assistant({ type: 'text', text: 'Working' }), 1), event('turn/end', { turn: 1, reason: { kind: 'aborted' } }, 2)))
    expect(ofType(aborted.events, 'turn/end')[0]!.data).toMatchObject({ reason: 'aborted', detail: 'unknown' })
  })

  it('reads model and reasoning effort from request/header once each', () => {
    const header1 = (model: string, reasoningEffort?: string) => ({ header: { config: { model, ...(reasoningEffort ? { reasoningEffort } : {}) } } })
    const { events } = decode(log(event('request/header', header1('m1', 'high'), 0), event('request/header', header1('m1', 'high'), 1), event('request/header', header1('m2'), 2)))
    expect(ofType(events, 'settings/change').map(e => [e.data.key, e.data.value])).toEqual([['model', 'm1'], ['reasoning_effort', 'high'], ['model', 'm2']])
  })

  for (const [name, exchanges] of [['dsh-headless-0.2.1-rc.5.jsonl', 3], ['dsh-tui-0.17.0-dsh-0.2.1-rc.5.jsonl', 2]] as const) {
    it(`reads a real ${name.split('-0.')[0]} session (Ovis fixture)`, () => {
      const { events, d } = decode(fixture(name))
      expect(d.unavailable()).toBeNull()
      expect(d.stats().malformed).toBe(0)
      expect(Object.values(d.stats().byKind).reduce((n, k) => n + k.unknown, 0)).toBe(0)
      expect(ofType(events, 'user/message').filter(e => e.data.origin === 'human' && e.data.placement === 'transcript')).toHaveLength(exchanges)
      expect(ofType(events, 'settings/change').find(e => e.data.key === 'model')?.data.value).toBe('claude-haiku-4-5-20251001')
      expect(ofType(events, 'settings/change').some(e => e.data.key === 'reasoning_effort')).toBe(false)
      expect(JSON.stringify(events)).not.toContain('elided')
      const result = ofType(events, 'tool/result')[0]!
      expect(result.data.isError).toBe(false)
      expect(JSON.stringify(result.data.content)).toContain('alpha')
      expect(ofType(events, 'turn/end').map(e => e.data.reason)).toEqual(Array.from({ length: exchanges }, () => 'completed'))
      // seq is contiguous from 0 and every event id is unique
      expect(events.every((e, i) => e.seq === i)).toBe(true)
      expect(new Set(events.map(e => e.id)).size).toBe(events.length)
    })
  }

  for (const name of FIXTURES) {
    it(`gives the same journal for any byte split of ${name}`, () => {
      const bytes = fixture(name)
      const whole = replay(oneShot(new DshLogDecoder('dsh:x'), bytes))
      for (const [seed, max] of [[1, 7], [2, 64], [3, 1024], [4, 1]] as const) {
        expect(replay(chunked(new DshLogDecoder('dsh:x'), bytes, seed, max))).toEqual(whole)
      }
    })

    it(`resumes from a JSON checkpoint at every line of ${name}`, () => {
      const bytes = fixture(name)
      const whole = replay(oneShot(new DshLogDecoder('dsh:x'), bytes))
      for (const cut of lineCuts(bytes)) {
        const a = new DshLogDecoder('dsh:x')
        const before = a.feed(bytes.subarray(0, cut))
        const state = JSON.parse(JSON.stringify(a.checkpoint())) as DshDecoderState
        expect(state.consumedTo).toBe(cut)
        const b = DshLogDecoder.resume(state)
        expect(replay([...before, ...b.feed(bytes.subarray(cut)), ...b.finish()])).toEqual(whole)
      }
    })
  }
})

describe('dshReader', () => {
  it('detects a dsh launcher, dsh-tui host or the dsh app word, and nothing else', () => {
    expect(dshReader.detect({ worker: 'w', id: 't1', argv: ['node', '/usr/lib/node_modules/@deepseek-ai/dsh/lib/bin.js', '--profile', 'tui'] })).toBe(true)
    expect(dshReader.detect({ worker: 'w', id: 't1', app: 'dsh' })).toBe(true)
    expect(dshReader.detect({ worker: 'w', id: 't1', argv: ['/usr/bin/dsh', '-a', 'uptime'] })).toBe(false)
    expect(dshReader.detect({ worker: 'w', id: 't1', app: 'claude-code' })).toBe(false)
    expect(dshReader).toMatchObject({ harness: 'dsh', source: 'dsh-v4', echoesClientId: false })
  })

  it('decodes through createDecoder and dshDecoderFor, and dshDecoderFor refuses another session', () => {
    const bytes = Buffer.from(log(event('user/message', message('hi'), 0)))
    expect(ofType(replay(oneShot(dshReader.createDecoder(), bytes)), 'user/message')).toHaveLength(1)
    const own = dshDecoderFor({ sessionId: id })
    expect(ofType(replay(oneShot(own, bytes)), 'user/message')[0]!.stream).toBe(`dsh:${id}`)
    const other = dshDecoderFor({ sessionId: 'session-87654321-4321-4321-4321-cba987654321' })
    oneShot(other, bytes)
    expect(other.unavailable()?.reason).toBe('session-mismatch')
  })
})
