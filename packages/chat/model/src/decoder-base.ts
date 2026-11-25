// From the M4b journal spike (2026-11-20), agent-journal/0-proposal.2
/**
 * Shared plumbing for the M4b decoders (DSH session log v4, Codex rollout): byte-split line framing, counts,
 * contiguous journal seq, change coalescing, and a JSON checkpoint. PROPOSAL code, 20 Nov 2026 (agent M4b).
 * It follows M4a's ClaudeJsonlDecoder (claude-decoder.ts) so all three decoders behave the same way at the edges.
 */
import { createHash } from 'node:crypto'
import type {
  ContentBlock, DecoderStats, JournalChange, JournalDecoder, JournalEntry, JournalEvent, JournalEventMap,
  JournalEventType, LiveChunkEvent, SourcePos, StreamId,
} from './journal-contract.ts'

export function textKey(text: string): string {
  return createHash('sha256').update(text.replace(/\s+/g, ' ').trim()).digest('hex').slice(0, 16)
}
export function asObj(v: unknown): Record<string, any> | null {
  return v !== null && typeof v === 'object' && !Array.isArray(v) ? v as Record<string, any> : null
}
export function numbersOf(v: unknown): { [key: string]: number } | undefined {
  const o = asObj(v)
  if (!o) return undefined
  const out: { [key: string]: number } = {}
  for (const [k, x] of Object.entries(o)) if (typeof x === 'number') out[k] = x
  return Object.keys(out).length > 0 ? out : undefined
}
export function inlineRef(data: unknown): string {
  return typeof data === 'string' ? `inline:${createHash('sha256').update(data).digest('hex').slice(0, 16)}` : 'inline:?'
}
export function parseArgs(raw: unknown): any {
  if (typeof raw !== 'string') return raw ?? null
  try { return JSON.parse(raw) } catch { return raw }
}

/** An event built before its seq is known (held while a Turn's origin is unresolved). */
export interface Draft { type: JournalEventType; data: any; id: string; src: SourcePos; time: number; ignorable?: true; settle?: string }

export interface BaseState {
  v: 1
  stream: StreamId
  consumedTo: number
  line: number
  seq: number
  lastTime: number
  /** Drafts held until the open Turn's origin is known; flushed in order (DSH writes turn/start before the prompt). */
  held: Draft[] | null
  stats: DecoderStats & { extra: { [key: string]: number } }
}

export function emptyStats(): BaseState['stats'] {
  return {
    records: 0, bytes: 0, malformed: 0, maxRecordBytes: 0, byKind: {}, events: {}, transientChunks: 0, settles: 0,
    toolCalls: 0, toolResults: 0, orphanResults: 0, turnsOpenAtEnd: 0, pendingAttemptsAtEnd: 0, extra: {},
  }
}

export abstract class LineDecoder<S extends BaseState> implements JournalDecoder<S> {
  protected s: S
  private buf: Buffer = Buffer.alloc(0)
  private out: JournalChange[] = []

  constructor(state: S) { this.s = structuredClone(state) }

  checkpoint(): S { return structuredClone(this.s) }
  stats(): S['stats'] { return this.s.stats }

  feed(bytes: Uint8Array): JournalChange[] {
    this.buf = this.buf.length > 0 ? Buffer.concat([this.buf, bytes]) : Buffer.from(bytes)
    let start = 0
    for (;;) {
      const nl = this.buf.indexOf(0x0a, start)
      if (nl < 0) break
      this.frame(this.buf.subarray(start, nl), true)
      start = nl + 1
    }
    this.buf = Buffer.from(this.buf.subarray(start))
    return this.drain()
  }

  finish(): JournalChange[] {
    if (this.buf.length > 0) { const rest = this.buf; this.buf = Buffer.alloc(0); this.frame(rest, false) }
    this.atEnd()
    return this.drain()
  }

  protected abstract record(r: Record<string, any>, src: SourcePos): void
  protected abstract atEnd(): void
  /** Timestamp of a record in Unix ms, or NaN. */
  protected abstract timeOf(r: Record<string, any>): number

