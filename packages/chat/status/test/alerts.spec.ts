// Alert policy and timing (notify-policy.ts and alert-scheduler.ts, ported from Ovis), on a fake clock.
import type { Alert } from '@factory-floor/chat-model/api'
import { beforeEach, describe, expect, it } from 'vitest'
import { AlertScheduler, DEFAULT_ALERT_TIMING } from '../src/alert-scheduler.ts'
import { feedAlerts } from '../src/feed.ts'
import { StatusModel } from '../src/model.ts'
import { alertsAllow, DEFAULT_ALERTS, parseAlerts, shouldNotifyStatus, type AlertPrefs } from '../src/notify-policy.ts'
import { FakeClock, resetSeq, st, statusEv, term, turnEv } from './helpers.ts'

let clock: FakeClock
let alerts: Alert[]
const scheduler = (more: { prefs?: AlertPrefs; inUse?: (worker: string) => boolean } = {}) =>
  new AlertScheduler({ now: clock.now, setTimer: clock.setTimer, onAlert: (alert) => alerts.push(alert), ...more })

beforeEach(() => {
  clock = new FakeClock()
  alerts = []
  resetSeq(0)
})

describe('notify policy', () => {
  it('alerts only on a change into blocked or done from a known state', () => {
    expect(shouldNotifyStatus(undefined, 'blocked')).toBe(false)
    expect(shouldNotifyStatus('working', 'blocked')).toBe(true)
    expect(shouldNotifyStatus('working', 'done')).toBe(true)
    expect(shouldNotifyStatus('done', 'done')).toBe(false)
    expect(shouldNotifyStatus('working', 'idle')).toBe(false)
    expect(shouldNotifyStatus('working', 'unknown')).toBe(false)
    expect(shouldNotifyStatus('working', 'closed')).toBe(false)
  })

  it('prefs: defaults, parsing, and permission following input when unset', () => {
    expect(DEFAULT_ALERT_TIMING).toEqual({ short: 10_000, long: 60_000, longTurn: 60_000 })
    expect(parseAlerts({ done: 'always', input: false, permission: true, extra: 1 })).toEqual({ input: false, done: 'always', permission: true })
    expect(parseAlerts('nonsense')).toEqual(DEFAULT_ALERTS)
    expect(alertsAllow({ input: false, done: 'long' }, 'blocked', 'permission')).toBe(false)
    expect(alertsAllow({ input: false, done: 'long', permission: true }, 'blocked', 'permission')).toBe(true)
    expect(alertsAllow({ input: true, done: 'off' }, 'done')).toBe(false)
  })
})

describe('AlertScheduler', () => {
  it('a blocked worker alerts after short; a status change before it calls the alert off', () => {
    const s = scheduler()
    s.status('w1', 'working')
    s.status('w1', 'blocked', { blockedKind: 'question' })
    clock.advance(9_999)
    expect(alerts).toEqual([])
    clock.advance(1)
    expect(alerts).toEqual([{ worker: 'w1', kind: 'blocked', blockedKind: 'question', at: clock.t }])
    s.status('w1', 'working')
    s.status('w1', 'blocked', { blockedKind: 'permission' })
    clock.advance(5_000)
    s.status('w1', 'working') // answered at the desk
    clock.advance(60_000)
    expect(alerts).toHaveLength(1)
    expect(clock.live()).toBe(0)
  })

  it('a finish alerts after long only when the turn worked longTurn or more', () => {
    const s = scheduler()
    s.status('w1', 'idle')
    s.status('w1', 'working')
    clock.advance(59_000)
    s.status('w1', 'done') // a quick answer: read where it was asked
    clock.advance(120_000)
    expect(alerts).toEqual([])
    s.status('w1', 'idle')
    s.status('w1', 'working')
    clock.advance(61_000)
    s.status('w1', 'done')
    clock.advance(59_999)
    expect(alerts).toEqual([])
    clock.advance(1)
    expect(alerts).toEqual([{ worker: 'w1', kind: 'done', at: clock.t }])
  })

  it("done 'always' waits short whatever the turn; 'off' never alerts a finish", () => {
    const always = scheduler({ prefs: { input: true, done: 'always' } })
    always.status('w1', 'idle')
    always.status('w1', 'working')
    always.status('w1', 'done')
    clock.advance(DEFAULT_ALERT_TIMING.short)
    expect(alerts.map((alert) => alert.kind)).toEqual(['done'])
    const off = scheduler({ prefs: { input: true, done: 'off' } })
    off.status('w2', 'idle')
    off.status('w2', 'working')
    clock.advance(70_000)
    off.status('w2', 'done')
    clock.advance(70_000)
    expect(alerts).toHaveLength(1)
  })

  it('a first sighting never alerts; a turn already under way when first seen counts as long', () => {
    const s = scheduler()
    s.status('w1', 'blocked', { timed: false })
    clock.advance(60_000)
    expect(alerts).toEqual([])
    s.status('w2', 'working', { timed: false })
    clock.advance(1_000)
    s.status('w2', 'done')
    clock.advance(DEFAULT_ALERT_TIMING.long)
    expect(alerts).toEqual([{ worker: 'w2', kind: 'done', at: clock.t }])
  })

  it('no alert goes out while the worker is in use, asked when it would fire; forget and dispose call alerts off', () => {
    let looking = false
    const s = scheduler({ inUse: () => looking })
    s.status('w1', 'working')
    s.status('w1', 'blocked')
    looking = true
    clock.advance(10_000)
    expect(alerts).toEqual([])
    looking = false
    s.status('w1', 'working')
    s.status('w1', 'blocked')
    s.status('w2', 'working')
    s.status('w2', 'blocked')
    expect(s.pending().sort()).toEqual(['w1', 'w2'])
    s.forget('w1')
    expect(s.pending()).toEqual(['w2'])
    s.dispose()
    clock.advance(60_000)
    expect(alerts).toEqual([])
  })

  it('feedAlerts: model changes drive the scheduler end to end, and a seed only sets the baseline', () => {
    const model = new StatusModel()
    const s = scheduler()
    feedAlerts(s, model, model.seed([term('t1', { name: 'w1', status: st('blocked', { kind: 'question' }) }), term('t2', { name: 'w2', status: st('idle'), turn: 0 })], 0), { seed: true })
    clock.advance(60_000)
    expect(alerts).toEqual([])
    const apply = (event: Parameters<StatusModel['apply']>[0]) => feedAlerts(s, model, model.apply(event))
    apply(statusEv('t2', st('working')))
    clock.advance(65_000)
    apply(statusEv('t2', st('idle')))
    apply(turnEv('t2', 1))
    apply(statusEv('t1', st('working')))
    apply(statusEv('t1', st('blocked', { kind: 'permission' })))
    clock.advance(10_000)
    expect(alerts.map((alert) => [alert.worker, alert.kind, alert.blockedKind])).toEqual([['w1', 'blocked', 'permission']])
    clock.advance(50_000)
    expect(alerts.map((alert) => [alert.worker, alert.kind])).toEqual([['w1', 'blocked'], ['w2', 'done']])
    // a removed worker is forgotten: a later alert for it cannot fire
    apply(statusEv('t1', st('working')))
    apply(statusEv('t1', st('blocked')))
    apply({ type: 'removed', terminal: 't1', seq: 999, data: {} })
    clock.advance(60_000)
    expect(alerts).toHaveLength(2)
  })
})
