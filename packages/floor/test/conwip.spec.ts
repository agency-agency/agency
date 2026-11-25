// Derived from agency-agency/substrate@6e6a722 (own), packages/planning/test/conwip.test.ts
// Changed: plain vitest cases, no effect or fast-check.
import { describe, expect, it } from 'vitest'
import {
  FLOOR_SUBJECT,
  conwipCaps,
  conwipVerdict,
  heldBy,
  wipOn,
  type ConwipContext,
  type ConwipItem,
  type WipCount,
} from '../src/conwip.ts'

const item = (recipe: string, namespace?: string): ConwipItem => ({ recipe, namespace })
const wip = (recipe: string, count: number, namespace?: string): WipCount => ({ recipe, count, namespace })

describe('CONWIP', () => {
  it('admits when no cap is declared', () => {
    const verdict = conwipVerdict(item('claude-opus'), { caps: [], wip: [] }, [])

    expect(verdict.admissible).toBe(true)
    expect(verdict.binding).toBeUndefined()
    expect(verdict.slack).toBe(Number.POSITIVE_INFINITY)
  })

  it('admits under a recipe cap and reports its slack', () => {
    const context: ConwipContext = {
      caps: conwipCaps(undefined, [['claude-opus', 3]], []),
      wip: [wip('claude-opus', 1)],
    }
    const verdict = conwipVerdict(item('claude-opus'), context, [])

    expect(verdict.admissible).toBe(true)
    expect(verdict.binding).toBeUndefined()
    expect(verdict.slack).toBe(2)
  })

  it('blocks at the recipe cap and names that cap', () => {
    const caps = conwipCaps(undefined, [['claude-opus', 2]], [])
    const context: ConwipContext = { caps, wip: [wip('claude-opus', 2)] }
    const verdict = conwipVerdict(item('claude-opus'), context, [])

    expect(verdict.admissible).toBe(false)
    expect(verdict.binding).toBe(caps[0])
    expect(verdict.slack).toBe(0)
  })

  it('counts admits already proposed in the same pass, only on the same recipe', () => {
    const context: ConwipContext = {
      caps: conwipCaps(undefined, [['claude-opus', 2]], []),
      wip: [wip('claude-opus', 1)],
    }

    expect(conwipVerdict(item('claude-opus'), context, [item('claude-opus')]).admissible).toBe(false)
    expect(conwipVerdict(item('claude-opus'), context, [item('codex')]).admissible).toBe(true)
  })

  it('binds the floor cap after one pending admit', () => {
    const caps = conwipCaps(4, [['claude-opus', 5]], [])
    const context: ConwipContext = {
      caps,
      wip: [wip('claude-opus', 2), wip('codex', 1)],
    }
    const verdict = conwipVerdict(item('claude-opus'), context, [item('claude-opus')])

    expect(verdict.admissible).toBe(false)
    expect(verdict.binding).toBe(caps[0])
    expect(verdict.slack).toBe(0)
  })

  it('reports the tightest slack across the floor and recipe axes', () => {
    const context: ConwipContext = {
      caps: conwipCaps(6, [['claude-opus', 5]], []),
      wip: [wip('claude-opus', 4)],
    }
    const verdict = conwipVerdict(item('claude-opus'), context, [])

    expect(verdict.admissible).toBe(true)
    expect(verdict.binding).toBeUndefined()
    expect(verdict.slack).toBe(1)
  })

  it('counts every recipe on the floor axis', () => {
    const counts = [wip('claude-opus', 3), wip('codex', 4)]

    expect(wipOn(counts, 'floor', FLOOR_SUBJECT)).toBe(7)
    expect(wipOn(counts, 'recipe', 'codex')).toBe(4)
  })

  it('does not charge an item without a namespace on the namespace axis', () => {
    const context: ConwipContext = {
      caps: conwipCaps(undefined, [], [['team', 0]]),
      wip: [],
    }
    const verdict = conwipVerdict(item('claude-opus'), context, [])

    expect(verdict.admissible).toBe(true)
    expect(verdict.binding).toBeUndefined()
    expect(verdict.slack).toBe(Number.POSITIVE_INFINITY)
  })

  it("binds the namespace cap for the item's namespace", () => {
    const caps = conwipCaps(undefined, [], [['team', 0]])
    const context: ConwipContext = { caps, wip: [] }
    const verdict = conwipVerdict(item('claude-opus', 'team'), context, [])

    expect(verdict.admissible).toBe(false)
    expect(verdict.binding).toBe(caps[0])
    expect(verdict.slack).toBe(0)
  })

  it('orders caps floor, then recipe, then namespace, and prints a held cap', () => {
    const caps = conwipCaps(4, [['claude-opus', 3]], [['team', 2]])

    expect(caps).toEqual([
      { axis: 'floor', subject: FLOOR_SUBJECT, cap: 4 },
      { axis: 'recipe', subject: 'claude-opus', cap: 3 },
      { axis: 'namespace', subject: 'team', cap: 2 },
    ])
    expect(heldBy(caps[1]!)).toBe('held by cap recipe:claude-opus 3')
    expect(conwipCaps(undefined, [], [])).toEqual([])
  })

  it('floors slack at zero when over a cap', () => {
    const context: ConwipContext = {
      caps: conwipCaps(undefined, [['claude-opus', 2]], []),
      wip: [wip('claude-opus', 5)],
    }
    const verdict = conwipVerdict(item('claude-opus'), context, [])

    expect(verdict.admissible).toBe(false)
    expect(verdict.slack).toBe(0)
  })
})
