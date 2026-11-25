// Test helpers for the projection specs: a journal builder that numbers events the way a decoder does, a client-side
// reducer of TurnChanges, a seeded PRNG, a decoder-shaped random change stream and a random re-chunker. Synthetic text.
import type {
  ContentBlock, JournalChange, JournalEntry, JournalEvent, JournalEventMap, JournalEventType, LiveChunkEvent,
} from '../../src/journal-contract.ts'
import type { TurnChange } from '../../src/api.ts'
import type { ConversationTurn } from '../../src/protocol.ts'

export const T0 = Date.UTC(2026, 10, 26, 1, 0, 0)
export const iso = (ms: number): string => new Date(ms).toISOString()

/** Numbers events like a decoder: contiguous seq, a clock that moves one second per event. */
export class J {
  seq = 0
  time = T0
  constructor(readonly stream = 'test:s1') {}

  ev<K extends JournalEventType>(type: K, data: JournalEventMap[K], id?: string): JournalEvent<K> {
    this.time += 1000
    const event = { type, seq: this.seq, time: this.time, id: id ?? `e${this.seq}`, stream: this.stream, data } as unknown as JournalEvent<K>
    this.seq += 1
    return event
  }

  e<K extends JournalEventType>(type: K, data: JournalEventMap[K], id?: string): JournalEntry {
    return { type: 'event', event: this.ev(type, data, id) as JournalEvent }
  }

  /** A live chunk row, ordered after the newest durable seq (as LineDecoder.transient numbers it). */
  live(attemptId: string, chunk: ContentBlock, turn = 1, step = 1): JournalEntry {
    this.time += 1000
    const event: LiveChunkEvent = { type: 'assistant/live-chunk', seq: this.seq - 1, time: this.time, data: { attemptId, turn, step, chunk } }
    return { type: 'transient', event }
  }

  settle(attemptId: string, data?: JournalEventMap['assistant/message'], id?: string): JournalChange {
    if (data === undefined) return { kind: 'settle-assistant', attemptId }
    return { kind: 'settle-assistant', attemptId, entry: { type: 'event', event: this.ev('assistant/message', data, id) } }
  }

  // shorthands for the common events
  start(turn: number, origin: JournalEventMap['turn/start']['origin'] = 'human'): JournalEntry { return this.e('turn/start', { turn, origin }) }
  user(turn: number, text: string, more: Partial<JournalEventMap['user/message']> = {}, id?: string): JournalEntry {
    return this.e('user/message', { turn, messageId: `u${this.seq}`, placement: 'transcript', origin: 'human', correlation: {}, content: [{ kind: 'text', text }], ...more }, id)
  }
  say(turn: number, content: ContentBlock[], more: Partial<JournalEventMap['assistant/message']> = {}): JournalEntry {
    return this.e('assistant/message', { turn, step: 1, messageId: `m${this.seq}`, content, ...more })
  }
  call(turn: number, callId: string, name: string, input: JournalEventMap['tool/call']['input']): JournalEntry {
    return this.e('tool/call', { turn, step: 1, callId, name, input })
  }
  result(turn: number, callId: string, text: string, isError = false): JournalEntry {
    return this.e('tool/result', { turn, step: 1, callId, isError, content: [{ kind: 'text', text }] })
  }
  end(turn: number, reason: JournalEventMap['turn/end']['reason'] = 'completed', detail?: string): JournalEntry {
    return this.e('turn/end', { turn, reason, ...(detail !== undefined ? { detail } : {}) })
  }
}

export const text = (t: string): ContentBlock => ({ kind: 'text', text: t })
export const append = (...entries: JournalEntry[]): JournalChange => ({ kind: 'append', entries })

/** What a client does with the TurnChanges it is sent. */
export function reduce(turns: ConversationTurn[], change: TurnChange): ConversationTurn[] {
  switch (change.verb) {
    case 'replace': return change.turns
    case 'append': return [...turns, ...change.turns]
    case 'prepend': return [...change.turns, ...turns]
    case 'patch-last':
      if (turns.length === 0) throw new Error('patch-last on an empty list')
      return [...turns.slice(0, -1), change.turn]
  }
}

