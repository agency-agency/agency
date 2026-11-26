// The chat-model contract: a dummy HarnessReader and a dummy ChatApi satisfy the interfaces, an hc record of the
// v0.1.22 schema's shape satisfies HcTerminalLike, the spike's JournalWindow and paginate behave, and a ChatSnapshot
// survives a JSON round trip. Synthetic text only.
import { describe, expect, it } from 'vitest'
import {
  CHAT_CALLER, CHAT_LABELS, CHAT_MESSAGE_MAX, liveOptedIn, JOURNAL_FORMAT, JournalWindow, LineDecoder, MAX_TURNS, PAGE_OPTIONS, PAGE_PROMPTS,
  SEEN_LABEL, TOOL_OUTPUT_CHARS, TRANSCRIPT_WINDOW_BYTES, emptyStats, paginate, textKey,
} from '../src/index.ts'
import type {
  BaseState, ChatApi, ChatEvent, ChatSnapshot, ConversationResponse, HarnessReader, HcEventDataMap, HcEventLike,
  HcLike, HcTerminalLike, JournalChange, JournalEntry, JournalEvent, LaunchPlan, SendReceipt, SourcePos,
  TranscriptRef, WorkerCard, WorkerProbe,
} from '../src/index.ts'

// A toy line format: {"t":"user","id":..,"text":..} opens a turn, {"t":"assistant","id":..,"text":..} answers and
// closes it. It exercises the copied LineDecoder plumbing the way a real reader does.
interface ToyState extends BaseState { turn: number }

class ToyDecoder extends LineDecoder<ToyState> {
  static fresh(stream: string): ToyDecoder {
    return new ToyDecoder({ v: 1, stream, consumedTo: 0, line: 0, seq: 0, lastTime: 0, held: null, stats: emptyStats(), turn: -1 })
  }
  protected timeOf(r: Record<string, any>): number { return typeof r['ts'] === 'number' ? r['ts'] : NaN }
  protected atEnd(): void {}
  protected record(r: Record<string, any>, src: SourcePos): void {
    if (r['t'] === 'user') {
      this.kind('user', 'mapped')
      this.s.turn = this.s.seq
      this.emit('turn/start', { turn: this.s.turn, origin: 'human' }, `${r['id']}:start`, src)
      this.emit('user/message', {
        turn: this.s.turn, messageId: r['id'], placement: 'transcript', origin: 'human',
        correlation: { textKey: textKey(r['text']) }, content: [{ kind: 'text', text: r['text'] }],
      }, r['id'], src)
    } else if (r['t'] === 'assistant') {
      this.kind('assistant', 'mapped')
      this.emit('assistant/message', { turn: this.s.turn, step: 0, messageId: r['id'], content: [{ kind: 'text', text: r['text'] }] }, r['id'], src)
      this.emit('turn/end', { turn: this.s.turn, reason: 'completed' }, `${r['id']}:end`, src)
    } else {
      this.kind(String(r['t']), 'unknown')
    }
  }
}

const TOY = [
  { t: 'user', id: 'u1', text: 'say hello', ts: 1_000 },
  { t: 'assistant', id: 'a1', text: 'hello', ts: 2_000 },
  { t: 'user', id: 'u2', text: 'say bye', ts: 3_000 },
  { t: 'assistant', id: 'a2', text: 'bye', ts: 4_000 },
].map((r) => JSON.stringify(r) + '\n').join('')

function durable(changes: readonly JournalChange[]): JournalEvent[] {
  const w = new JournalWindow()
  for (const c of changes) w.apply(c)
  return w.durable()
}

const toyReader: HarnessReader<ToyState> = {
  harness: 'toy',
  source: 'toy-jsonl',
  echoesClientId: false,
  detect: (p: WorkerProbe) => p.argv?.[0] === 'toy-agent' || p.app === 'toy',
  decorateLaunch(plan: LaunchPlan, opts: { worker: string }) {
    const sessionId = `00000000-0000-4000-8000-${opts.worker.padStart(12, '0').slice(-12)}`
    const ref: TranscriptRef = { harness: 'toy', path: `${plan.cwd}/.toy/${sessionId}.jsonl`, sessionId, cwd: plan.cwd }
    return { plan: { ...plan, argv: [...plan.argv, '--session-id', sessionId] }, ref }
  },
  locate: async (p: WorkerProbe) => {
    const id = p.labels?.[CHAT_LABELS.session]
    return id === undefined ? undefined : { harness: 'toy', path: `/fixtures/${id}.jsonl`, sessionId: id }
  },
  createDecoder: (checkpoint?: ToyState) => (checkpoint ? new ToyDecoder(checkpoint) : ToyDecoder.fresh('toy:s1')),
}

