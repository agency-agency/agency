// followEvents on a real HcConnection over the in-memory FakeCore: snapshot first, events after it (older
// ones dropped, early ones held), a gap is told and followed by a fresh subscription and snapshot.
import { describe, expect, it } from 'vitest'
import { HcConnection } from '../src/connection.ts'
import { HcError } from '../src/errors.ts'
import { followEvents } from '../src/follow.ts'
import { FakeCore, tick } from './fake-core.ts'

function setup(silenceMs = 5_000) {
  const core = new FakeCore()
  core.sendHello()
  const hc = new HcConnection(() => core.transport())
  const told: unknown[] = []
  const follower = followEvents(hc, {
    snapshot: (terminals, seq, hello) => told.push(['snapshot', terminals.map((t) => t.address), seq, hello.core.id]),
    event: (event, seq) => told.push(['event', event.type, event.terminal, seq]),
    lost: (why) => told.push(['lost', why]),
  }, { silenceMs, backoffMs: { min: 10, max: 40 } })
  return { core, hc, told, follower }
}

const ev = (seq: number, type: string, terminal: string, data: unknown = {}) => ({ jsonrpc: '2.0', method: 'event', params: { seq, type, terminal, data } })
const term = (address: string) => ({ address, state: 'live', labels: {}, argv: ['sh'], cwd: '/', cols: 80, rows: 24, created_ms: 1, screen: 'exact' })

describe('followEvents', () => {
  it('hands the snapshot, then newer events; holds events that came before the answer', async () => {
    const { core, told, follower } = setup()
    const request = await core.request('events.subscribe')
    core.line(1, ev(4, 'title', 't1', { title: 'early but old' }))
    core.line(1, ev(6, 'created', 't2', term('t2')))
    core.reply(request.id!, { channel: 1, seq: 5, terminals: [term('t1')] })
    await core.until(() => told.length >= 2)
    core.line(1, ev(5, 'title', 't1', { title: 'old' }))
    core.line(1, ev(7, 'status', 't2', { status: { state: 'working' }, records: {}, reported: true }))
    await core.until(() => told.length >= 3)
    expect(told).toEqual([['snapshot', ['t1'], 5, 'c0ffee'], ['event', 'created', 't2', 6], ['event', 'status', 't2', 7]])
    expect(follower.following).toBe(true)
    expect(follower.table!.live().map((t) => t['address'])).toEqual(['t1', 't2'])
    follower.stop()
  })

  it('a missed with a snapshot replaces everything without a gap', async () => {
    const { core, told, follower } = setup()
    core.reply((await core.request('events.subscribe')).id!, { channel: 1, seq: 0, terminals: [] })
    await core.until(() => told.length === 1)
    core.line(1, { jsonrpc: '2.0', method: 'missed', params: { seq: 30, terminals: [term('t9')] } })
    core.line(1, ev(30, 'title', 't9', { title: 'in the snapshot already' }))
    core.line(1, ev(31, 'title', 't9', { title: 'new' }))
    await core.until(() => told.length === 3)
    expect(told).toEqual([['snapshot', [], 0, 'c0ffee'], ['snapshot', ['t9'], 30, 'c0ffee'], ['event', 'title', 't9', 31]])
    follower.stop()
  })

  it('a closed channel is a gap: lost, then a fresh subscription and snapshot', async () => {
    const { core, told, follower } = setup()
    core.reply((await core.request('events.subscribe')).id!, { channel: 1, seq: 3, terminals: [term('t1')] })
    await core.until(() => told.length === 1)
    core.frame(1, 2, JSON.stringify({ reason: 'server_stop' }))
    const again = await core.request('events.subscribe', 1)
    core.reply(again.id!, { channel: 2, seq: 0, terminals: [] })
    await core.until(() => told.length === 3)
    expect(told).toEqual([['snapshot', ['t1'], 3, 'c0ffee'], ['lost', 'resync'], ['snapshot', [], 0, 'c0ffee']])
    follower.stop()
  })

  it('a hello that fails after the subscribe was answered is a gap, never an unhandled rejection', async () => {
    let opens = 0
    let closes = 0
    const hc = {
      open: async () => {
        opens++
        return { result: { seq: 0, terminals: [] }, channel: { close: async () => { closes++ } } }
      },
      hello: async () => { throw new HcError('no_core', 'nothing listens') },
    } as unknown as HcConnection
    const told: string[] = []
    const follower = followEvents(hc, { snapshot: () => told.push('snapshot'), event: () => {}, lost: (why) => told.push(`lost ${why}`) }, { backoffMs: { min: 5, max: 5 } })
    const deadline = Date.now() + 1_000
    while (opens < 2 && Date.now() < deadline) await tick(5)
    follower.stop()
    expect(opens).toBeGreaterThanOrEqual(2)
    expect(told[0]).toBe('lost no_core')
    expect(told).not.toContain('snapshot')
    expect(closes).toBeGreaterThanOrEqual(1)
  })

  it('silence past the watchdog is a gap; a core that went away is retried with backoff', async () => {
    const { core, told, follower } = setup(60)
    core.reply((await core.request('events.subscribe')).id!, { channel: 1, seq: 0, terminals: [] })
    await core.until(() => told.some((t) => Array.isArray(t) && t[0] === 'lost'))
    expect(told[1]).toEqual(['lost', 'silent'])
    core.end()
    await tick(80)
    expect(told.filter((t) => Array.isArray(t) && t[0] === 'lost').length).toBeGreaterThanOrEqual(2)
    follower.stop()
    const count = told.length
    await tick(100)
    expect(told.length).toBe(count)
  })
})
