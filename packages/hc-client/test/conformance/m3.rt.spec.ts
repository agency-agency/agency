// Derived from herdrdev/herdr-core@v0.1.22 (Apache-2.0), crates/herdr-core/tests/m3.rs
// Changed: vitest against a private core of the pinned binary (session.ts); terminals run, read and labelled through HcConnection, subscribers on raw plain and framed lines as upstream; the core crash kills the test's own core by its recorded pid; the viewer and `hc events` cases left out (listed at the end).
/**
 * Status and events as the floor's follower reads them: the exact 7501 words and turns, events in
 * seq order after a snapshot, filters, `missed` for a subscriber that falls behind, framed event
 * channels, and turns that survive a core crash.
 */
import { describe, expect, it } from 'vitest'
import { FRAME_DATA } from '../../src/connection.ts'
import type { Terminal } from '../../src/hc-api.generated.ts'
import { corePids, pidAlive } from '../../src/testing.ts'
import { openFramed } from './framed.ts'
import { type Json, type Session, sessions, waitUntil } from './session.ts'

const session = sessions()

async function waitStatus(s: Session, t: string, state: string): Promise<Terminal> {
  let last: Terminal | null = null
  await waitUntil(`${t} ${state}`, async () => {
    last = await s.get(t)
    return (last.status as { state?: string } | null | undefined)?.state === state
  })
  return last!
}

const statusOf = (t: Terminal) => t.status as Json