describe('HarnessReader', () => {
  it('detects, decorates a launch and locates without touching a store', async () => {
    expect(toyReader.detect({ worker: 'w1', id: 't7', argv: ['toy-agent'] })).toBe(true)
    expect(toyReader.detect({ worker: 'w1', id: 't7', argv: ['fish'] })).toBe(false)
    const out = toyReader.decorateLaunch!({ argv: ['toy-agent'], env: {}, cwd: '/w' }, { worker: 'w1' })
    expect(out.plan.argv).toEqual(['toy-agent', '--session-id', out.ref!.sessionId])
    expect(await toyReader.locate({ worker: 'w1', id: 't7', labels: { 'floor.chat.session': 's1' } }))
      .toEqual({ harness: 'toy', path: '/fixtures/s1.jsonl', sessionId: 's1' })
    expect(await toyReader.locate({ worker: 'w1', id: 't7' })).toBeUndefined()
  })

  it('decodes the same events for any byte split, and resumes from a JSON checkpoint', () => {
    const bytes = new TextEncoder().encode(TOY)
    const whole = toyReader.createDecoder()
    const all = durable([...whole.feed(bytes), ...whole.finish()])
    expect(all.map((e) => e.type)).toEqual([
      'turn/start', 'user/message', 'assistant/message', 'turn/end',
      'turn/start', 'user/message', 'assistant/message', 'turn/end',
    ])
    expect(all.map((e) => e.seq)).toEqual([0, 1, 2, 3, 4, 5, 6, 7])
    expect(whole.stats().records).toBe(4)

    const cut = TOY.indexOf('\n') + 10 // inside the second record
    const first = toyReader.createDecoder()
    const a = first.feed(bytes.subarray(0, cut))
    const saved: ToyState = JSON.parse(JSON.stringify(first.checkpoint()))
    expect(saved.consumedTo).toBe(TOY.indexOf('\n') + 1)
    const resumed = toyReader.createDecoder(saved)
    const b = [...resumed.feed(bytes.subarray(saved.consumedTo)), ...resumed.finish()]
    expect(durable([...a, ...b])).toEqual(all)

    let split: JournalChange[] = []
    const bytewise = toyReader.createDecoder()
    for (let i = 0; i < bytes.length; i += 5) split = [...split, ...bytewise.feed(bytes.subarray(i, i + 5))]
    expect(durable([...split, ...bytewise.finish()])).toEqual(all)
  })
})

describe('journal contract (spike copy)', () => {
  it('keeps the proposal format id and the four window verbs', () => {
    expect(JOURNAL_FORMAT).toBe('agent-journal/0-proposal.2')
    const ev = (seq: number, type: 'user/message' | 'turn/start'): JournalEntry => ({
      type: 'event',
      event: type === 'turn/start'
        ? { type, seq, time: seq, id: `e${seq}`, stream: 's', data: { turn: seq, origin: 'human' } }
        : { type, seq, time: seq, id: `e${seq}`, stream: 's', data: { turn: seq, messageId: `m${seq}`, placement: 'transcript', origin: 'human', correlation: {}, content: [] } },
    })
    const w = new JournalWindow()
    w.apply({ kind: 'replace', entries: [ev(2, 'turn/start'), ev(3, 'user/message')] })
    w.apply({ kind: 'prepend', entries: [ev(0, 'turn/start'), ev(1, 'user/message')] })
    w.apply({ kind: 'append', entries: [{ type: 'transient', event: { type: 'assistant/live-chunk', seq: 3, time: 4, data: { attemptId: 'x', turn: 2, step: 0, chunk: { kind: 'text', text: '…' } } } }] })
    expect(w.transientCount()).toBe(1)
    w.apply({ kind: 'settle-assistant', attemptId: 'x' }, false)
    expect(w.transientCount()).toBe(0)
    expect(w.durable().map((e) => e.seq)).toEqual([0, 1, 2, 3])
    expect(w.revision).toBe(4)
    const page = paginate(w.durable(), undefined, { maxMessages: 1 })
    expect(page).toEqual({ events: w.durable().slice(3), hasMore: true, capped: true })
    expect(PAGE_OPTIONS.turnWindow.minTurns).toBe(2)
  })
})

