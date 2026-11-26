// FixtureChatApi: a ChatApi over canned, synthetic conversations, for the specs and for bin/chat-web-dev.mjs.
// No hc, no transcript, no agent. With `autoplay` (the dev server) a send plays a short scripted exchange: the pending
// item walks queued → sending → accepted → delivered, the prompt and an answer are appended, and a prompt that starts
// with "run " raises an approval card first. Without autoplay (the specs) nothing happens unless a spec drives it with
// pushChange, setWorker, setPending, setApprovals, alert and remove.
// C14: a send to a blocked worker is held (Send again or Cancel on the page); a steer send walks through agent-queued
// first; cancel takes back a queued or held item; interrupt of a working or blocked worker adds the Stopped notice the
// projector writes for the reader's stop mark.
import type {
  Alert, ApprovalCard, ChatApi, ChatEvent, ChatSnapshot, PendingSend, SendReceipt, TurnChange, WorkerCard,
} from '@factory-floor/chat-model/api'
import type { ConversationPart, ConversationTurn } from '@factory-floor/chat-model/protocol'
import { ChatError, HistoryChangedError, UnknownWorkerError } from '../errors.ts'

export interface FixtureOptions {
  /** Play a scripted exchange after each send (the dev server). Default false. */
  autoplay?: boolean
  /** The delay between scripted steps. Default 400 ms. */
  stepMs?: number
  /** Turns in one page of a snapshot. Default 12. */
  pageSize?: number
  now?: () => number
}

interface FixtureWorker {
  card: WorkerCard
  historyId: string
  turns: ConversationTurn[]
  rev: number
  pending: PendingSend[]
  approvals: ApprovalCard[]
  listeners: Set<(e: ChatEvent) => void>
  /** What `answer` does for a held approval, set by the scripted exchange. */
  onAnswer?: (decision: 'allow' | 'deny') => void
}

const T0 = Date.parse('2026-11-26T01:00:00.000Z')
const iso = (offsetS: number): string => new Date(T0 + offsetS * 1000).toISOString()

const text = (t: string, phase?: 'commentary' | 'final_answer'): ConversationPart => (phase ? { kind: 'text', text: t, phase } : { kind: 'text', text: t })
const tool = (name: string, summary: string, input: unknown, output: string, extra: Partial<Extract<ConversationPart, { kind: 'tool' }>> = {}): ConversationPart => ({
  kind: 'tool', name, summary, input: JSON.stringify(input), output, state: 'ok', call_id: `toolu_${name}_${summary.length}`, ...extra,
})

/** The demo conversation: older filler turns (so Load earlier has pages), then a tool-using exchange. Synthetic. */
export function demoTurns(older = 24): ConversationTurn[] {
  const turns: ConversationTurn[] = []
  for (let i = 0; i < older; i++) {
    const at = i * 60
    turns.push({ role: 'user', ts: iso(at), parts: [text(`Earlier prompt ${i + 1}: check step ${i + 1} of the build.`)] })
    turns.push({
      role: 'assistant', ts: iso(at + 5), end_ts: iso(at + 20),
      parts: [tool('Bash', `make step-${i + 1}`, { command: `make step-${i + 1}` }, `step ${i + 1}: ok`), text(`Step ${i + 1} passed. **Nothing** to fix.`, 'final_answer')],
    })
  }
  const at = older * 60 + 60
  turns.push({ role: 'user', ts: iso(at), parts: [text('List the files here and summarise the README.\nKeep it short.')] })
  turns.push({
    role: 'assistant', ts: iso(at + 2), end_ts: iso(at + 41),
    parts: [
      { kind: 'thinking', text: 'The user wants a listing and a summary. Run ls, then read README.md.' },
      text('Looking at the directory first.', 'commentary'),
      tool('Bash', 'ls -la', { command: 'ls -la', description: 'List files' }, 'README.md\npackage.json\nsrc/\ntest/'),
      tool('Read', 'README.md', { file_path: '/work/demo/README.md' }, '# Demo\n\nA tiny package that greets people.\n', { output_size: 4096 }),
      tool('Edit', 'notes.md', { file_path: '/work/demo/notes.md', old_string: 'a', new_string: 'b' }, 'File not found', { error: true, state: 'error' }),
      text([
        '## Summary',
        '',
        'The folder holds a small package:',
        '',
        '- `README.md`: says it **greets people**',
        '- `package.json` and `src/`',
        '- `test/`',
        '',
        '| File | Kind |',
        '|:-----|-----:|',
        '| README.md | doc |',
        '| src/ | code |',
        '',
        '```ts',
        "export const greet = (name: string) => `hello ${name}`",
        '```',
        '',
        'See [the guide](https://example.com/guide) for more.',
      ].join('\n'), 'final_answer'),
    ],
  })
  turns.push({ role: 'user', ts: iso(at + 120), parts: [{ kind: 'notice', text: 'Background job finished: build #12 ok.', source: 'async-result' }] })
  turns.push({
    role: 'assistant', ts: iso(at + 121), end_ts: iso(at + 130),
    parts: [{ kind: 'compact', text: 'Earlier: listed the files and summarised the README.', tokens_before: 81234, tokens_after: 9120 }, text('Noted the build result.', 'final_answer')],
  })
  return turns
}

