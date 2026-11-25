// Derived from devswha/ovis@741a7f1d (MIT), server/herdr-core/live.test.ts
// Changed: vitest under runtime-test against a private core of the fleet 0.1.22 binary (startTestCore), over the socket transport; the adapter, layout and other-machine cases left out; send, name_taken, label filters and missed added.
/**
 * The hc client against a real hc, in a core of its own: a session, state, config and runtime
 * folder no other core uses, inside ~/.local/bin/runtime-test (assertPrivateRuntime), so the user's
 * live cores are never addressed. The core dies with the sandbox even if this spec is killed.
 */
import { readFileSync } from 'node:fs'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { assertCompatible, FLOOR_USES } from '../src/compat.ts'
import type { HcConnection } from '../src/connection.ts'
import { coreModel, type CoreChange } from '../src/core-model.ts'
import { HcReplyError } from '../src/errors.ts'
import { type HcEvent, type MissedSnapshot, openEventStream } from '../src/events.ts'
import { followEvents } from '../src/follow.ts'
import type { Terminal } from '../src/hc-api.generated.ts'
import { assertPrivateRuntime, type StartedTestCore, startTestCore, type StopReport } from '../src/testing.ts'
import { SCHEMA_PATH } from '../scripts/gen-types.ts'

const WAIT_MS = 15_000

async function until(label: string, check: () => boolean, ms = WAIT_MS): Promise<void> {
  const deadline = Date.now() + ms
  while (!check()) {
    if (Date.now() > deadline) throw new Error(`no ${label} within ${ms}ms`)
    await new Promise((wake) => setTimeout(wake, 20))
  }
}

const report = (state: string) => `printf '\\033]7501;state=${state}:app=ff-test\\033\\\\'`
/** the fake 7501 program of Ovis's live test: `w` reports working, `d` done, and every line is echoed */
const FAKE_7501 = `stty -echo; while IFS= read -r line; do case "$line" in w) ${report('working')};; d) ${report('done')};; esac; echo "got:$line"; done`

