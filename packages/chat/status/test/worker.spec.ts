// The page's card of a worker (toWorkerCard), the seen write (markSeen) and the shown status of a state.
import { describe, expect, it } from 'vitest'
import { markSeen, shownStatusOf, stateOf, toWorkerCard, type WorkerState } from '../src/worker.ts'
import { st, term } from './helpers.ts'

const state = (extra: Parameters<typeof term>[1] = {}): WorkerState => stateOf(term('t7', extra))!

describe('toWorkerCard', () => {
  it('shows kind and message only while blocked, progress only as a whole percent while working or blocked', () => {
    const blocked = toWorkerCard(state({ name: 'w7', status: st('blocked', { kind: 'permission', msg: 'Bash: ls', progress: 40, app: 'claude-code' }), turn: 2 }))
    expect(blocked).toEqual({
      worker: 'w7', id: 't7', harness: 'claude', cwd: '/work', status: 'blocked', blockedKind: 'permission', msg: 'Bash: ls',
      progress: 40, turn: 2, seenTurn: null, unseen: false, bound: false,
    })
    const working = toWorkerCard(state({ status: st('working', { kind: 'question', msg: 'stale', progress: 12.5 }) }))
    expect([working.blockedKind, working.msg, working.progress, working.status, working.worker]).toEqual([undefined, undefined, undefined, 'working', 't7'])
    expect(toWorkerCard(state({ status: st('blocked', { kind: 'other' }) })).blockedKind).toBeUndefined()
  })

  it('takes the folder in front, the terminal title, the service extras, and marks a done card unseen', () => {
    const card = toWorkerCard(
      state({ status: st('idle'), turn: 3, labels: { 'herdr.seen': '2' }, title: 'my task', foreground: { pid: 1, name: 'codex', argv: ['codex'], cwd: '/elsewhere' } }),
      { harness: 'claude', bound: true, source: 'claude-jsonl' },
    )
    expect(card).toMatchObject({ status: 'done', unseen: true, seenTurn: 2, turn: 3, cwd: '/elsewhere', title: 'my task', harness: 'claude', bound: true, source: 'claude-jsonl' })
    expect(toWorkerCard(state({ foreground: { pid: 1, name: 'codex', argv: ['codex'], cwd: '/x' } })).harness).toBe('codex')
  })

  it("an agy plan review is a finished turn, not a dialog", () => {
    const review = state({ status: st('blocked', { app: 'antigravity', kind: 'permission', msg: 'Approve plan' }), turn: 1 })
    expect(shownStatusOf(review)).toBe('done')
    expect(toWorkerCard(review)).toMatchObject({ status: 'done', harness: 'agy' })
    expect(toWorkerCard(review).msg).toBeUndefined()
  })

  it('round-trips through JSON (a card crosses the HTTP API)', () => {
    const card = toWorkerCard(state({ status: st('blocked', { kind: 'question', msg: 'proceed?' }) }))
    expect(JSON.parse(JSON.stringify(card))).toEqual(card)
  })
})

describe('markSeen', () => {
  it('returns the herdr.seen label write at the turn, for the caller to apply', () => {
    expect(markSeen(state({ turn: 4 }))).toEqual({ method: 'terminal.label', params: { terminal: 't7', labels: { 'herdr.seen': '4' } } })
    expect(markSeen(state({ turn: 4, labels: { 'herdr.seen': '2' } }), 3)?.params.labels).toEqual({ 'herdr.seen': '3' })
  })

  it('only raises the label, and writes nothing for a finished terminal', () => {
    expect(markSeen(state({ turn: 4, labels: { 'herdr.seen': '4' } }))).toBeNull()
    expect(markSeen(state({ turn: 4, labels: { 'herdr.seen': '9' } }))).toBeNull()
    expect(markSeen(state({ turn: 4, state: 'finished' }))).toBeNull()
  })
})