function card(worker: string, id: string, patch: Partial<WorkerCard>): WorkerCard {
  return { worker, id, harness: 'claude', status: 'idle', turn: 0, seenTurn: null, unseen: false, bound: true, source: 'claude-jsonl', ...patch }
}

export class FixtureChatApi implements ChatApi {
  readonly calls: { method: string; worker: string; args?: unknown }[] = []
  private readonly map = new Map<string, FixtureWorker>()
  private readonly timers = new Set<ReturnType<typeof setTimeout>>()
  private readonly opts: Required<Omit<FixtureOptions, 'now'>> & { now: () => number }

  constructor(opts: FixtureOptions = {}) {
    this.opts = { autoplay: opts.autoplay ?? false, stepMs: opts.stepMs ?? 400, pageSize: opts.pageSize ?? 12, now: opts.now ?? (() => Date.now()) }
    const demo = demoTurns()
    this.add(card('demo', 't1', { cwd: '/work/demo', title: 'demo package', turn: 26, seenTurn: 25, unseen: true, status: 'done' }), demo)
    this.add(card('busy', 't2', { harness: 'codex', source: 'codex-rollout', status: 'blocked', blockedKind: 'permission', msg: 'Run git push?', turn: 3, seenTurn: 3 }), demoTurns(1).slice(0, 3), [
      { id: 'ap-1', worker: 'busy', tool: 'Bash', title: 'Run a command', body: '$ git push origin main\n<script>alert(1)</script> stays text', at: T0 },
    ])
    this.add(card('plain', 't3', { harness: undefined, source: undefined, bound: false, status: 'idle' }), [])
  }

  /** Adds (or replaces) a worker with these turns and approvals. */
  add(c: WorkerCard, turns: ConversationTurn[], approvals: ApprovalCard[] = []): void {
    this.map.set(c.worker, { card: c, historyId: `h-${c.id}-1`, turns: [...turns], rev: 1, pending: [], approvals, listeners: new Set() })
  }

  private get(worker: string): FixtureWorker {
    const w = this.map.get(worker)
    if (!w) throw new UnknownWorkerError(worker)
    return w
  }

  private emit(w: FixtureWorker, ev: ChatEvent): void {
    for (const l of [...w.listeners]) l(ev)
  }

  workers(): WorkerCard[] {
    return [...this.map.values()].map((w) => w.card)
  }

  async snapshot(worker: string, opts: { before?: string; limit?: number } = {}): Promise<ChatSnapshot> {
    const w = this.get(worker)
    const limit = opts.limit ?? this.opts.pageSize
    let end = w.turns.length
    if (opts.before !== undefined) {
      const m = /^(.+):(\d+)$/.exec(opts.before)
      if (!m || m[1] !== w.historyId || Number(m[2]) > w.turns.length) throw new HistoryChangedError()
      end = Number(m[2])
    }
    const start = Math.max(0, end - limit)
    return {
      worker: w.card,
      conversation: {
        source: w.card.source ?? 'scrollback',
        history_id: w.historyId,
        turns: w.turns.slice(start, end),
        cursor: start === 0 ? null : `${w.historyId}:${start}`,
        metadata: { model: 'fixture-model', reasoning_effort: null },
        ...(w.card.bound ? {} : { unavailable: 'not_found' as const }),
      },
      pending: w.pending,
      approvals: w.approvals,
      rev: w.rev,
    }
  }

  follow(worker: string, onEvent: (e: ChatEvent) => void): () => void {
    const w = this.get(worker)
    w.listeners.add(onEvent)
    return () => {
      w.listeners.delete(onEvent)
    }
  }

