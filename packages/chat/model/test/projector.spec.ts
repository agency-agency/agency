// The incremental Projector: its TurnChange verbs, its history ids, and the invariant that incremental equals batch
// (entriesToTurns over the window) over seeded random decoder-shaped streams, cut and batched at random.
import { describe, expect, it } from 'vitest'
import { JournalWindow, Projector, entriesToTurns, paginate } from '../src/index.ts'
import type { ConversationTurn, JournalChange, JournalEntry, TurnChange } from '../src/index.ts'
import { J, append, batches, randomStream, rechunk, reduce, rng, text } from './helpers/journal.ts'

/** Feeds changes in batches, checking both invariants after every batch; returns every TurnChange it saw. */
function drive(p: Projector, groups: readonly (readonly JournalChange[])[]): { client: ConversationTurn[]; changes: TurnChange[] } {
  let client: ConversationTurn[] = []
  const changes: TurnChange[] = []
  for (const group of groups) {
    const out = group.length === 1 ? p.apply(group[0] as JournalChange) : p.applyAll(group)
    for (const c of out) { client = reduce(client, c); changes.push(c) }
    expect(p.turns()).toEqual(entriesToTurns(p.window.entries))
    expect(client).toEqual(p.turns())
  }
  return { client, changes }
}

const verbs = (changes: TurnChange[]): string[] => changes.map(c => c.verb)

describe('Projector verbs', () => {
  it('appends new turns and patches the last one as a response grows', () => {
    const j = new J()
    const p = new Projector({ historyBase: 't' })
    expect(verbs(p.apply(append(j.start(1), j.user(1, 'q'))))).toEqual(['append'])
    expect(verbs(p.apply(append(j.say(1, [text('a')]))))).toEqual(['append'])
    expect(verbs(p.apply(append(j.say(1, [text('b')]))))).toEqual(['patch-last'])
    expect(verbs(p.apply(append(j.e('step/end', { turn: 1, step: 1 }))))).toEqual([])
    expect(verbs(p.apply(append(j.end(1), j.start(2), j.user(2, 'again'))))).toEqual(['patch-last', 'append'])
    expect(p.turns().map(t => t.role)).toEqual(['user', 'assistant', 'user'])
  })

  it('patches the last turn while live rows stream and when the response settles', () => {
    const j = new J()
    const p = new Projector({ historyBase: 't' })
    p.apply(append(j.start(1), j.user(1, 'q')))
    expect(verbs(p.apply(append(j.live('m1', text('par')))))).toEqual(['append'])
    expect(verbs(p.apply(append(j.live('m1', { kind: 'tool-use', callId: 'c1', name: 'Bash' }))))).toEqual(['patch-last'])
    const out = p.apply(j.settle('m1', { turn: 1, step: 1, messageId: 'm1', content: [text('par'), { kind: 'tool-use', callId: 'c1', name: 'Bash' }] }))
    expect(verbs(out)).toEqual(['patch-last'])
    expect(p.window.transientCount()).toBe(0)
    expect(verbs(p.apply(append(j.call(1, 'c1', 'Bash', { command: 'ls' }), j.result(1, 'c1', 'a b'))))).toEqual(['patch-last'])
    expect(p.turns()[1]?.parts[1]).toMatchObject({ kind: 'tool', summary: 'ls', output: 'a b', state: 'ok' })
  })

  it('replaces when a late result changes an older turn, keeping the history id', () => {
    const j = new J()
    const p = new Projector({ historyBase: 't' })
    p.apply(append(j.start(1), j.call(1, 'bg', 'Bash', { command: 'sleep 60' }), j.end(1), j.start(2), j.user(2, 'next')))
    const id = p.historyId()
    expect(verbs(p.apply(append(j.result(1, 'bg', 'woke up'))))).toEqual(['replace'])
    expect(p.historyId()).toBe(id)
  })

  it('starts a new history id on a journal replace and on a /clear', () => {
    const j = new J()
    const p = new Projector({ historyBase: 'f1' })
    p.apply(append(j.start(1), j.user(1, 'q')))
    expect(p.historyId()).toBe('f1.0')
    expect(verbs(p.apply({ kind: 'replace', entries: [j.user(1, 'other file')] }))).toEqual(['replace'])
    expect(p.historyId()).toBe('f1.1')
    const clear = j.e('command/run', { kind: 'slash', messageId: 'k', content: [text('<command-name>/clear</command-name>')] })
    expect(p.apply(append(clear))).toEqual([{ verb: 'replace', turns: [] }])
    expect(p.historyId()).toBe('f1.2')
  })

  it('emits prepend when older entries come in front of an unchanged window', () => {
    const j = new J()
    const all: JournalEntry[] = []
    for (let t = 1; t <= 4; t++) all.push(j.start(t), j.user(t, `q${t}`), j.say(t, [text(`a${t}`)]), j.end(t))
    const events = all.map(e => (e as Extract<JournalEntry, { type: 'event' }>).event)
    const cut = paginate(events, undefined, { maxMessages: 500, turnWindow: { minMessages: 3, minTurns: 1 } })
    const head = all.length - cut.events.length
    expect(head).toBeGreaterThan(0)
    const p = new Projector({ historyBase: 't' })
    const { changes } = drive(p, [[{ kind: 'replace', entries: all.slice(head) }], [{ kind: 'prepend', entries: all.slice(0, head) }]])
    expect(verbs(changes)).toEqual(['replace', 'prepend'])
    expect(p.historyId()).toBe('t.1')
    expect(p.turns()).toEqual(entriesToTurns(all))
  })

  it('replaces when a response retires with no message, dropping its live turn', () => {
    const j = new J()
    const p = new Projector({ historyBase: 't' })
    p.apply(append(j.start(1), j.user(1, 'q'), j.live('m1', text('typing'))))
    expect(p.turns()).toHaveLength(2)
    expect(verbs(p.apply(j.settle('m1')))).toEqual(['replace'])
    expect(p.turns()).toHaveLength(1)
  })

  it('answers a ConversationResponse page with metadata, history id and cursor', () => {
    const j = new J()
    const p = new Projector({ historyBase: 'r' })
    p.apply(append(j.start(1), j.user(1, 'q'), j.say(1, [text('a')], { model: 'm-1' }), j.end(1)))
    const c = p.conversation('claude-jsonl')
    expect(c).toEqual({ source: 'claude-jsonl', turns: p.turns(), metadata: { model: 'm-1', reasoning_effort: null }, history_id: 'r.0', cursor: null })
  })
})

