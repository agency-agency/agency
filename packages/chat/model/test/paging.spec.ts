// Paging: PAGE_PROMPTS prompts a page, the MAX_TURNS cap, opaque cursors bound to the history id and a turn anchor,
// and HistoryChangedError (HTTP 409) for a cursor the history no longer knows.
import { describe, expect, it } from 'vitest'
import {
  HistoryChangedError, MAX_TURNS, PAGE_PROMPTS, Projector, clampPrompts, decodeCursor, encodeCursor, isHistoryChanged,
  pageTurns,
} from '../src/index.ts'
import type { ConversationTurn, JournalEntry } from '../src/index.ts'
import { J, append, text } from './helpers/journal.ts'

/** `n` prompts, each answered by one assistant turn. */
function conversation(n: number): { j: J; entries: JournalEntry[] } {
  const j = new J()
  const entries: JournalEntry[] = []
  for (let t = 1; t <= n; t++) entries.push(j.start(t), j.user(t, `q${t}`, {}, `u${t}`), j.say(t, [text(`a${t}`)]), j.end(t))
  return { j, entries }
}

const texts = (turns: ConversationTurn[]): string[] => turns.map(t => (t.parts[0] as { text: string }).text)

describe('pageTurns', () => {
  it('serves the newest PAGE_PROMPTS prompts, then walks back with the cursor to a null one at the start', () => {
    const p = new Projector({ historyBase: 'h' })
    p.apply(append(...conversation(PAGE_PROMPTS + 10).entries))
    const newest = p.page()
    expect(newest.turns).toHaveLength(2 * PAGE_PROMPTS)
    expect(texts(newest.turns).slice(0, 2)).toEqual(['q11', 'a11'])
    expect(newest.cursor).not.toBeNull()
    const older = p.page({ before: newest.cursor })
    expect(texts(older.turns)).toEqual(Array.from({ length: 10 }, (_, i) => [`q${i + 1}`, `a${i + 1}`]).flat())
    expect(older.cursor).toBeNull()
    expect(older.needsOlder).toBe(false)
  })

  it('has a null cursor when the whole history fits one page, and honours a smaller limit', () => {
    const p = new Projector({ historyBase: 'h' })
    p.apply(append(...conversation(3).entries))
    expect(p.page().cursor).toBeNull()
    const two = p.page({ limit: 2 })
    expect(texts(two.turns)).toEqual(['q2', 'a2', 'q3', 'a3'])
    expect(decodeCursor(two.cursor as string)).toEqual({ historyId: 'h.0', anchor: 'u2' })
  })

  it('clamps the page size to 1..PAGE_PROMPTS', () => {
    expect([clampPrompts(), clampPrompts(0), clampPrompts(-3), clampPrompts(7.9), clampPrompts(10_000), clampPrompts(Number.NaN)])
      .toEqual([PAGE_PROMPTS, 1, 1, 7, PAGE_PROMPTS, PAGE_PROMPTS])
  })

  it('caps a page at MAX_TURNS turns when prompts are far apart', () => {
    const j = new J()
    // one prompt, then journal turns nobody prompted (scheduled wake-ups): an assistant turn each
    const entries: JournalEntry[] = [j.start(1), j.user(1, 'one prompt')]
    for (let i = 0; i < MAX_TURNS + 20; i++) entries.push(j.start(i + 2, 'unknown'), j.say(i + 2, [text(`work ${i}`)]), j.end(i + 2))
    const p = new Projector({ historyBase: 'h' })
    p.apply(append(...entries))
    const page = p.page({ limit: 1 })
    expect(page.turns).toHaveLength(MAX_TURNS)
    expect(page.end - page.start).toBe(MAX_TURNS)
    expect(page.cursor).not.toBeNull()
  })

  it('rejects a cursor after the history changed with HistoryChangedError (status 409)', () => {
    const { j, entries } = conversation(5)
    const p = new Projector({ historyBase: 'h' })
    p.apply(append(...entries))
    const cursor = p.page({ limit: 2 }).cursor as string
    p.apply({ kind: 'replace', entries: [j.user(1, 'a different file')] })
    let caught: unknown
    try { p.page({ before: cursor }) } catch (e) { caught = e }
    expect(caught).toBeInstanceOf(HistoryChangedError)
    expect(caught).toMatchObject({ name: 'HistoryChangedError', code: 'history_changed', status: 409 })
    expect(isHistoryChanged(caught)).toBe(true)
  })

  it('rejects malformed cursors and cursors naming a turn this history does not hold', () => {
    const history = { id: 'h.0', turns: [{ role: 'user' as const, ts: null, parts: [] }], anchors: ['u1'] }
    for (const bad of ['', 'garbage', 'h1.', 'h1.!!', `h1.${btoa('[1,2]')}`, encodeCursor('h.9', 'u1'), encodeCursor('h.0', 'nope')]) {
      expect(() => pageTurns(history, { before: bad }), bad).toThrow(HistoryChangedError)
    }
    expect(pageTurns(history, { before: encodeCursor('h.0', 'u1') }).turns).toEqual([])
  })

  it('keeps a cursor at the first held turn while older entries exist, and asks for them', () => {
    const { entries } = conversation(2)
    const p = new Projector({ historyBase: 'h' })
    p.apply({ kind: 'replace', entries }, true)
    const page = p.page()
    expect(page.start).toBe(0)
    expect(page.needsOlder).toBe(true)
    expect(decodeCursor(page.cursor as string).anchor).toBe('u1')
    const before = p.page({ before: page.cursor })
    expect(before).toMatchObject({ turns: [], start: 0, end: 0, needsOlder: true })
  })

  it('resolves a cursor issued before older entries were prepended', () => {
    const { entries } = conversation(6)
    const p = new Projector({ historyBase: 'h' })
    p.apply({ kind: 'replace', entries: entries.slice(8) }, true)
    const cursor = p.page({ limit: 2 }).cursor as string
    p.apply({ kind: 'prepend', entries: entries.slice(0, 8) }, false)
    expect(texts(p.page({ before: cursor }).turns)).toEqual(['q1', 'a1', 'q2', 'a2', 'q3', 'a3', 'q4', 'a4'])
  })

  it('cuts a cursor that survives JSON and URL encoding unchanged', () => {
    const cursor = encodeCursor('h.0', 'msg_01:assistant/message ünïcode')
    expect(cursor).toMatch(/^h1\.[A-Za-z0-9_-]+$/)
    expect(encodeURIComponent(cursor)).toBe(cursor)
    expect(decodeCursor(JSON.parse(JSON.stringify(cursor)))).toEqual({ historyId: 'h.0', anchor: 'msg_01:assistant/message ünïcode' })
  })
})
