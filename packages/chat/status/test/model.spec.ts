// Derived from devswha/ovis@741a7f1d (MIT), server/herdr-core/core-model.test.ts
// Port (C4): bun:test to vitest; the four Ovis cases over StatusModel (seq-aware, change records of chat's own), plus
// one case per plan-P3 C4 rule and the event sequence measured in the hc-sandbox spike. K2: the deny case C12 measured.
import { beforeEach, describe, expect, it } from 'vitest'
import { StatusModel } from '../src/model.ts'
import { shownStatusOf, toWorkerCard } from '../src/worker.ts'
import { ev, resetSeq, st, statusEv, term, turnEv } from './helpers.ts'

const working = st('working', { app: 'claude-code' })
const idle = st('idle', { app: 'claude-code' })

beforeEach(() => resetSeq(0))

const shown = (model: StatusModel, address: string) => {
  const state = model.get(address)
  return state ? shownStatusOf(state) : undefined
}

describe('StatusModel: the Ovis core-model cases', () => {
  it('events before the snapshot wait, and those the snapshot covers are dropped', () => {
    const model = new StatusModel()
    resetSeq(5)
    expect(model.apply(statusEv('t1', idle))).toEqual([]) // seq 6
    expect(model.apply(turnEv('t1', 2))).toEqual([]) // seq 7
    expect(model.apply(ev('created', 't2', term('t2')))).toEqual([]) // seq 8
    // the snapshot was taken at seq 6: the status is in it; the turn and the created come after it
    const changes = model.seed([term('t1', { status: working, turn: 1, labels: { 'herdr.seen': '1' } })], 6)
    expect(changes).toEqual([
      { type: 'created', terminal: 't1', worker: 't1' },
      { type: 'updated', terminal: 't1', worker: 't1' },
      { type: 'created', terminal: 't2', worker: 't2' },
    ])
    expect(model.seq).toBe(8)
    // the working report the snapshot holds stays: the turn event alone does not end a turn that is still working
    expect(shown(model, 't1')).toBe('working')
  })

  it('a turn decides done, not the status before it', () => {
    const model = new StatusModel()
    model.seed([term('t1', { status: working, turn: 3, labels: { 'herdr.seen': '3' } })], 0)
    expect(model.apply(statusEv('t1', idle))).toEqual([])
    expect(shown(model, 't1')).toBe('working')
    expect(model.apply(turnEv('t1', 4))).toEqual([{ type: 'status', terminal: 't1', worker: 't1', shown: 'done', previous: 'working' }])
  })

  it("another machine's terminals and events are dropped", () => {
    const model = new StatusModel()
    expect(model.seed([term('vps/t2', { status: idle }), term('t1')], 0)).toEqual([{ type: 'created', terminal: 't1', worker: 't1' }])
    expect(model.apply(ev('created', 'vps/t3', term('vps/t3')))).toEqual([])
    expect(model.apply(statusEv('vps/t2', working))).toEqual([])
    expect(model.apply(ev('finished', 'vps/t2', { reason: 'exited', exit_code: 0 }))).toEqual([])
    expect(model.apply(ev('doc', undefined, { name: 'herdr-app', version: 1 }, { machine: 'vps' }))).toEqual([])
    expect(model.apply(ev('created', 't4', term('t4')))).toEqual([{ type: 'created', terminal: 't4', worker: 't4' }])
    expect(model.workers().map((state) => state.address)).toEqual(['t1', 't4'])
  })

  it('a kill is a close without an exit; an exit is a close with one', () => {
    const model = new StatusModel()
    model.seed([term('t1', { status: idle }), term('t2', { status: idle })], 0)
    expect(model.apply(ev('finished', 't1', { reason: 'killed', signal: 1, exit_code: null }))).toEqual([
      { type: 'status', terminal: 't1', worker: 't1', shown: 'closed', previous: 'idle' },
      { type: 'finished', terminal: 't1', worker: 't1', reason: 'killed', exitCode: null, exited: false },
    ])
    expect(model.apply(ev('finished', 't2', { reason: 'exited', exit_code: 3 }))).toEqual([
      { type: 'status', terminal: 't2', worker: 't2', shown: 'closed', previous: 'idle' },
      { type: 'finished', terminal: 't2', worker: 't2', reason: 'exited', exitCode: 3, exited: true },
    ])
  })
})

