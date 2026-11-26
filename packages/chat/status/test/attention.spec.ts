// Derived from devswha/ovis@741a7f1d (MIT), shared/attention.test.ts
// Port (C4): bun:test to vitest; the shown-state table and roll-up cases over chat's words (no `waiting`); the sidebar
// grouping and fixture cases are not ported (that UI is not taken). X1: the rules are hc-client's; these cases check
// chat's word set over them (src/words.ts).
import { describe, expect, it } from 'vitest'
import { agentGroup, knownStatus, rollupStatus, SEEN_LABEL, seenTurnOf, shownStatusOfWord } from '../src/words.ts'

describe('attention rules', () => {
  it('shown state table', () => {
    const seen = (turn: string) => ({ 'herdr.seen': turn })
    const cases: [word: string, turn: number | undefined, labels: Record<string, string> | undefined, firstTurn: number | undefined, shown: string][] = [
      ['working', 9, seen('1'), 1, 'working'],
      ['blocked', 9, seen('1'), undefined, 'blocked'],
      ['unknown', 9, seen('1'), undefined, 'unknown'],
      ['idle', 5, seen('4'), undefined, 'done'],
      ['idle', 4, seen('4'), undefined, 'idle'],
      ['done', 3, seen('3'), 0, 'idle'],
      ['done', undefined, seen('0'), undefined, 'idle'],
      ['done', 7, seen('not a turn'), undefined, 'done'],
      ['idle', 3, undefined, 2, 'done'],
      ['idle', 3, undefined, 3, 'idle'],
      ['done', 3, {}, undefined, 'done'],
    ]
    expect(cases.map(([word, turn, labels, firstTurn]) => shownStatusOfWord(word, turn, labels, firstTurn))).toEqual(cases.map((entry) => entry[4]))
    expect([seenTurnOf({ 'herdr.seen': '12' }), seenTurnOf({ 'herdr.seen': '1e3' }), seenTurnOf({ 'herdr.seen': '1234567890123456' }), seenTurnOf(undefined)]).toEqual([12, null, null, null])
    expect(['idle', 'working', 'blocked', 'done', 'waiting', 'paused', undefined].map((status) => knownStatus(status))).toEqual(['idle', 'working', 'blocked', 'done', 'unknown', 'unknown', 'unknown'])
  })

  it('error is shown as unknown, never done, whatever the turn and the label say', () => {
    expect(shownStatusOfWord('error', 9, { 'herdr.seen': '1' }, 0)).toBe('unknown')
    expect(shownStatusOfWord('error', 9, undefined, 0)).toBe('unknown')
    expect(knownStatus('constructor')).toBe('unknown')
  })

  it('roll-up', () => {
    const rolled: [ReadonlyArray<string | undefined>, string][] = [
      [['working', 'done'], 'done'],
      [['blocked', 'done'], 'blocked'],
      [['idle', 'working'], 'working'],
      [['idle', undefined], 'idle'],
      [['paused', undefined], 'unknown'],
      [[], 'unknown'],
    ]
    expect(rolled.map(([statuses]) => rollupStatus(statuses))).toEqual(rolled.map(([, state]) => state))
  })

  it('groups', () => {
    expect((['blocked', 'done', 'working', 'idle', 'unknown', undefined] as const).map(agentGroup)).toEqual(['blocked', 'done', 'working', 'idle', 'idle', 'idle'])
    expect(SEEN_LABEL).toBe('herdr.seen')
  })
})
