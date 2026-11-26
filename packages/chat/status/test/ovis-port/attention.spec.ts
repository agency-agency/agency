// Derived from devswha/ovis@741a7f1d (MIT), shared/attention.test.ts
// Ported to chat-status's attention rules. hc never reports Herdr v1's `waiting`, so chat-status reads it as unknown:
// the rows with `waiting` carry the factory-floor answer and say so. The sidebar sorting and roster helpers were not
// ported (NOT-PORTED.md).
import { describe, expect, it } from 'vitest'
import { AGENT_GROUPS, agentGroup, knownStatus, rollupStatus, seenTurnOf, shownStatusOfWord, type KnownStatus } from '../../src/index.ts'

describe('attention rules', () => {
  it('shown state table', () => {
    const seen = (turn: string) => ({ 'herdr.seen': turn })
    const cases: [word: string, turn: number | undefined, labels: Record<string, string> | undefined, firstTurn: number | undefined, shown: KnownStatus][] = [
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
    // Ovis: waiting -> waiting; factory-floor: unknown (hc has no `waiting` word)
    expect(['idle', 'working', 'blocked', 'done', 'waiting', 'paused', undefined].map((status) => knownStatus(status))).toEqual(['idle', 'working', 'blocked', 'done', 'unknown', 'unknown', 'unknown'])
  })

  it('roll-up', () => {
    const rolled: [ReadonlyArray<string | undefined>, KnownStatus][] = [
      [['working', 'done'], 'done'],
      [['blocked', 'done'], 'blocked'],
      [['idle', 'working'], 'working'],
      [['waiting', 'working'], 'working'],
      // Ovis: waiting; factory-floor: the idle worker is the only one that says more
      [['idle', 'waiting'], 'idle'],
      [['idle', undefined], 'idle'],
      [['paused', undefined], 'unknown'],
      [[], 'unknown'],
    ]
    expect(rolled.map(([statuses]) => rollupStatus(statuses))).toEqual(rolled.map(([, state]) => state))
  })

  it('sections', () => {
    expect(AGENT_GROUPS).toEqual(['blocked', 'working', 'done', 'idle'])
    // Ovis files `waiting` with the working ones; factory-floor reads it as unknown, which rests with the idle ones
    expect((['blocked', 'done', 'working', 'waiting', 'idle', 'unknown', undefined] as const).map(agentGroup)).toEqual(['blocked', 'done', 'working', 'idle', 'idle', 'idle', 'idle'])
  })
})
