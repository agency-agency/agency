import { describe, expect, it } from 'vitest'
import { HealthBoard } from '../src/health.ts'

describe('HealthBoard', () => {
  it('is typed by the codes its owner declares, and refuses a second claimant', () => {
    const board = new HealthBoard<'off' | 'late'>()
    const entry = board.claim('source', { state: 'starting', detail: '' })
    entry.set({ state: 'error', detail: 'x', code: 'late' })
    // @ts-expect-error 'other' is not one of this board's codes: the typecheck fails when the parameter stops constraining
    entry.set({ state: 'error', detail: 'x', code: 'other' })
    expect(board.all.source?.code).toBe('other')
    expect(() => board.claim('source')).toThrow('reported by another part')
    entry.release()
    expect(board.all.source).toBeUndefined()
  })

  it('takes any string code by default', () => {
    const board = new HealthBoard()
    board.claim('x', { state: 'ready', detail: '', code: 'anything' })
    expect(board.all.x?.code).toBe('anything')
  })
})