/** mulberry32: a small seeded PRNG, so a failing seed can be replayed. */
export function rng(seed: number): () => number {
  let a = seed >>> 0
  return () => {
    a = (a + 0x6d2b79f5) >>> 0
    let t = a
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

/**
 * A change stream shaped like a decoder's output: turns of a prompt, responses streamed as live rows and then
 * settled, tool calls and results (some failing, some long, some late), notices, compactions, bash commands, an
 * occasional /clear, and turn ends of every kind.
 */
export function randomStream(seed: number, turns = 6): JournalChange[] {
  const r = rng(seed)
  const pick = <T>(xs: readonly T[]): T => xs[Math.floor(r() * xs.length)] as T
  const j = new J(`gen:${seed}`)
  const out: JournalChange[] = []
  const lateResults: { callId: string; turn: number }[] = []
  let n = 0
  for (let turn = 1; turn <= turns; turn++) {
    out.push(append(j.start(turn)))
    const prompt = r() < 0.15 ? `<hc from="t${turn} child">report ${turn}</hc>` : `prompt ${turn} ${'x'.repeat(Math.floor(r() * 20))}`
    out.push(append(j.user(turn, prompt, r() < 0.15 ? { placement: 'queued', origin: 'queued' } : {})))
    if (r() < 0.1) {
      out.push(append(j.e('command/run', { kind: 'bash', messageId: `b${n}`, content: [text(`<bash-input>ls ${n}</bash-input>`)] })))
      out.push(append(j.e('command/done', { kind: 'bash', messageId: `b${n}d`, content: [text(`<bash-stdout>file${n}</bash-stdout><bash-stderr></bash-stderr>`)] })))
    }
    const steps = 1 + Math.floor(r() * 3)
    for (let step = 1; step <= steps; step++) {
      const attempt = `a${seed}.${turn}.${step}`
      const content: ContentBlock[] = []
      if (r() < 0.4) content.push({ kind: 'reasoning', text: `thinking ${turn}.${step}` })
      if (r() < 0.8) content.push(text(`answer ${turn}.${step}`))
      const calls: string[] = []
      const last = step === steps
      if (!last || r() < 0.2) {
        const k = 1 + Math.floor(r() * 2)
        for (let i = 0; i < k; i++) {
          const callId = `c${seed}.${n++}`
          calls.push(callId)
          content.push({ kind: 'tool-use', callId, name: pick(['Bash', 'Read', 'Edit', 'Write']) })
        }
      }
      for (const block of content) out.push(append(j.live(attempt, block, turn, step)))
      if (r() < 0.2) out.push(append(j.e('session/title', { title: `title ${turn}.${step}` })))
      if (calls.length > 0) {
        for (const callId of calls) out.push(append(j.live(attempt, { kind: 'tool-result', callId }, turn, step)))
      }
      if (r() < 0.05) { out.push(j.settle(attempt)); continue } // a response retired with no message
      out.push(j.settle(attempt, { turn, step, messageId: attempt, model: 'model-x', content, ...(calls.length === 0 && r() < 0.5 ? { stopReason: 'end_turn' } : {}), usage: { input_tokens: 10 * turn, cache_read_input_tokens: step } }))
      const callEntries: JournalEntry[] = []
      for (const callId of calls) {
        const name = content.find((b): b is Extract<ContentBlock, { kind: 'tool-use' }> => b.kind === 'tool-use' && b.callId === callId)?.name ?? 'Bash'
        callEntries.push(j.call(turn, callId, name, name === 'Edit' ? { file_path: `/f${n}`, old_string: 'a', new_string: 'b' } : name === 'Write' ? { file_path: `/w${n}`, content: 'new' } : { command: `cmd ${n}`, description: `run ${n}` }))
      }
      if (callEntries.length > 0) out.push(append(...callEntries))
      for (const callId of calls) {
        if (r() < 0.1) { lateResults.push({ callId, turn }); continue }
        out.push(append(j.result(turn, callId, r() < 0.1 ? 'y'.repeat(5000) : `out ${callId}`, r() < 0.15)))
      }
      if (r() < 0.1) out.push(append(j.e('approval/asked', { turn, approvalId: `p${n}`, toolName: 'Bash' })))
      if (r() < 0.1) out.push(append(j.e('notice', { kind: 'llm/retry', level: 'warning' })))
    }
    if (r() < 0.1) {
      out.push(append(j.e('compaction/end', { preTokens: 1000 * turn, postTokens: 100 })))
      out.push(append(j.e('compaction/summary', { turn, messageId: `s${turn}`, content: [text(`summary ${turn}`)] })))
    }
    const late = lateResults.shift()
    if (late && r() < 0.7) out.push(append(j.result(late.turn, late.callId, `late ${late.callId}`)))
    out.push(append(j.end(turn, pick(['completed', 'completed', 'completed', 'interrupted', 'error', 'unterminated', 'aborted'] as const))))
    if (r() < 0.05) out.push(append(j.e('command/run', { kind: 'slash', messageId: `clear${turn}`, content: [text('<command-name>/clear</command-name>\n<command-message>clear</command-message>\n<command-args></command-args>')] })))
  }
  return out
}

/** The same stream with every append cut at random entry boundaries and neighbouring appends merged at random. */
export function rechunk(changes: readonly JournalChange[], r: () => number): JournalChange[] {
  const out: JournalChange[] = []
  for (const c of changes) {
    if (c.kind !== 'append') { out.push(c); continue }
    let rest = [...c.entries]
    while (rest.length > 0) {
      const k = 1 + Math.floor(r() * rest.length)
      const piece = rest.slice(0, k)
      rest = rest.slice(k)
      const prev = out[out.length - 1]
      if (prev && prev.kind === 'append' && r() < 0.5) out[out.length - 1] = { kind: 'append', entries: [...prev.entries, ...piece] }
      else out.push({ kind: 'append', entries: piece })
    }
  }
  return out
}

/** Random batches of consecutive changes, for applyAll. */
export function batches<T>(xs: readonly T[], r: () => number): T[][] {
  const out: T[][] = []
  let i = 0
  while (i < xs.length) {
    const k = 1 + Math.floor(r() * 6)
    out.push(xs.slice(i, i + k))
    i += k
  }
  return out
}