  async send(worker: string, req: { text: string; clientId: string; mode?: 'auto' | 'steer' }): Promise<SendReceipt> {
    const w = this.get(worker)
    this.calls.push({ method: 'send', worker, args: req })
    if (w.card.status === 'closed') return { clientId: req.clientId, state: 'refused', reason: 'closed' }
    const before = w.pending.find((p) => p.clientId === req.clientId)
    // the same clientId again only moves a held item (a new press); anything else answers what it is
    if (before && before.state !== 'held') return receiptOf(before)
    const mode = (before?.mode ?? (req.mode === 'steer' ? 'steer' : undefined))
    const base = { clientId: req.clientId, text: before?.text ?? req.text, at: this.opts.now(), ...(mode ? { mode } : {}) }
    const entry: PendingSend = w.card.status === 'blocked'
      ? { ...base, state: 'held', reason: 'blocked' }
      : { ...base, state: 'accepted' }
    this.setPending(worker, [...w.pending.filter((p) => p.clientId !== req.clientId), entry])
    if (this.opts.autoplay && entry.state === 'accepted') this.play(worker, entry)
    return receiptOf(entry)
  }

  async interrupt(worker: string): Promise<void> {
    const w = this.get(worker)
    this.calls.push({ method: 'interrupt', worker })
    if (w.card.status === 'working' || w.card.status === 'blocked') {
      this.pushChange(worker, { verb: 'append', turns: [{ role: 'user', ts: new Date(this.opts.now()).toISOString(), parts: [{ kind: 'notice', text: 'Stopped', source: 'stopped' }] }] })
    }
    this.setWorker(worker, { status: 'idle', msg: 'interrupted', blockedKind: undefined })
  }

  async cancel(worker: string, clientId: string): Promise<boolean> {
    const w = this.get(worker)
    this.calls.push({ method: 'cancel', worker, args: { clientId } })
    const p = w.pending.find((x) => x.clientId === clientId)
    if (!p || (p.state !== 'queued' && p.state !== 'held')) return false
    this.setPending(worker, w.pending.filter((x) => x.clientId !== clientId))
    return true
  }

  async answer(worker: string, approvalId: string, decision: 'allow' | 'deny'): Promise<void> {
    const w = this.get(worker)
    this.calls.push({ method: 'answer', worker, args: { approvalId, decision } })
    if (!w.approvals.some((a) => a.id === approvalId)) throw new ChatError('unknown_approval', `no approval ${approvalId}`)
    this.setApprovals(worker, w.approvals.filter((a) => a.id !== approvalId))
    const then = w.onAnswer
    w.onAnswer = undefined
    if (then) then(decision)
    else this.setWorker(worker, { status: 'working', blockedKind: undefined, msg: undefined })
  }

  async markSeen(worker: string): Promise<void> {
    const w = this.get(worker)
    this.calls.push({ method: 'seen', worker })
    if (w.card.seenTurn === w.card.turn && !w.card.unseen) return
    this.setWorker(worker, { seenTurn: w.card.turn, unseen: false })
  }

  // Drivers for specs and the scripted exchange.

  /** Applies a change to the worker's conversation, bumps rev by one and emits it. Returns the new rev. */
  pushChange(worker: string, change: TurnChange): number {
    const w = this.get(worker)
    if (change.verb === 'replace') {
      w.turns = [...change.turns]
      w.historyId = `${w.historyId.replace(/-\d+$/, '')}-${Number(w.historyId.split('-').at(-1)) + 1}`
    } else if (change.verb === 'append') w.turns.push(...change.turns)
    else if (change.verb === 'prepend') w.turns.unshift(...change.turns)
    else if (w.turns.length === 0) w.turns.push(change.turn)
    else w.turns[w.turns.length - 1] = change.turn
    w.rev += 1
    this.emit(w, { type: 'conversation', rev: w.rev, change })
    return w.rev
  }

  /** Emits a conversation event with this rev without touching the conversation (rev-gap and duplicate specs). */
  emitRaw(worker: string, ev: ChatEvent): void {
    this.emit(this.get(worker), ev)
  }

  setWorker(worker: string, patch: Partial<WorkerCard>): void {
    const w = this.get(worker)
    const next = { ...w.card, ...patch } as WorkerCard & Record<string, unknown>
    for (const k of Object.keys(next)) if (next[k] === undefined) delete next[k]
    w.card = next
    this.emit(w, { type: 'worker', worker: w.card })
  }

  setPending(worker: string, pending: PendingSend[]): void {
    const w = this.get(worker)
    w.pending = pending
    this.emit(w, { type: 'pending', pending })
  }

  setApprovals(worker: string, approvals: ApprovalCard[]): void {
    const w = this.get(worker)
    w.approvals = approvals
    this.emit(w, { type: 'approvals', approvals })
  }