describe('incremental equals batch', () => {
  const seeds = [1, 2, 3, 5, 8, 13, 21, 34, 55, 89, 144, 233]

  it('holds for one change at a time over twelve seeded streams', () => {
    for (const seed of seeds) {
      const stream = randomStream(seed, 8)
      const p = new Projector({ historyBase: `s${seed}` })
      drive(p, stream.map(c => [c]))
    }
  })

  it('holds for the same streams cut at random entry boundaries and applied in random batches', () => {
    for (const seed of seeds) {
      const r = rng(seed * 7919)
      const stream = rechunk(randomStream(seed, 8), r)
      const p = new Projector({ historyBase: `s${seed}` })
      const { client } = drive(p, batches(stream, r))
      // the same final cards as one projector given the stream unchunked, all at once
      const whole = new Projector({ historyBase: `s${seed}` })
      whole.applyAll(randomStream(seed, 8))
      expect(client).toEqual(whole.turns())
    }
  })

  it('holds when a page of the newest turns is loaded first and the older entries are prepended after', () => {
    for (const seed of seeds) {
      const w = new JournalWindow()
      for (const c of randomStream(seed, 10)) w.apply(c)
      const all = w.entries.filter(e => e.type === 'event')
      const cut = paginate(w.durable(), undefined, { maxMessages: 500, turnWindow: { minMessages: 6, minTurns: 2 } })
      const head = all.length - cut.events.length
      const p = new Projector({ historyBase: `s${seed}` })
      drive(p, [[{ kind: 'replace', entries: all.slice(head) }], [{ kind: 'prepend', entries: all.slice(0, head) }]])
      expect(p.turns()).toEqual(entriesToTurns(all))
    }
  })

  it('gives byte-identical JSON on two runs of one stream', () => {
    const run = (): string => { const p = new Projector({ historyBase: 'x' }); p.applyAll(randomStream(42, 10)); return JSON.stringify([p.turns(), p.metadata(), p.anchors()]) }
    expect(run()).toBe(run())
  })
})