describe('HcLike', () => {
  it('takes a v0.1.22 Terminal record and the README event shapes', () => {
    // The fields terminal.list returns in herdr-core v0.1.22 (schema `required` plus what chat reads).
    const t7: HcTerminalLike = {
      address: 't7', name: 'cc2', argv: ['claude'], cwd: '/w', state: 'live', created_ms: 1, screen: 'exact',
      cols: 120, rows: 40, pid: 4242, title: 'claude', turn: 3, labels: { 'floor.id': 'main', [SEEN_LABEL]: '2' },
      status: { state: 'blocked', kind: 'permission', msg: 'Bash', progress: null, app: 'claude-code' },
      status_ms: 5, reported: true, records: {}, foreground: { pid: 4242, name: 'claude', argv: ['claude'], cwd: '/w' },
      reason: null, exit_code: null, signal: null, finished_ms: null, parent: null, template: null, keep: false,
    }
    const finished: HcEventDataMap['finished'] = { reason: 'exited', exit_code: 0, signal: null, finished_ms: 9 }
    const events: HcEventLike[] = [
      { type: 'turn', terminal: 't7', seq: 10, data: { turn: 4, state: 'done' } satisfies HcEventDataMap['turn'] },
      { type: 'finished', terminal: 't7', seq: 11, data: finished },
      { type: 'doc', seq: 12, data: { name: 'herdr-app', version: 2 } satisfies HcEventDataMap['doc'] },
    ]
    const seen: string[] = []
    const hc: HcLike = {
      call: async <T>(method: string, params?: Record<string, unknown>) =>
        ({ method, params, terminals: [t7] }) as unknown as T,
      subscribe(h) {
        h.snapshot([t7], 9)
        for (const e of events) h.event(e)
        return () => seen.push('unsubscribed')
      },
    }
    const off = hc.subscribe({ snapshot: (ts, seq) => seen.push(`snapshot ${ts.map((t) => t.address)} @${seq}`), event: (e) => seen.push(`${e.type}@${e.seq}`) })
    off()
    expect(seen).toEqual(['snapshot t7 @9', 'turn@10', 'finished@11', 'doc@12', 'unsubscribed'])
  })
})

