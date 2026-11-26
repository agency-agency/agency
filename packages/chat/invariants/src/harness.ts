// The reader invariants (plan P3 Z17): whatever way a transcript's bytes arrive, a reader's decoder gives one journal.
// Each check takes any HarnessReader (or anything with createDecoder) and the bytes of one transcript, and returns the
// violations it found, each with enough detail to find the first differing event.
import { JournalWindow } from '@factory-floor/chat-model/journal-contract'
import type { DecoderStats, JournalChange, JournalDecoder, JournalEvent } from '@factory-floor/chat-model/journal-contract'
import { projectEntries } from '@factory-floor/chat-model/project'

/** What the checks need of a reader: `HarnessReader.createDecoder`, resumable from a checkpoint. */
export interface DecoderSource<S> {
  createDecoder(checkpoint?: S): JournalDecoder<S>
}

export type Property = 'chunking' | 'resume' | 'determinism' | 'unknown'
export interface Violation { property: Property; case: string; detail: string }

export const CHUNK_SIZES: readonly number[] = [1, 7, 64, 4096]
export const RANDOM_CHUNKINGS = 20

/** The window a consumer holds after applying `changes` in order. */
export function windowOf(changes: readonly JournalChange[]): JournalWindow {
  const w = new JournalWindow()
  for (const c of changes) w.apply(c)
  return w
}

/** xorshift32, so a seed names the same chunking on every run. */
export function rng(seed: number): () => number {
  let x = seed >>> 0 || 1
  return () => { x ^= x << 13; x >>>= 0; x ^= x >>> 17; x ^= x << 5; x >>>= 0; return x / 4294967296 }
}

/** Every `size` bytes. */
export function fixedCuts(length: number, size: number): number[] {
  const out: number[] = []
  for (let at = size; at < length; at += size) out.push(at)
  return out
}

/** Pieces of 1..max bytes, drawn from `seed`. */
export function seededCuts(length: number, seed: number, max: number): number[] {
  const r = rng(seed)
  const out: number[] = []
  for (let at = 1 + Math.floor(r() * max); at < length; at += 1 + Math.floor(r() * max)) out.push(at)
  return out
}

/** Byte offsets just after each newline that has more bytes after it: every line boundary of a JSONL file. */
export function lineCuts(bytes: Uint8Array): number[] {
  const out: number[] = []
  for (let i = 0; i < bytes.length; i++) if (bytes[i] === 0x0a && i + 1 < bytes.length) out.push(i + 1)
  return out
}

/** Feed `bytes` split at `cuts` (ascending), then finish. */
export function feedAt<S>(source: DecoderSource<S>, bytes: Uint8Array, cuts: readonly number[]): { changes: JournalChange[]; decoder: JournalDecoder<S> } {
  const decoder = source.createDecoder()
  const changes: JournalChange[] = []
  let from = 0
  for (const cut of [...cuts, bytes.length]) {
    if (cut > from) changes.push(...decoder.feed(bytes.subarray(from, cut)))
    from = Math.max(from, cut)
  }
  changes.push(...decoder.finish())
  return { changes, decoder }
}

/** Feed up to `cut`, take a checkpoint through JSON, resume a new decoder from it, feed the rest, finish. */
export function resumedAt<S>(source: DecoderSource<S>, bytes: Uint8Array, cut: number): JournalChange[] {
  const first = source.createDecoder()
  const before = first.feed(bytes.subarray(0, cut))
  const state = JSON.parse(JSON.stringify(first.checkpoint())) as S
  const second = source.createDecoder(state)
  return [...before, ...second.feed(bytes.subarray(cut)), ...second.finish()]
}

/** The record kinds the decoder did not know, with their counts. */
export function unknownKinds(stats: DecoderStats): Record<string, number> {
  const out: Record<string, number> = {}
  for (const [kind, k] of Object.entries(stats.byKind)) if (k.unknown > 0) out[kind] = k.unknown
  return out
}
export function unknownCount(stats: DecoderStats): number {
  return Object.values(stats.byKind).reduce((n, k) => n + k.unknown, 0)
}

const json = (events: readonly JournalEvent[]) => JSON.stringify(events)

/** Where two event lists first differ, for a violation's detail. */
function firstDifference(want: readonly JournalEvent[], got: readonly JournalEvent[]): string {
  const n = Math.max(want.length, got.length)
  for (let i = 0; i < n; i++) {
    const a = JSON.stringify(want[i]), b = JSON.stringify(got[i])
    if (a !== b) return `event ${i} of ${want.length}/${got.length}: want ${a?.slice(0, 160)} got ${b?.slice(0, 160)}`
  }
  return 'same events, different order of keys'
}

export interface CheckOptions {
  chunkSizes?: readonly number[]
  randomChunkings?: number
  /** The largest random piece; the default is a quarter of the input, at least 2. */
  randomMax?: number
  /** Skip the `stats().unknown === 0` check (fixtures named `*unknown*`). */
  allowUnknown?: boolean
}

/** All four invariants for one transcript. An empty list means it holds them all. */
export function checkInvariants<S>(source: DecoderSource<S>, bytes: Uint8Array, opts: CheckOptions = {}): Violation[] {
  const out: Violation[] = []
  const one = feedAt(source, bytes, [])
  const whole = one.changes.length > 0 ? windowOf(one.changes).durable() : []
  const wholeJson = json(whole)

  const chunkings: [string, number[]][] = [
    ...(opts.chunkSizes ?? CHUNK_SIZES).map((size): [string, number[]] => [`every ${size} bytes`, fixedCuts(bytes.length, size)]),
    ...Array.from({ length: opts.randomChunkings ?? RANDOM_CHUNKINGS }, (_, i): [string, number[]] =>
      [`seed ${i + 1}`, seededCuts(bytes.length, i + 1, opts.randomMax ?? Math.max(2, Math.floor(bytes.length / 4)))]),
  ]
  for (const [name, cuts] of chunkings) {
    const got = windowOf(feedAt(source, bytes, cuts).changes).durable()
    if (json(got) !== wholeJson) out.push({ property: 'chunking', case: name, detail: firstDifference(whole, got) })
  }

  for (const cut of lineCuts(bytes)) {
    const got = windowOf(resumedAt(source, bytes, cut)).durable()
    if (json(got) !== wholeJson) out.push({ property: 'resume', case: `line boundary at byte ${cut}`, detail: firstDifference(whole, got) })
  }

  const again = feedAt(source, bytes, [])
  const againWindow = windowOf(again.changes)
  if (json(againWindow.durable()) !== wholeJson) out.push({ property: 'determinism', case: 'events', detail: firstDifference(whole, againWindow.durable()) })
  const turns = (w: JournalWindow) => JSON.stringify(projectEntries(w.entries))
  if (turns(windowOf(one.changes)) !== turns(againWindow)) out.push({ property: 'determinism', case: 'projection', detail: 'the projected page differs between two runs' })

  if (!opts.allowUnknown) {
    const unknown = unknownKinds(one.decoder.stats())
    if (Object.keys(unknown).length > 0) out.push({ property: 'unknown', case: 'stats', detail: JSON.stringify(unknown) })
  }
  return out
}