describe('StatusModel: the plan rules', () => {
  it('status comes only from 7501: a program that never reported is unknown whatever its title and foreground say', () => {
    const model = new StatusModel()
    model.seed([term('t1', { name: 'w1', argv: ['claude'], pid: 9 })], 0)
    expect(shown(model, 't1')).toBe('unknown')
    expect(model.apply(ev('title', 't1', { title: '⠋ Working hard' }))).toEqual([{ type: 'updated', terminal: 't1', worker: 'w1' }])
    expect(model.apply(ev('foreground', 't1', { pid: 9, name: 'claude', argv: ['claude'], cwd: '/w' }))).toEqual([{ type: 'updated', terminal: 't1', worker: 'w1' }])
    expect(shown(model, 't1')).toBe('unknown')
    expect(model.apply(statusEv('t1', st('working', { app: 'claude-code' })))).toEqual([{ type: 'status', terminal: 't1', worker: 'w1', shown: 'working', previous: 'unknown' }])
  })

  it('error is shown as unknown, never done, even after a turn past the seen label', () => {
    const model = new StatusModel()
    model.seed([term('t1', { status: working, turn: 1, labels: { 'herdr.seen': '1' } })], 0)
    expect(model.apply(statusEv('t1', st('error', { app: 'claude-code' })))).toEqual([{ type: 'status', terminal: 't1', worker: 't1', shown: 'unknown', previous: 'working' }])
    model.apply(turnEv('t1', 2, 'error'))
    expect(shown(model, 't1')).toBe('unknown')
  })

  it('done is shown iff the turn is past the seen label; at or below it the worker is idle', () => {
    const model = new StatusModel()
    model.seed([term('t1', { status: idle, turn: 4, labels: { 'herdr.seen': '3' } }), term('t2', { status: idle, turn: 4, labels: { 'herdr.seen': '4' } })], 0)
    expect([shown(model, 't1'), shown(model, 't2')]).toEqual(['done', 'idle'])
    // someone looked (any client): the label moves to the turn, and done becomes idle
    expect(model.apply(ev('labels', 't1', { labels: { 'herdr.seen': '4' } }))).toEqual([{ type: 'status', terminal: 't1', worker: 't1', shown: 'idle', previous: 'done' }])
  })

  it('without a label, done is a turn past the one first seen; idle after done does not clear it', () => {
    const model = new StatusModel()
    model.seed([term('t1', { status: idle, turn: 3 })], 0)
    expect(shown(model, 't1')).toBe('idle')
    model.apply(statusEv('t1', working))
    model.apply(statusEv('t1', idle))
    expect(model.apply(turnEv('t1', 4))).toEqual([{ type: 'status', terminal: 't1', worker: 't1', shown: 'done', previous: 'working' }])
    // a second rest report (a key press at the prompt) moves no turn: still done until someone looks
    expect(model.apply(statusEv('t1', idle))).toEqual([])
    expect(shown(model, 't1')).toBe('done')
    // a reseed keeps the first turn it saw, so the finished turn stays done
    model.seed([term('t1', { status: idle, turn: 4 })], 0)
    expect(shown(model, 't1')).toBe('done')
  })

  it('a working to blocked change is told at once, and its turn changes only the card', () => {
    const model = new StatusModel()
    model.seed([term('t1', { status: working, turn: 0 })], 0)
    expect(model.apply(statusEv('t1', st('blocked', { kind: 'permission', msg: 'Bash: rm -rf build' })))).toEqual([{ type: 'status', terminal: 't1', worker: 't1', shown: 'blocked', previous: 'working' }])
    expect(model.apply(turnEv('t1', 1, 'blocked'))).toEqual([{ type: 'updated', terminal: 't1', worker: 't1' }])
  })

  it('after a deny the card is idle, not done: the turn hc counted at blocked was the prompt (C12)', () => {
    const model = new StatusModel()
    model.seed([term('t1', { status: idle, turn: 4, labels: { 'herdr.seen': '4' } })], 0)
    model.apply(statusEv('t1', working))
    model.apply(statusEv('t1', st('blocked', { app: 'claude-code', kind: 'permission', msg: 'approve Bash: touch ff-deny-probe.txt' })))
    expect(model.apply(turnEv('t1', 5, 'blocked'))).toEqual([{ type: 'updated', terminal: 't1', worker: 't1' }])
    expect(model.apply(statusEv('t1', idle))).toEqual([{ type: 'status', terminal: 't1', worker: 't1', shown: 'idle', previous: 'blocked' }])
    expect(toWorkerCard(model.get('t1')!)).toMatchObject({ status: 'idle', turn: 5, seenTurn: 4, unseen: false })
    // an allow: the prompt, then the turn that ran the tool, which is done
    model.apply(statusEv('t1', working))
    model.apply(statusEv('t1', st('blocked', { app: 'claude-code', kind: 'permission' })))
    model.apply(turnEv('t1', 6, 'blocked'))
    model.apply(statusEv('t1', working))
    model.apply(statusEv('t1', st('done', { app: 'claude-code' })))
    expect(model.apply(turnEv('t1', 7))).toEqual([{ type: 'status', terminal: 't1', worker: 't1', shown: 'done', previous: 'working' }])
  })

  it('the reported app names the harness until hc clears the status, though later reports leave it out', () => {
    const model = new StatusModel()
    model.seed([term('t1', { argv: ['sh'], status: st('idle', { app: 'claude-code' }) })], 0)
    model.apply(statusEv('t1', st('working')))
    model.apply(statusEv('t1', st('blocked', { kind: 'permission' })))
    expect(toWorkerCard(model.get('t1')!).harness).toBe('claude')
    model.apply(statusEv('t1', null))
    expect(toWorkerCard(model.get('t1')!).harness).toBeUndefined()
  })

  it('a removed event for a terminal never created (a failed spawn) is ignored; a known one is removed', () => {
    const model = new StatusModel()
    model.seed([term('t1', { name: 'w1' })], 0)
    expect(model.apply(ev('removed', 't3', {}))).toEqual([])
    expect(model.apply(ev('removed', 't1', {}))).toEqual([{ type: 'removed', terminal: 't1', worker: 'w1' }])
    expect(model.get('t1')).toBeUndefined()
  })

  it('a seed replaces everything; a new core process restarts seq', () => {
    const model = new StatusModel()
    model.seed([term('t1', { status: idle }), term('t2', { status: idle })], 40)
    expect(model.apply({ type: 'status', terminal: 't1', seq: 40, data: { status: working } })).toEqual([])
    const changes = model.seed([term('t2', { status: working }), term('t3')], 0)
    expect(changes).toEqual([
      { type: 'removed', terminal: 't1', worker: 't1' },
      { type: 'status', terminal: 't2', worker: 't2', shown: 'working', previous: 'idle' },
      { type: 'created', terminal: 't3', worker: 't3' },
    ])
    expect(model.seq).toBe(0)
    expect(model.apply({ type: 'status', terminal: 't3', seq: 1, data: { status: idle } })).toEqual([{ type: 'status', terminal: 't3', worker: 't3', shown: 'idle', previous: 'unknown' }])
    // a repeated or older seq is stale
    expect(model.apply({ type: 'status', terminal: 't3', seq: 1, data: { status: working } })).toEqual([])
  })

  it('a label filter: a terminal that stops matching leaves, one that starts matching arrives with its record', () => {
    const model = new StatusModel({ labels: { 'floor.id': '1' } })
    model.seed([term('t1', { labels: { 'floor.id': '1' } }), term('t9', { labels: {} })], 0)
    expect(model.workers().map((state) => state.address)).toEqual(['t1'])
    expect(model.apply(ev('labels', 't1', { labels: { 'floor.id': '2' } }))).toEqual([{ type: 'removed', terminal: 't1', worker: 't1' }])
    expect(model.apply(ev('labels', 't5', { labels: { 'floor.id': '1' }, record: term('t5', { labels: { 'floor.id': '1' } }) }))).toEqual([{ type: 'created', terminal: 't5', worker: 't5' }])
  })

  it('find: an address, else the live terminal of that name, else the newest finished one', () => {
    const model = new StatusModel()
    model.seed([term('t1', { name: 'w', state: 'finished', reason: 'exited' }), term('t2', { name: 'w' }), term('t3', { name: 'old', state: 'finished' })], 0)
    expect(model.find('t1')?.address).toBe('t1')
    expect(model.find('w')?.address).toBe('t2')
    expect(model.find('old')?.address).toBe('t3')
    expect(model.find('nope')).toBeUndefined()
    expect(shown(model, 't1')).toBe('closed')
  })

  it('replays the event sequence measured in the hc-sandbox spike (fake worker t1, seq 1..14)', () => {
    const model = new StatusModel()
    model.seed([], 0)
    const fw = (state: string, more = {}) => st(state, { app: 'fake-worker', ...more })
    const run = [
      { type: 'created', terminal: 't1', seq: 1, data: term('t1', { name: 'w1', labels: { 'floor.id': '1' } }) },
      { type: 'status', terminal: 't1', seq: 2, data: { status: fw('idle'), records: {}, reported: true } },
      { type: 'foreground', terminal: 't1', seq: 3, data: { pid: 27, name: 'sh', argv: ['sh', 'worker'], cwd: '/r' } },
      { type: 'status', terminal: 't1', seq: 4, data: { status: fw('working', { title: 'task-1' }), records: {}, reported: true } },
      { type: 'status', terminal: 't1', seq: 5, data: { status: fw('working', { title: 'task-1' }), records: { 'task-1': fw('working', { progress: 10 }) }, reported: true } },
      { type: 'status', terminal: 't1', seq: 6, data: { status: fw('working', { title: 'task-1' }), records: { 'task-1': fw('blocked', { kind: 'question' }) }, reported: true } },
      { type: 'status', terminal: 't1', seq: 7, data: { status: fw('blocked', { kind: 'question', msg: 'task-1: proceed? (yes/no)' }), records: {}, reported: true } },
      { type: 'turn', terminal: 't1', seq: 8, data: { turn: 1, state: 'blocked' } },
      { type: 'status', terminal: 't1', seq: 9, data: { status: fw('working', { progress: 60 }), records: {}, reported: true } },
      { type: 'status', terminal: 't1', seq: 10, data: { status: fw('working', { progress: 60 }), records: {}, reported: true } },
      { type: 'status', terminal: 't1', seq: 11, data: { status: fw('working', { progress: 60 }), records: { 'task-1': fw('done') }, reported: true } },
      { type: 'status', terminal: 't1', seq: 12, data: { status: fw('done'), records: { 'task-1': fw('done') }, reported: true } },
      { type: 'turn', terminal: 't1', seq: 13, data: { turn: 2, state: 'done' } },
      { type: 'status', terminal: 't1', seq: 14, data: { status: fw('idle'), records: { 'task-1': fw('done') }, reported: true } },
    ]
    const told = run.flatMap((event) => model.apply(event)).filter((change) => change.type === 'status').map((change) => change.type === 'status' && change.shown)
    expect(told).toEqual(['idle', 'working', 'blocked', 'working', 'done'])
    const state = model.get('t1')!
    expect([state.turn, shownStatusOf(state)]).toEqual([2, 'done'])
  })
})
