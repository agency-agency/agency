// Derived from devswha/ovis@741a7f1d (MIT), server/herdr-core/core-model.test.ts
// Ported to StatusModel: a seed reports `created` for each terminal it brings, a status change carries `shown` and
// `previous`, and an end is one `status` change to closed followed by one `finished` change (`exited` false for a kill).
import { describe, expect, it } from 'vitest'
import { StatusModel } from '../../src/index.ts'
import { ev, resetSeq, st, term } from '../helpers.ts'

const working = st('working', { app: 'claude-code' })
const idle = st('idle', { app: 'claude-code' })

describe('coreModel', () => {
  it('events before the snapshot wait', () => {
    resetSeq(10)
    const core = new StatusModel()
    expect(core.apply(ev('status', 't1', { status: idle }))).toEqual([])
    expect(core.apply(ev('turn', 't1', { turn: 2 }))).toEqual([])
    expect(core.apply(ev('created', 't2', term('t2')))).toEqual([])
    // the snapshot answers them in the order they came, as if they came after it
    expect(core.seed([term('t1', { status: working, turn: 1, labels: { 'herdr.seen': '1' } })], 10)).toEqual([
      { type: 'created', terminal: 't1', worker: 't1' },
      { type: 'status', terminal: 't1', worker: 't1', shown: 'done', previous: 'working' },
      { type: 'created', terminal: 't2', worker: 't2' },
    ])
    expect(core.get('t1')?.status?.app).toBe('claude-code')
  })

  it('a turn decides done, not the status before it', () => {
    resetSeq(0)
    const core = new StatusModel()
    expect(core.seed([term('t1', { status: working, turn: 3, labels: { 'herdr.seen': '3' } })], 0)).toEqual([{ type: 'created', terminal: 't1', worker: 't1' }])
    expect(core.apply(ev('status', 't1', { status: idle }))).toEqual([])
    expect(core.apply(ev('turn', 't1', { turn: 4 }))).toEqual([
      { type: 'status', terminal: 't1', worker: 't1', shown: 'done', previous: 'working' },
    ])
  })

  it("another machine's events are dropped", () => {
    resetSeq(0)
    const core = new StatusModel()
    expect(core.seed([term('vps/t2', { status: idle }), term('t1')], 0)).toEqual([{ type: 'created', terminal: 't1', worker: 't1' }])
    expect(core.apply(ev('created', 'vps/t3', term('vps/t3')))).toEqual([])
    expect(core.apply(ev('status', 'vps/t2', { status: working }))).toEqual([])
    expect(core.apply(ev('finished', 'vps/t2', { reason: 'exited', exit_code: 0 }))).toEqual([])
    // the other machine's own Herdr app document: its machine, no terminal
    expect(core.apply(ev('doc', undefined, { name: 'herdr-app', version: 1 }, { machine: 'vps' }))).toEqual([])
    expect(core.apply(ev('created', 't4', term('t4')))).toEqual([{ type: 'created', terminal: 't4', worker: 't4' }])
    expect(core.workers().map((w) => w.address).sort()).toEqual(['t1', 't4'])
  })

  it('a kill is a close without an exit', () => {
    resetSeq(0)
    const core = new StatusModel()
    core.seed([term('t1'), term('t2')], 0)
    expect(core.apply(ev('finished', 't1', { reason: 'killed', signal: 1 }))).toEqual([
      { type: 'status', terminal: 't1', worker: 't1', shown: 'closed', previous: 'unknown' },
      { type: 'finished', terminal: 't1', worker: 't1', reason: 'killed', exitCode: null, exited: false },
    ])
    expect(core.apply(ev('finished', 't2', { reason: 'exited', exit_code: 3 }))).toEqual([
      { type: 'status', terminal: 't2', worker: 't2', shown: 'closed', previous: 'unknown' },
      { type: 'finished', terminal: 't2', worker: 't2', reason: 'exited', exitCode: 3, exited: true },
    ])
  })
})