  private frame(raw: Buffer, terminated: boolean): void {
    const src: SourcePos = { offset: this.s.consumedTo, length: raw.length, line: this.s.line }
    this.s.consumedTo += raw.length + (terminated ? 1 : 0)
    this.s.line += 1
    const st = this.s.stats
    st.bytes += raw.length + (terminated ? 1 : 0)
    if (raw.length === 0) return
    st.records += 1
    if (raw.length > st.maxRecordBytes) st.maxRecordBytes = raw.length
    let r: Record<string, any> | null
    try { r = asObj(JSON.parse(raw.toString('utf8'))) } catch { r = null }
    if (!r) { st.malformed += 1; return }
    const t = this.timeOf(r)
    if (Number.isFinite(t)) this.s.lastTime = t
    this.record(r, src)
  }

  protected kind(key: string, cls: 'mapped' | 'skipped' | 'unknown'): void {
    const k = (this.s.stats.byKind[key] ??= { seen: 0, mapped: 0, skipped: 0, unknown: 0 })
    k.seen += 1
    k[cls] += 1
  }
  protected extra(key: string, n = 1): void { this.s.stats.extra[key] = (this.s.stats.extra[key] ?? 0) + n }

  private make(d: Draft): JournalEvent {
    const event = { type: d.type, seq: this.s.seq, time: d.time, id: d.id, stream: this.s.stream, src: d.src, ...(d.ignorable ? { ignorable: true as const } : {}), data: d.data } as unknown as JournalEvent
    this.s.seq += 1
    this.s.stats.events[d.type] = (this.s.stats.events[d.type] ?? 0) + 1
    return event
  }

  /** Emit a durable event, or hold it while a Turn's origin is unresolved. `settle` makes it a settle-assistant entry. */
  protected emit<K extends JournalEventType>(type: K, data: JournalEventMap[K], id: string, src: SourcePos, opts: { ignorable?: boolean; time?: number; settle?: string } = {}): void {
    const d: Draft = { type, data, id, src, time: opts.time ?? this.s.lastTime, ...(opts.ignorable ? { ignorable: true as const } : {}), ...(opts.settle ? { settle: opts.settle } : {}) }
    if (this.s.held) { this.s.held.push(d); return }
    this.place(d)
  }

  private place(d: Draft): void {
    const event = this.make(d)
    if (d.settle !== undefined) {
      this.out.push({ kind: 'settle-assistant', attemptId: d.settle, entry: { type: 'event', event: event as JournalEvent<'assistant/message' | 'assistant/attempt'> } })
      this.s.stats.settles += 1
    } else {
      this.push({ type: 'event', event })
    }
  }

  /** Start holding drafts (a Turn opened whose origin comes later in the file). */
  protected hold(): void { if (!this.s.held) this.s.held = [] }
  /** Flush held drafts; `patch` may rewrite the first draft (the turn/start) once the origin is known. */
  protected release(patch?: (first: Draft) => void): void {
    const held = this.s.held
    if (!held) return
    this.s.held = null
    if (held.length > 0 && patch) patch(held[0] as Draft)
    for (const d of held) this.place(d)
  }

  protected transient(attemptId: string, turn: number, step: number, chunk: ContentBlock): void {
    const event: LiveChunkEvent = { type: 'assistant/live-chunk', seq: this.s.seq - 1, time: this.s.lastTime, data: { attemptId, turn, step, chunk } }
    this.push({ type: 'transient', event })
    this.s.stats.transientChunks += 1
  }

  /** Settle a live attempt whose rows must retire without a durable entry. */
  protected settleEmpty(attemptId: string): void { this.out.push({ kind: 'settle-assistant', attemptId }) }

  private push(entry: JournalEntry): void {
    const last = this.out[this.out.length - 1]
    if (last && last.kind === 'append') (last.entries as JournalEntry[]).push(entry)
    else this.out.push({ kind: 'append', entries: [entry] })
  }

  private drain(): JournalChange[] { const out = this.out; this.out = []; return out }
}
