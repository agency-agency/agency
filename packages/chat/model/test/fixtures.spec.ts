// The hand-written fixtures in fixtures/projection/*.json: each holds the journal changes a decoder would emit for a
// short session and the cards, metadata and title the projection must give. Synthetic text only.
import { readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { Projector, entriesToTurns, projectEntries } from '../src/index.ts'
import type { ConversationMetadata, ConversationTurn, JournalChange } from '../src/index.ts'
import { reduce } from './helpers/journal.ts'

interface Fixture { note: string; changes: JournalChange[]; turns: ConversationTurn[]; metadata: ConversationMetadata; title: string | null }

const dir = join(import.meta.dirname, '..', 'fixtures', 'projection')
const fixtures = readdirSync(dir).filter(f => f.endsWith('.json')).sort()
const load = (f: string): Fixture => JSON.parse(readFileSync(join(dir, f), 'utf8')) as Fixture

describe('projection fixtures', () => {
  it('finds the fixtures', () => {
    expect(fixtures).toEqual(['claude-shaped.json', 'dsh-shaped.json'])
  })

  it('gives each fixture its expected cards, metadata and title, one change at a time and all at once', () => {
    for (const f of fixtures) {
      const fx = load(f)
      const p = new Projector({ historyBase: f })
      let client: ConversationTurn[] = []
      for (const c of fx.changes) for (const ch of p.apply(c)) client = reduce(client, ch)
      expect(p.turns(), f).toEqual(fx.turns)
      expect(client, f).toEqual(fx.turns)
      expect(p.metadata(), f).toEqual(fx.metadata)
      expect(p.title(), f).toBe(fx.title)
      const batch = projectEntries(p.window.entries)
      expect(batch.turns, f).toEqual(fx.turns)
      const once = new Projector({ historyBase: f })
      once.applyAll(fx.changes)
      expect(once.turns(), f).toEqual(fx.turns)
    }
  })

  it('draws the live rows of the claude-shaped fixture before its first response settles', () => {
    const fx = load('claude-shaped.json')
    const p = new Projector({ historyBase: 'live' })
    p.applyAll(fx.changes.slice(0, 4))
    expect(p.window.transientCount()).toBe(4)
    expect(p.turns()[1]).toEqual({
      role: 'assistant', ts: '2026-11-26T01:00:02.000Z', end_ts: '2026-11-26T01:00:03.000Z',
      parts: [
        { kind: 'thinking', text: 'The error says a type is missing.' },
        { kind: 'text', text: 'Let me check the compiler output.', phase: 'commentary' },
        { kind: 'tool', name: 'Bash', summary: 'Bash', input: '', output: '', call_id: 'toolu_1', state: 'pending' },
      ],
    })
    expect(p.anchors()).toEqual(['u1', 'live:msg_a'])
    expect(entriesToTurns(p.window.entries)).toEqual(p.turns())
  })
})