describe('hc client against a private 0.1.22 core', () => {
  let core: StartedTestCore
  let hc: HcConnection
  let stopped: StopReport | null = null

  beforeAll(async () => {
    assertPrivateRuntime()
    core = await startTestCore()
    hc = core.connect()
  })

  afterAll(async () => {
    hc?.close()
    if (core) stopped = await core.stop()
    expect(stopped).toMatchObject({ killed: [], unproven: [], alive: [], socketGone: true, rootGone: true })
  })

  it('speaks generation 1 framed, says 0.1.22, and passes the floor\'s compatibility gate', async () => {
    const hello = await hc.hello()
    expect(hello.version).toBe('0.1.22')
    expect(hello.core.id).not.toBe('')
    expect(hello.methods).toHaveLength(36)
    expect(hello.methods).toEqual(expect.arrayContaining([...FLOOR_USES]))
    expect(hello.features).toEqual(expect.arrayContaining(['framed', 'events', 'status', 'automatic_input']))
    expect(() => assertCompatible(hello)).not.toThrow()
    expect(core.socket.startsWith(core.root)).toBe(true)
  })

  it('publishes the schema the generated types were made from (rpc.discover equals the vendored file)', async () => {
    const schema = await hc.call('rpc.discover')
    expect(schema).toEqual(JSON.parse(readFileSync(SCHEMA_PATH, 'utf8')))
  })

  it('hears a fake 7501 program go working then done with a turn, through terminal.send, and reads what it echoed', async () => {
    const events: { event: HcEvent; seq: number | null }[] = []
    const changes: CoreChange[] = []
    const model = coreModel({ firstTurn: (t) => t.turn })
    let snapshots = 0
    const follower = followEvents(hc, {
      snapshot: (terminals) => {
        snapshots++
        changes.push(...model.seed(terminals))
      },
      event: (event, seq) => {
        events.push({ event, seq })
        changes.push(...model.event(event))
      },
    }, { params: { labels: { 'floor.test': 'status' } } })
    await until('the snapshot', () => snapshots === 1)

    const run = await hc.call('terminal.run', { argv: ['sh', '-c', FAKE_7501], name: 'fake-7501', labels: { 'floor.test': 'status' }, caller: 'floor:test', no_parent: true, size: { cols: 100, rows: 30 } })
    expect(run).toMatchObject({ name: 'fake-7501', state: 'live', cols: 100, rows: 30 })
    const t = run.address
    const stateOf = (e: HcEvent) => (e.data?.['status'] as { state?: string } | null | undefined)?.state
    await until('created', () => events.some((e) => e.event.type === 'created' && e.event.terminal === t))

    const sent = await hc.call('terminal.send', { terminal: t, text: 'w', caller: 'floor:test' })
    expect(typeof sent.turn).toBe('number')
    await until('working', () => events.some((e) => e.event.type === 'status' && e.event.terminal === t && stateOf(e.event) === 'working'))
    await hc.call('terminal.send', { terminal: t, text: 'd', caller: 'floor:test' })
    await until('done', () => events.some((e) => e.event.type === 'status' && e.event.terminal === t && stateOf(e.event) === 'done'))
    await until('the turn', () => events.some((e) => e.event.type === 'turn' && e.event.terminal === t && (e.event.data?.['turn'] as number) >= 1))
    expect(changes.filter((c) => c.type === 'status').map((c) => (c as { shown: string }).shown)).toEqual(expect.arrayContaining(['working', 'done']))
    // seq rises by one per event this subscriber is shown, after the snapshot
    const seqs = events.map((e) => e.seq).filter((s): s is number => s !== null)
    expect(seqs).toEqual([...seqs].sort((a, b) => a - b))

    const got = await hc.call('terminal.get', { terminal: t })
    expect(got).toMatchObject({ status: { state: 'done', app: 'ff-test' }, reported: true })
    expect(got.turn).toBeGreaterThanOrEqual(1)
    const read = await hc.call('terminal.read', { terminal: t, lines: 50 })
    expect(read.text).toContain('got:d')
    expect(read.text).not.toContain('\x1b]7501')
    expect(follower.table!.get(t)).toMatchObject({ status: { state: 'done' } })

    const killed = await hc.call('terminal.kill', { terminal: t })
    expect(killed).toMatchObject({ state: 'finished', reason: 'killed' })
    await until('finished', () => events.some((e) => e.event.type === 'finished' && e.event.terminal === t))
    expect(events.find((e) => e.event.type === 'finished' && e.event.terminal === t)!.event.data).toMatchObject({ reason: 'killed' })
    expect(changes).toContainEqual({ type: 'closed', terminal: t })
    expect(changes).not.toContainEqual({ type: 'exited', terminal: t })
    const removed = await hc.call('terminal.rm', { terminal: t })
    expect(removed).toEqual({ removed: t })
    await until('removed', () => events.some((e) => e.event.type === 'removed' && e.event.terminal === t))
    await expect(hc.call('terminal.get', { terminal: t })).rejects.toMatchObject({ kind: 'not_found', uncertain: false })
    follower.stop()
  })

  it('refuses a second terminal of the same live name with name_taken', async () => {
    const first = await hc.call('terminal.run', { argv: ['sleep', '60'], name: 'dup', labels: { 'floor.test': 'dup' }, no_parent: true })
    const error = await hc.call('terminal.run', { argv: ['sleep', '60'], name: 'dup', no_parent: true }).catch((e: unknown) => e)
    expect(error).toBeInstanceOf(HcReplyError)
    expect(error).toMatchObject({ kind: 'name_taken', uncertain: false })
    await hc.call('terminal.kill', { terminal: first.address })
    await hc.call('terminal.rm', { terminal: first.address })
  })

  it('filters terminals by label, in terminal.list and in the event stream', async () => {
    const seen: string[] = []
    let snapshot: Terminal[] | null = null
    const follower = followEvents(hc, {
      snapshot: (terminals) => {
        snapshot = terminals
      },
      event: (event) => {
        if (event.terminal) seen.push(event.terminal)
      },
    }, { params: { labels: { 'floor.test': 'pick' } } })
    await until('the snapshot', () => snapshot !== null)
    const pick = await hc.call('terminal.run', { argv: ['sleep', '60'], labels: { 'floor.test': 'pick' }, no_parent: true })
    const other = await hc.call('terminal.run', { argv: ['sleep', '60'], labels: { 'floor.test': 'other' }, no_parent: true })
    const listed = await hc.call('terminal.list', { labels: { 'floor.test': 'pick' } })
    expect(listed.terminals.map((t) => t.address)).toEqual([pick.address])
    await until('pick created', () => seen.includes(pick.address))
    for (const t of [pick, other]) await hc.call('terminal.kill', { terminal: t.address })
    await until('pick finished', () => seen.filter((a) => a === pick.address).length >= 2)
    expect(seen).not.toContain(other.address)
    for (const t of [pick, other]) await hc.call('terminal.rm', { terminal: t.address })
    follower.stop()
  })

  it('tells a subscriber that never credits that it missed events, with a fresh snapshot', async () => {
    const resyncs: (MissedSnapshot | undefined)[] = []
    let events = 0
    const { result, channel } = await openEventStream(hc, {
      event: () => events++,
      resync: (missed) => resyncs.push(missed),
      tooLong: () => {},
    }, { labels: { 'floor.test': 'flood' } }, 'manual')
    expect(result.terminals).toEqual([])
    // 3000 status reports of ~2.7 KB each: far past hc's 256 KiB window plus its 4 MiB backlog for one stream
    const msg = Buffer.from('a'.repeat(2040)).toString('base64')
    const flood = `i=0; while [ $i -lt 3000 ]; do printf '\\033]7501;state=working:progress=%d:msg=${msg}\\033\\\\' $((i % 100)); i=$((i+1)); done; ${report('done')}; sleep 60`
    const run = await hc.call('terminal.run', { argv: ['sh', '-c', flood], labels: { 'floor.test': 'flood' }, no_parent: true })
    const deadline = Date.now() + 60_000
    for (;;) {
      const got = await hc.call('terminal.get', { terminal: run.address })
      if ((got.status as { state?: string } | null | undefined)?.state === 'done') break
      if (Date.now() > deadline) throw new Error('the flood did not finish within 60 s')
      await new Promise((wake) => setTimeout(wake, 200))
    }
    channel.credit(64 * 1024 * 1024)
    await until('missed', () => resyncs.some((r) => r !== undefined), 20_000)
    const missed = resyncs.find((r) => r !== undefined)!
    expect(missed.seq).toBeGreaterThan(result.seq)
    expect((missed.terminals as Terminal[]).map((t) => t.address)).toEqual([run.address])
    await channel.close()
    await hc.call('terminal.kill', { terminal: run.address })
    await hc.call('terminal.rm', { terminal: run.address })
  }, 120_000)
})
