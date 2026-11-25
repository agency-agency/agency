// Shared test helpers: decode bytes through a JournalWindow, chunked and resumed feeds, fixture loading.
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { JournalWindow, type JournalChange, type JournalEvent, type JournalEventMap, type JournalEventType } from '@factory-floor/chat-model/journal-contract'
import { ClaudeJsonlDecoder, type ClaudeDecoderState } from '../src/decoder.ts'

export const STREAM = 'claude:11111111-2222-4333-8444-555555555555'
export const FIXTURES = join(import.meta.dirname, '..', 'fixtures')

export function fixture(name: string): Buffer {
  return readFileSync(join(FIXTURES, name))
}

export function jsonl(...rows: unknown[]): Buffer {
  return Buffer.from(rows.map(r => `${JSON.stringify(r)}\n`).join(''))
}

export interface Decoded { window: JournalWindow; changes: JournalChange[]; decoder: ClaudeJsonlDecoder; events: JournalEvent[] }

export function decode(bytes: Uint8Array, stream = STREAM): Decoded {
  const decoder = new ClaudeJsonlDecoder(stream)
  const changes = [...decoder.feed(bytes), ...decoder.finish()]
  const window = new JournalWindow()
  for (const c of changes) window.apply(c)
  return { window, changes, decoder, events: window.durable() }
}

export function rng(seed: number): () => number {
  let x = seed >>> 0 || 1
  return () => { x ^= x << 13; x >>>= 0; x ^= x >>> 17; x ^= x << 5; x >>>= 0; return x / 4294967296 }
}

/** Feed in random pieces of 1..max bytes; returns the window's durable events and how many transient rows remain. */
export function chunked(bytes: Uint8Array, seed: number, max: number, stream = STREAM): { events: JournalEvent[]; transient: number } {
  const d = new ClaudeJsonlDecoder(stream)
  const w = new JournalWindow()
  const r = rng(seed)
  for (let i = 0; i < bytes.length;) {
    const n = 1 + Math.floor(r() * max)
    for (const c of d.feed(bytes.subarray(i, i + n))) w.apply(c)
    i += n
  }
  for (const c of d.finish()) w.apply(c)
  return { events: w.durable(), transient: w.transientCount() }
}

/** Feed up to `cut`, checkpoint through JSON, resume a new decoder from `consumedTo`, and finish. */
export function resumed(bytes: Uint8Array, cut: number, stream = STREAM): { events: JournalEvent[]; transient: number; state: ClaudeDecoderState } {
  const a = new ClaudeJsonlDecoder(stream)
  const w = new JournalWindow()
  for (const c of a.feed(bytes.subarray(0, cut))) w.apply(c)
  const state = JSON.parse(JSON.stringify(a.checkpoint())) as ClaudeDecoderState
  const b = ClaudeJsonlDecoder.resume(state)
  for (const c of [...b.feed(bytes.subarray(state.consumedTo)), ...b.finish()]) w.apply(c)
  return { events: w.durable(), transient: w.transientCount(), state }
}

/** Byte offsets just after each newline (every line boundary). */
export function lineCuts(bytes: Uint8Array): number[] {
  const out: number[] = []
  for (let i = 0; i < bytes.length; i++) if (bytes[i] === 0x0a && i + 1 < bytes.length) out.push(i + 1)
  return out
}

export function ofType<K extends JournalEventType>(events: readonly JournalEvent[], type: K): JournalEventMap[K][] {
  return events.filter(e => e.type === type).map(e => e.data as JournalEventMap[K])
}

export function types(events: readonly JournalEvent[]): string[] {
  return events.map(e => e.type)
}

/** The journal without positions, for comparing runs that cut the bytes differently. */
export function canonical(events: readonly JournalEvent[]): string {
  return JSON.stringify(events)
}