  alert(worker: string, alert: Omit<Alert, 'worker' | 'at'> & { at?: number }): void {
    const w = this.get(worker)
    this.emit(w, { type: 'alert', alert: { worker, at: this.opts.now(), ...alert } })
  }

  /** The worker's terminal is gone: listeners get `gone`, later calls 404. */
  remove(worker: string): void {
    const w = this.get(worker)
    this.emit(w, { type: 'gone' })
    w.listeners.clear()
    this.map.delete(worker)
  }

  listenerCount(worker: string): number {
    return this.map.get(worker)?.listeners.size ?? 0
  }

  /** Stops scripted exchanges still running. */
  close(): void {
    for (const t of this.timers) clearTimeout(t)
    this.timers.clear()
  }

  /** Runs the steps one stepMs apart, while the worker exists. */
  private later(worker: string, steps: (() => void)[]): void {
    let i = 0
    const next = (): void => {
      const step = steps[i++]
      if (!step) return
      const t = setTimeout(() => {
        this.timers.delete(t)
        if (!this.map.has(worker)) return
        step()
        next()
      }, this.opts.stepMs)
      this.timers.add(t)
    }
    next()
  }

  /** The scripted exchange for one send (autoplay only). */
  private play(worker: string, entry: PendingSend): void {
    const w = this.get(worker)
    const step = (state: PendingSend['state']): void =>
      this.setPending(worker, w.pending.map((p) => (p.clientId === entry.clientId ? { ...p, state } : p)))
    const turn = (): number => w.card.turn
    const ts = (): string => new Date(this.opts.now()).toISOString()
    const command = /^run\s+(.+)$/i.exec(entry.text.trim())?.[1]
    const answerText = /^say hello\b/i.test(entry.text.trim())
      ? 'Hello! This answer came from the **fixture**: no agent ran.'
      : `You said:\n\n> ${entry.text.split('\n').join('\n> ')}\n\nThis is a *fixture* answer.`
    const finish = (parts: ConversationPart[]): void => {
      this.pushChange(worker, { verb: 'patch-last', turn: { role: 'assistant', ts: ts(), end_ts: ts(), parts } })
      this.setWorker(worker, { status: 'done', turn: turn(), unseen: true, msg: undefined, blockedKind: undefined })
      this.alert(worker, { kind: 'done' })
    }
    this.later(worker, [
      ...(entry.mode === 'steer' ? [() => step('agent-queued')] : []),
      () => step('delivered'),
      () => {
        this.setPending(worker, w.pending.filter((p) => p.clientId !== entry.clientId))
        this.pushChange(worker, { verb: 'append', turns: [{ role: 'user', ts: ts(), parts: [text(entry.text)] }] })
        this.setWorker(worker, { status: 'working', turn: turn() + 1 })
        this.pushChange(worker, { verb: 'append', turns: [{ role: 'assistant', ts: ts(), parts: [text('Working on it…', 'commentary')] }] })
      },
      () => {
        if (command === undefined) {
          const half = answerText.slice(0, Math.ceil(answerText.length / 2))
          this.pushChange(worker, { verb: 'patch-last', turn: { role: 'assistant', ts: ts(), parts: [text(half, 'final_answer')] } })
          return
        }
        const call = tool('Bash', command, { command }, '', { state: 'pending' })
        this.pushChange(worker, { verb: 'patch-last', turn: { role: 'assistant', ts: ts(), parts: [call] } })
        this.setWorker(worker, { status: 'blocked', blockedKind: 'permission', msg: `Allow Bash: ${command}?` })
        const id = `ap-${entry.clientId.slice(0, 8)}`
        w.onAnswer = (decision) => {
          this.setWorker(worker, { status: 'working', blockedKind: undefined, msg: undefined })
          const done = decision === 'allow'
            ? tool('Bash', command, { command }, command.startsWith('echo ') ? command.slice(5) : 'ok')
            : tool('Bash', command, { command }, 'Denied by factory-floor.', { error: true, state: 'error' })
          this.later(worker, [() => finish([done, text(decision === 'allow' ? `Ran \`${command}\`.` : 'The command was denied.', 'final_answer')])])
        }
        this.setApprovals(worker, [...w.approvals, { id, worker, tool: 'Bash', title: 'Run a command', body: `$ ${command}`, at: this.opts.now() }])
      },
      () => {
        if (command === undefined) finish([text(answerText, 'final_answer')])
      },
    ])
  }
}

function receiptOf(p: PendingSend): SendReceipt {
  return { clientId: p.clientId, state: p.state, ...(p.reason !== undefined ? { reason: p.reason } : {}) }
}