describe('ChatApi', () => {
  const card: WorkerCard = {
    worker: 'cc2', id: 't7', harness: 'claude', title: 'claude', cwd: '/w', status: 'blocked', blockedKind: 'permission',
    msg: 'Bash', turn: 3, seenTurn: 2, unseen: true, bound: true, source: 'claude-jsonl',
  }
  const conversation: ConversationResponse = {
    source: 'claude-jsonl',
    history_id: 'h1',
    cursor: null,
    metadata: { model: 'claude-opus-5-5', reasoning_effort: null, permission_mode: 'default', context: { used: 1200, window: null } },
    turns: [
      { role: 'user', ts: '2026-11-26T00:00:00.000Z', parts: [{ kind: 'text', text: 'say hello' }, { kind: 'image', media_type: 'image/png', ref: 'inline:0011' }] },
      {
        role: 'assistant', ts: '2026-11-26T00:00:01.000Z', end_ts: '2026-11-26T00:00:03.000Z',
        parts: [
          { kind: 'thinking', text: 'short' },
          { kind: 'tool', name: 'Bash', summary: 'echo hi', input: '{"command":"echo hi"}', output: 'hi', state: 'ok', call_id: 'c1' },
          { kind: 'notice', text: 'queued while working', source: 'peer:cc3' },
          { kind: 'compact', text: 'summary', tokens_before: 10 },
          { kind: 'shell', command: 'ls', stdout: 'a' },
          { kind: 'skill', skill: { name: 'drain', evidence: 'invocation', status: 'requested' } },
          { kind: 'text', text: 'hello', phase: 'final_answer' },
        ],
      },
    ],
  }
  const snapshot: ChatSnapshot = {
    worker: card,
    conversation,
    pending: [{ clientId: 'c-1', text: 'next', state: 'held', at: 4, reason: 'worker busy' }],
    approvals: [{ id: 'ap1', worker: 'cc2', tool: 'Bash', title: 'Run echo hi', body: 'echo hi', at: 5 }],
    rev: 7,
  }

  function dummyApi(): ChatApi & { log: string[] } {
    const log: string[] = []
    const listeners = new Set<(e: ChatEvent) => void>()
    const tell = (e: ChatEvent) => { for (const l of listeners) l(e) }
    return {
      log,
      workers: () => [card],
      snapshot: async (worker, opts) => {
        log.push(`snapshot ${worker} ${opts?.before ?? '-'}`)
        return structuredClone(snapshot)
      },
      follow(worker, onEvent) {
        listeners.add(onEvent)
        onEvent({ type: 'worker', worker: card })
        log.push(`follow ${worker}`)
        return () => listeners.delete(onEvent)
      },
      send: async (worker, req): Promise<SendReceipt> => {
        log.push(`send ${worker} ${req.mode ?? 'auto'}`)
        if (req.text.length > CHAT_MESSAGE_MAX) return { clientId: req.clientId, state: 'refused', reason: 'too long' }
        tell({ type: 'pending', pending: [{ clientId: req.clientId, text: req.text, state: 'accepted', at: 6 }] })
        return { clientId: req.clientId, state: 'accepted' }
      },
      interrupt: async (worker) => { log.push(`interrupt ${worker}`) },
      answer: async (worker, id, decision) => {
        log.push(`answer ${worker} ${id} ${decision}`)
        tell({ type: 'approvals', approvals: [] })
      },
      markSeen: async (worker) => {
        log.push(`seen ${worker}`)
        tell({ type: 'worker', worker: { ...card, seenTurn: card.turn, unseen: false } })
      },
    }
  }

  it('is satisfied by a dummy service, end to end over the interface', async () => {
    const api = dummyApi()
    const got: ChatEvent[] = []
    const off = api.follow('cc2', (e) => got.push(e))
    expect(api.workers()).toEqual([card])
    expect((await api.snapshot('cc2', { before: 'cur', limit: PAGE_PROMPTS })).rev).toBe(7)
    expect(await api.send('cc2', { text: 'go', clientId: 'c-2' })).toEqual({ clientId: 'c-2', state: 'accepted' })
    expect((await api.send('cc2', { text: 'x'.repeat(CHAT_MESSAGE_MAX + 1), clientId: 'c-3', mode: 'steer' })).state).toBe('refused')
    await api.answer('cc2', 'ap1', 'allow')
    await api.interrupt('cc2')
    await api.markSeen('cc2')
    off()
    await api.markSeen('cc2')
    expect(got.map((e) => e.type)).toEqual(['worker', 'pending', 'approvals', 'worker'])
    expect(api.log).toEqual([
      'follow cc2', 'snapshot cc2 cur', 'send cc2 auto', 'send cc2 steer', 'answer cc2 ap1 allow', 'interrupt cc2',
      'seen cc2', 'seen cc2',
    ])
  })

  it('round-trips a ChatSnapshot through JSON unchanged', () => {
    const back: ChatSnapshot = JSON.parse(JSON.stringify(snapshot))
    expect(back).toEqual(snapshot)
    const ev: ChatEvent = { type: 'conversation', rev: 8, change: { verb: 'patch-last', turn: conversation.turns[1]! } }
    expect(JSON.parse(JSON.stringify(ev))).toEqual(ev)
  })

  it('pins the shared limits and names', () => {
    expect({ CHAT_MESSAGE_MAX, TOOL_OUTPUT_CHARS, TRANSCRIPT_WINDOW_BYTES, PAGE_PROMPTS, MAX_TURNS, SEEN_LABEL, CHAT_CALLER })
      .toEqual({
        CHAT_MESSAGE_MAX: 20_000, TOOL_OUTPUT_CHARS: 4_000, TRANSCRIPT_WINDOW_BYTES: 16_777_216, PAGE_PROMPTS: 50,
        MAX_TURNS: 100, SEEN_LABEL: 'herdr.seen', CHAT_CALLER: 'floor:chat',
      })
    // orchestrator resolution 16: chat's labels sit in the floor's namespace; the read bit stays Herdr's
    // N3b: floor.chat.live is the live preview's per-worker opt-in, which chat reads and never writes
    expect(CHAT_LABELS).toEqual({ harness: 'floor.chat.harness', session: 'floor.chat.session', config: 'floor.chat.config', live: 'floor.chat.live' })
  })

  it('N3b: liveOptedIn reads floor.chat.live: 1, on, true or yes is in; absent or anything else is off', () => {
    for (const v of ['1', 'on', 'true', 'yes', ' ON ']) expect(liveOptedIn({ 'floor.chat.live': v }), v).toBe(true)
    for (const v of ['', '0', 'off', 'false', 'no', '2']) expect(liveOptedIn({ 'floor.chat.live': v }), v).toBe(false)
    expect(liveOptedIn({})).toBe(false)
    expect(liveOptedIn(undefined)).toBe(false)
    expect(liveOptedIn({ 'floor.chat.liveX': '1', 'floor.chat.harness': 'claude' })).toBe(false)
  })
})
