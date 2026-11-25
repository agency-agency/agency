// Shared helpers for the reader specs: replay changes into the spike's JournalWindow, seeded splits, resume cuts.
import { JournalWindow } from '@factory-floor/chat-model/journal-contract'
import type { JournalChange, JournalDecoder, JournalEvent } from '@factory-floor/chat-model/journal-contract'

/** The durable events a consumer holds after applying `changes` in order (a `replace` clears what came before). */
export function replay(changes: readonly JournalChange[]): JournalEvent[] {
  const w = new JournalWindow()
  for (const c of changes) w.apply(c)
  return w.durable()
}

export function rng(seed: number): () => number {
  let x = seed >>> 0 || 1
  return () => { x ^= x << 13; x >>>= 0; x ^= x >>> 17; x ^= x << 5; x >>>= 0; return x / 4294967296 }
}

export function oneShot<S>(d: JournalDecoder<S>, bytes: Uint8Array): JournalChange[] {
  return [...d.feed(bytes), ...d.finish()]
}

export function chunked<S>(d: JournalDecoder<S>, bytes: Uint8Array, seed: number, max: number): JournalChange[] {
  const r = rng(seed)
  const out: JournalChange[] = []
  for (let i = 0; i < bytes.length;) { const n = 1 + Math.floor(r() * max); out.push(...d.feed(bytes.subarray(i, i + n))); i += n }
  out.push(...d.finish())
  return out
}

/** Byte offsets just after each newline: every line boundary of a JSONL file. */
export function lineCuts(bytes: Uint8Array): number[] {
  const out: number[] = []
  for (let i = 0; i < bytes.length; i++) if (bytes[i] === 0x0a && i + 1 < bytes.length) out.push(i + 1)
  return out
}

export function ofType<K extends JournalEvent['type']>(events: readonly JournalEvent[], type: K): Extract<JournalEvent, { type: K }>[] {
  return events.filter((e): e is Extract<JournalEvent, { type: K }> => e.type === type)
}
