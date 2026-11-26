// The idle-without-report ladder: the pure step (nudge.ts) and the executor's hc-nudge effect over FakeHc, which reminds
// an idle worker at most idleNudgeMax times, marks it for needs-me, and never ends its Ticket.
import { afterEach, describe, expect, it } from 'vitest'
import { latestAssignment, type Ticket } from '@factory-floor/core'
import { reportingAgent } from '@factory-floor/hc/fake'
import { IDLE_NUDGE, nudgeStep, settledByReport } from '../src/executor/nudge.ts'
import { hcFloor, type HcFloor } from './hc-harness.ts'

const T0 = Date.parse('2026-11-26T02:00:00.000Z')
const ticket = (report?: { state: string; at: string }): Ticket => ({ assignments: [{ report }], inputs: [] } as unknown as Ticket)
const base = { binding: { state: 'running' as const, idleSince: new Date(T0).toISOString(), nudges: 0 },
  terminal: { state: 'live' as const, status: { state: 'idle' } }, ticket: ticket(), assignment: {}, now: T0, idleNudgeSeconds: 600, idleNudgeMax: 2 }

describe('nudgeStep', () => {
  it('waits until idleNudgeSeconds passed, then nudges guarded by idle (done is sent unguarded)', () => {
    expect(nudgeStep(base)).toEqual({ action: 'wait', at: T0 + 600_000 })
    expect(nudgeStep({ ...base, now: T0 + 600_000 })).toEqual({ action: 'nudge', guard: 'idle' })
    expect(nudgeStep({ ...base, now: T0 + 600_000, terminal: { state: 'live', status: { state: 'done' } } })).toEqual({ action: 'nudge' })
  })
  it('stops for a working, ended, reported or exhausted worker', () => {
    expect(nudgeStep({ ...base, terminal: { state: 'live', status: { state: 'working' } } })).toMatchObject({ action: 'done', why: 'working' })
    expect(nudgeStep({ ...base, terminal: { state: 'finished', status: null } })).toMatchObject({ action: 'done', why: 'not-running' })
    expect(nudgeStep({ ...base, binding: { ...base.binding, state: 'ended' } })).toMatchObject({ why: 'not-running' })
    expect(nudgeStep({ ...base, binding: { ...base.binding, nudges: 2 } })).toMatchObject({ why: 'exhausted' })
    const blocked = { state: 'blocked', summary: 's', at: new Date(T0).toISOString() }
    expect(nudgeStep({ ...base, ticket: ticket(blocked), assignment: { report: blocked } as never })).toMatchObject({ why: 'reported' })
  })
  it('leaves a worker that reported only progress to be reminded', () => {
    const progress = { state: 'progress', summary: 's', at: new Date(T0).toISOString() }
    expect(settledByReport(ticket(progress), { report: progress } as never)).toBe(false)
    expect(settledByReport(ticket(), {})).toBe(false)
  })
})

describe('hc executor: the nudge ladder', () => {
  let f: HcFloor | undefined
  afterEach(async () => { await f?.stop(); f?.remove(); f = undefined })

  it('reminds an idle worker twice, then leaves it for needs-me without ending its Ticket', async () => {
    f = hcFloor({ tunables: { idleNudgeSeconds: 600, idleNudgeMax: 2 } })
    f.hc.program('fake-agent', reportingAgent())
    const t = await f.ticket('n1')
    const { address } = f.binding(t.id)!
    expect(f.binding(t.id)!.idleSince).toBeDefined()
    await f.advance(590_000, 30_000)
    expect(f.hc.sends(address!)).toHaveLength(0)
    await f.advance(30_000, 10_000)
    expect(f.hc.sends(address!).map(call => [call.args[1], call.args[2]])).toEqual([[IDLE_NUDGE, { force: false, if: 'idle' }]])
    expect(f.binding(t.id)!.nudges).toBe(1)
    // The reminder was a turn (working, then done); the second one is sent unguarded, as `done` cannot be.
    await f.advance(620_000, 30_000)
    expect(f.hc.sends(address!)).toHaveLength(2)
    expect(f.hc.sends(address!)[1]!.args[2]).toEqual({ force: false })
    expect(f.binding(t.id)!.nudges).toBe(2)
    await f.advance(3 * 3_600_000, 300_000)
    expect(f.hc.sends(address!)).toHaveLength(2)
    expect(f.get(t.id).ended).toBeUndefined()
    expect(latestAssignment(f.get(t.id))!.state).toBe('running')
    expect(f.warnings.some(line => line.includes('needs its person'))).toBe(true)
  })

  it('does not remind a worker that reported blocked', async () => {
    f = hcFloor({ tunables: { idleNudgeSeconds: 600 } })
    f.hc.program('fake-agent', reportingAgent())
    const t = await f.ticket('n2')
    await f.report(t.id, 'blocked', 'needs the API key from a person')
    await f.advance(1_800_000, 60_000)
    expect(f.hc.sends(f.binding(t.id)!.address!)).toHaveLength(0)
  })
})
