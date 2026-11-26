// Derived from devswha/ovis@741a7f1d (MIT), server/core/claude-status-hub.test.ts
// Ported to StatusModel + AlertScheduler (feedAlerts). Ovis read Claude's transcript and its Stop hook to decide a turn's
// end; chat-status takes status from OSC 7501 only, so each case is the 7501 sequence it stands for. A turn that ends
// on an API error is reader-claude's turn/end 'error'; chat-status tells no failure (GAPS.md). The transcript-binding
// and Stop-hook cases are in NOT-PORTED.md.
import { describe, expect, it } from 'vitest'
import { st, statusEv, term, turnEv } from '../helpers.ts'
import { rig } from './rig.ts'

const claude = (state: string) => st(state, { app: 'claude-code' })
const TIMING = { short: 10_000, long: 60_000, longTurn: 60_000 }
const resting = (turn = 0) => term('t1', { name: 'cc', argv: ['claude'], status: claude('idle'), turn, labels: { 'herdr.seen': String(turn) } })

describe('a Claude pane whose turn ended on an API error', () => {
  it('reads at rest and tells the failure once, never DONE, for a turn this server saw run', () => {
    const r = rig([resting()], { timing: TIMING })
    r.send(statusEv('t1', claude('working')))
    r.clock.advance(61_000)
    r.send(statusEv('t1', claude('error')), turnEv('t1', 1, 'error'))
    expect(r.shown('t1')).toBe('unknown')
    r.clock.advance(120_000)
    expect(r.alerts).toEqual([])
    // the turn counted, but the card says unknown, not an unseen finish
    expect(r.model.cards()[0]).toMatchObject({ status: 'unknown', unseen: false, turn: 1 })
  })

  it('finishes the turn after a failure that answered', () => {
    const r = rig([resting()], { timing: TIMING })
    r.send(statusEv('t1', claude('working')), statusEv('t1', claude('error')), turnEv('t1', 1, 'error'))
    expect(r.shown('t1')).toBe('unknown')
    r.send(statusEv('t1', claude('working')))
    r.clock.advance(61_000)
    r.send(statusEv('t1', claude('idle')))
    // the rest waits for its turn event: a turn decides done
    expect(r.shown('t1')).toBe('working')
    r.send(turnEv('t1', 2, 'done'))
    expect(r.shown('t1')).toBe('done')
    r.clock.advance(60_000)
    expect(r.kinds()).toEqual(['cc done'])
  })

  it('finishes a turn that answered, as before', () => {
    const r = rig([resting(4)], { timing: TIMING })
    r.send(statusEv('t1', claude('working')))
    r.clock.advance(90_000)
    r.send(statusEv('t1', claude('idle')), turnEv('t1', 5))
    expect(r.shown('t1')).toBe('done')
    expect(r.model.cards()[0]).toMatchObject({ status: 'done', unseen: true, turn: 5, seenTurn: 4 })
    r.clock.advance(60_000)
    expect(r.kinds()).toEqual(['cc done'])
  })

  it("reads an API error written after the rest was told at the next snapshot, and a retry's answer after it as the finish", () => {
    const r = rig([resting()], { timing: { ...TIMING, longTurn: 0 } })
    r.send(statusEv('t1', claude('working')), statusEv('t1', claude('idle')), turnEv('t1', 1))
    expect(r.shown('t1')).toBe('done')
    // the next snapshot (a `missed` reseed) shows the error word for the same turn
    r.reseed([term('t1', { name: 'cc', argv: ['claude'], status: claude('error'), turn: 1, labels: { 'herdr.seen': '0' } })], 50)
    expect(r.shown('t1')).toBe('unknown')
    r.send({ ...statusEv('t1', claude('working')), seq: 51 }, { ...statusEv('t1', claude('idle')), seq: 52 }, { ...turnEv('t1', 2), seq: 53 })
    expect(r.shown('t1')).toBe('done')
  })

  it('tells nothing of a failure it never saw run: a pane found already at rest, after a restart', () => {
    const r = rig([term('t1', { name: 'cc', argv: ['claude'], status: claude('done'), turn: 5 })], { timing: { short: 0, long: 0, longTurn: 0 } })
    expect(r.shown('t1')).toBe('done')
    r.clock.advance(1)
    expect(r.alerts).toEqual([])
  })
})

describe('a Claude pane whose Stop hook told its turn ended', () => {
  it("reads herdr's working again once a prompt begins the next turn, or herdr tells working anew", () => {
    const r = rig([resting()], { timing: TIMING })
    r.send(statusEv('t1', claude('working')), statusEv('t1', claude('idle')), turnEv('t1', 1))
    expect(r.shown('t1')).toBe('done')
    r.send(statusEv('t1', claude('working')))
    expect(r.shown('t1')).toBe('working')
    expect(r.model.cards()[0]).toMatchObject({ status: 'working', unseen: false })
  })

  it("takes back the DONE of a Stop once Claude answers again in the turn, before push's wait sends its alert", () => {
    const r = rig([resting()], { timing: TIMING })
    r.send(statusEv('t1', claude('working')))
    r.clock.advance(61_000)
    r.send(statusEv('t1', claude('idle')), turnEv('t1', 1))
    expect(r.scheduler.pending()).toEqual(['cc'])
    r.clock.advance(30_000)
    r.send(statusEv('t1', claude('working')))
    expect(r.scheduler.pending()).toEqual([])
    r.clock.advance(120_000)
    expect(r.alerts).toEqual([])
  })
})