describe('m3: status and events', () => {
  it('status words and turns are kept exactly and reset on exit', async () => {
    const s = await session()
    const body = 'r state=idle; w a; r state=working:app=fake:progress=40; w b; r state=done:msg=QWxsIGRvbmU=; w c; r state=working; w d; exit 3'
    const t = await s.agent(body)
    let rec = await waitStatus(s, t, 'idle')
    expect([rec.turn, rec.reported]).toEqual([0, true])

    s.touch('a')
    rec = await waitStatus(s, t, 'working')
    expect([statusOf(rec).app, statusOf(rec).progress]).toEqual(['fake', 40])
    s.touch('b')
    rec = await waitStatus(s, t, 'done')
    expect([statusOf(rec).msg, rec.turn]).toEqual(['All done', 1])
    expect(statusOf(rec), 'a report replaces its record completely').not.toHaveProperty('app')

    s.touch('c')
    await waitStatus(s, t, 'working')
    s.touch('d')
    await waitUntil('exit', async () => (await s.get(t)).state === 'finished')
    rec = await s.get(t)
    expect(rec.status, 'exit resets status').toBeNull()
    expect([rec.turn, rec.exit_code]).toEqual([2, 3])
  })

  it('events arrive in order after a snapshot', async () => {
    const s = await session()
    const before = await s.run(['sleep', '100'])
    const conn = await s.plain()
    const sub = await conn.call(1, 'events.subscribe', {})
    expect(sub.result.terminals[0].address).toBe(before)
    let seq = sub.result.seq as number

    const t = await s.agent('w a; r state=working; w b; r state=done; w c')
    await s.api.call('terminal.label', { terminal: t, labels: { role: 'x' } })
    s.touch('a')
    await waitStatus(s, t, 'working')
    s.touch('b')
    await waitStatus(s, t, 'done')
    s.touch('c')
    await waitUntil('finished', async () => (await s.get(t)).state === 'finished')
    await s.api.call('terminal.rm', { terminal: t })

    const seen: string[] = []
    while (seen.at(-1) !== 'removed') {
      // foreground facts come about twice a second, for every terminal: tested on their own
      const e = await conn.next((m) => m.method === 'event' && m.params.type !== 'foreground')
      const p = e.params
      expect(p.terminal).toBe(t)
      expect(p.seq, 'seq goes up').toBeGreaterThan(seq)
      seq = p.seq
      seen.push(p.type)
    }
    // the last status is the reset at exit
    expect(seen).toEqual(['created', 'labels', 'status', 'status', 'turn', 'status', 'finished', 'removed'])
  })

  it('filters pick terminals by address or label', async () => {
    const s = await session()
    const a = await s.agent('w a; r state=working; sleep 100', { labels: { team: 'red' } })
    const b = await s.agent('w b; r state=working; sleep 100')
    const byAddr = await s.plain()
    await byAddr.call(1, 'events.subscribe', { terminal: b })
    const byLabel = await s.plain()
    const sub = await byLabel.call(1, 'events.subscribe', { labels: { team: 'red' } })
    expect(sub.result.terminals).toHaveLength(1)

    s.touch('a')
    s.touch('b')
    const e = await byAddr.next((m) => m.method === 'event')
    expect(e.params.terminal).toBe(b)
    const f = await byLabel.next((m) => m.method === 'event')
    expect(f.params.terminal).toBe(a)

    const bad = await (await s.plain()).call(1, 'events.subscribe', { terminal: 't99' })
    expect(bad.error.data.kind).toBe('not_found')
  })

  it('a subscriber that falls behind gets missed and a snapshot', async () => {
    const s = await session({ HC_HEARTBEAT_MS: '100' })
    const slow = await s.plain()
    await slow.call(1, 'events.subscribe', {})
    // stop reading, as a stalled client would: the core's queue for it fills
    slow.socket.pause()
    // flood events, not durable turn boundaries: each new status word must be synced to disk
    const flood = 'i=0; while [ $i -lt 3000 ]; do r state=working:progress=0; r state=working:progress=1; i=$((i+1)); done; r state=done; sleep 100'
    const t = await s.agent(flood)
    await waitStatus(s, t, 'done')
    slow.socket.resume()

    // it gets `missed` (only once its queue filled), and ends up with the true final state
    const finishedHere = (x: Json) => x.address === t && x.status?.state === 'done'
    let missedAt: number | null = null
    const done = await slow.next((m) => {
      if (m.method === 'missed') missedAt ??= m.params.seq as number
      return (m.method === 'event' && m.params.data?.status?.state === 'done') || (m.method === 'missed' && (m.params.terminals as Json[]).some(finishedHere))
    }, 30_000)
    expect(missedAt, 'never told it missed events').not.toBeNull()
    // PLAIN_QUEUE (events.rs) is 1024 lines
    expect(missedAt!, `behind too early: ${missedAt}`).toBeGreaterThan(1024)
    const beat = await slow.next((m) => m.method === 'heartbeat')
    expect(beat.params.seq).toBeGreaterThanOrEqual(done.params.seq)
  }, 60_000)

  it('framed subscribers get events on their own channel', async () => {
    const s = await session()
    const f = await openFramed(s.core.socket)
    s.closeLater(f.close)
    const sub = (await f.call('events.subscribe', {}))['result'] as Json
    const channel = sub.channel as number
    expect(channel).toBeGreaterThan(0)
    const t = await s.run(['true'])
    let text = ''
    while (!text.includes('"finished"')) {
      const frame = f.stash.shift() ?? (await f.read())
      expect(frame, 'event frame').not.toBeNull()
      if (frame!.channel === channel && frame!.kind === FRAME_DATA) text += Buffer.from(frame!.payload).toString('utf8')
    }
    expect(text).toContain(`"terminal":"${t}"`)
    expect(text).toContain('"created"')
  })

  it('a core crash does not count old turns twice', async () => {
    const s = await session()
    const t = await s.agent('r state=working; w a; r state=done; sleep 100')
    await waitStatus(s, t, 'working')
    s.touch('a')
    const done = await waitStatus(s, t, 'done')
    expect(done.turn).toBe(1)
    expect(done.status_ms!).toBeGreaterThanOrEqual(done.created_ms)
    const core = (await s.json(['server', 'status'])).pid as number
    // the test's own core (a pid its isolated status named, inside runtime-test's PID namespace)
    expect(s.core.pids).toContain(core)
    s.api.close()
    process.kill(core, 'SIGKILL')
    await waitUntil('core gone', () => !pidAlive(core))

    // the next command starts a core again, which takes the holder's terminals back
    const rec = await s.json(['get', t])
    s.core.pids = [...new Set([...s.core.pids, ...(await corePids(s.core.bin, s.core.env))])]
    expect([rec.status?.state, rec.turn]).toEqual(['done', 1])
    expect(rec.status_ms, 'nor move the time its status changed').toBe(done.status_ms)
  })
})

// Dropped: 'hc_events_prints_the_snapshot_then_one_line_per_event': the CLI follower; the floor subscribes through the API, covered by 'events arrive in order after a snapshot'.
// Dropped: 'a_new_viewer_sees_the_status_and_7501_questions_are_answered_once': its assertions read a ghostty VT screen of the first paint; no VT is in the floor's test kit tonight.
