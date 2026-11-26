// Derived from devswha/ovis@741a7f1d (MIT), server/core/closed-pane-alert.test.ts
// Ported to StatusModel + AlertScheduler (feedAlerts) with no wait (timing 0), as the donor runs it. hc terminals never
// move between panes, so the move cases are in NOT-PORTED.md.
import { describe, expect, it } from 'vitest'
import { ev, st, statusEv, term, turnEv } from '../helpers.ts'
import { rig } from './rig.ts'

const NOW = { short: 0, long: 0, longTurn: 0 }
const gemini = (state: string) => st(state, { app: 'gemini' })

// #4217: an alert still waiting when its terminal goes away
describe.each(['blocked', 'done'] as const)('a %s alert still waiting when its pane goes away', (status) => {
  /** a gemini worker at work, then the change that schedules a `status` alert (not yet fired) */
  const start = () => {
    const r = rig([term('t1', { name: 'w1', argv: ['gemini'], status: gemini('working'), turn: 0 })], { timing: NOW })
    if (status === 'blocked') r.send(statusEv('t1', gemini('blocked')))
    else r.send(statusEv('t1', gemini('idle')), turnEv('t1', 1))
    expect(r.shown('t1')).toBe(status)
    expect(r.scheduler.pending()).toEqual(['w1'])
    return r
  }

  it('is delivered when the pane stays', () => {
    const r = start()
    r.clock.advance(0)
    expect(r.kinds()).toEqual([`w1 ${status}`])
  })

  it('is called off when the pane closes', () => {
    const r = start()
    r.send(ev('finished', 't1', { reason: 'killed', signal: 1 }), ev('removed', 't1'))
    r.clock.advance(0)
    expect(r.alerts).toEqual([])
    expect(r.scheduler.pending()).toEqual([])
  })

  it('is called off when a snapshot no longer lists the pane (its tab, workspace or worktree closed)', () => {
    const r = start()
    r.reseed([], 99)
    r.clock.advance(0)
    expect(r.alerts).toEqual([])
    expect(r.model.workers()).toEqual([])
  })
})
