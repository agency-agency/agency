// The `hc` Cordis service against a real hc: a private core of the fleet 0.1.22 binary (startTestCore), inside
// ~/.local/bin/runtime-test (assertPrivateRuntime), so the user's live cores are never addressed. The port runs an
// OSC 7501 program and the service hears it work, finish and end a turn; a blocked program refuses a send; stopping
// the core flips hc/connection down and a restarted core brings it back with a fresh snapshot; with no core at start
// the service is active, not connected, and starts none. Programs: the testkit fake worker (its `agency report` is
// `true` here, as no floor runs), and an inline 7501 program whose every step the spec drives.
import { existsSync, rmSync } from 'node:fs'
import { Context, type Fiber } from '@deepseek-ai/cordis'
import { assertPrivateRuntime, coreFolder, corePids, type StartedTestCore, startTestCore, type StopReport } from '@factory-floor/hc-client/testing'
import { fakeWorkerPath } from '@factory-floor/testkit'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { HcConnectionState, HcSnapshot } from '../src/feed.ts'
import { HcBlocked, type HcEvent, type HcTerminal } from '../src/port.ts'
import HcService from '../src/service.ts'

const WAIT_MS = 15_000

async function until(label: string, check: () => boolean, ms = WAIT_MS): Promise<void> {
  const deadline = Date.now() + ms
  while (!check()) {
    if (Date.now() > deadline) throw new Error(`no ${label} within ${ms}ms`)
    await new Promise((wake) => setTimeout(wake, 20))
  }
}

const report = (state: string) => `printf '\\033]7501;state=${state}:app=ff-test\\033\\\\'`
/** `w` reports working, `d` done, `b` blocked on a question; every line is echoed back */
const FAKE_7501 = `stty -echo; ${report('idle')}; while IFS= read -r line; do case "$line" in w) ${report('working')};; d) ${report('done')};; b) ${report('blocked:kind=question')};; esac; echo "got:$line"; done`

describe('the hc service on a private 0.1.22 core', () => {
  let core: StartedTestCore
  let ctx: Context
  let fiber: Fiber
  let hc: HcService
  let stopped: StopReport | null = null
  const connections: HcConnectionState[] = []
  const snapshots: HcSnapshot[] = []
  const told: { name: string; terminal: string | undefined; detail: unknown }[] = []

  beforeAll(async () => {
    assertPrivateRuntime()
    core = await startTestCore()
    ctx = new Context()
    ctx.on('hc/connection', (state) => { connections.push(state) })
    ctx.on('hc/missed', (snapshot) => { snapshots.push(snapshot) })
    ctx.on('hc/created', (t) => { told.push({ name: 'created', terminal: t.address, detail: t }) })
    ctx.on('hc/status', (t, data) => { told.push({ name: 'status', terminal: t.address, detail: data.status?.state ?? null }) })
    ctx.on('hc/turn', (t, data) => { told.push({ name: 'turn', terminal: t.address, detail: data }) })
    ctx.on('hc/finished', (t, data) => { told.push({ name: 'finished', terminal: t.address, detail: data.reason }) })
    ctx.on('hc/removed', (address) => { told.push({ name: 'removed', terminal: address, detail: null }) })
    fiber = ctx.plugin(HcService, { socket: core.socket, callerName: 'floor:rt', backoffMinMs: 50, backoffMaxMs: 250 })
    await fiber
    hc = ctx.get('hc')!
    await until('the first snapshot', () => hc.connected)
  })

  afterAll(async () => {
    await fiber?.dispose()
    if (core) stopped = await core.stop()
    expect(stopped).toMatchObject({ killed: [], unproven: [], alive: [], socketGone: true, rootGone: true })
  })

  it('follows the core it was pointed at: connected to 0.1.22, which passes the compatibility gate', async () => {
    expect(connections[0]).toMatchObject({ connected: true, coreChanged: false, endpoint: core.socket, core: { version: '0.1.22' } })
    expect(snapshots[0]).toMatchObject({ why: 'start', terminals: [] })
    const hello = await hc.port.hello()
    expect(hello).toMatchObject({ version: '0.1.22', generation: 1, core: { id: connections[0]!.core!.id } })
    expect(core.socket.startsWith(core.root)).toBe(true)
  })

  it('runs the testkit fake worker through the port and hears it work and finish its turn; a FAKE:blocked one refuses a send with HcBlocked', async () => {
    const launch = (name: string, brief: string) => hc.port.run({
      argv: [process.execPath, fakeWorkerPath, brief], cwd: core.root, env: { AGENCY_BIN: 'true', FAKE_WORKER_STEP_MS: '50' },
      labels: { 'floor.id': 'rt', 'floor.worker': name }, name, outlive_parent: true, no_parent: true, no_notify: true,
    })
    const statusOf = (a: string) => told.filter((x) => x.name === 'status' && x.terminal === a).map((x) => x.detail)
    const worker = await launch('fl-fake-a1', 'say hello')
    await until('working then done', () => statusOf(worker.address).includes('working') && statusOf(worker.address).includes('done'))
    await until('the turn', () => told.some((x) => x.name === 'turn' && x.terminal === worker.address))
    expect(told.find((x) => x.name === 'turn' && x.terminal === worker.address)!.detail).toMatchObject({ turn: 1, state: 'done' })
    expect(hc.terminal(worker.address)).toMatchObject({ status: { state: 'done' }, turn: 1, reported: true })

    const asking = await launch('fl-fake-a2', 'FAKE:blocked')
    await until('blocked', () => statusOf(asking.address).includes('blocked'))
    await expect(hc.port.send(asking.address, 'yes')).rejects.toBeInstanceOf(HcBlocked)
    expect(await hc.port.read(asking.address, 50)).toContain('QUESTION proceed?')
    // a person answers the dialog: force, with no `if` (hc-sandbox spike)
    await hc.port.send(asking.address, 'yes', { force: true })
    await until('done after the answer', () => statusOf(asking.address).includes('done'))
    for (const t of [worker, asking]) {
      await hc.port.kill(t.address)
      await until('finished', () => told.some((x) => x.name === 'finished' && x.terminal === t.address))
      await hc.port.rm(t.address)
    }
  })

  it('runs a 7501 program through the port and hears it work, finish its turn and stop at a question; a send to it then raises HcBlocked', async () => {
    const consumer: string[] = []
    const unsubscribe = hc.subscribe({
      snapshot: (terminals: HcTerminal[], seq) => consumer.push(`snapshot ${seq} ${terminals.length}`),
      event: (event: HcEvent) => consumer.push(`${event.type} ${event.terminal ?? ''}`),
    })
    await until('the consumer snapshot', () => consumer.length === 1)
    const t = await hc.port.run({
      argv: ['sh', '-c', FAKE_7501], cwd: core.root, env: {}, labels: { 'floor.id': 'rt', 'floor.ticket': 'T1' }, name: 'fl-rt-a1',
      outlive_parent: true, no_parent: true, no_notify: true,
    })
    expect(t).toMatchObject({ name: 'fl-rt-a1', state: 'live', labels: { 'floor.id': 'rt', 'floor.ticket': 'T1' } })
    const a = t.address
    const statusOf = () => told.filter((x) => x.name === 'status' && x.terminal === a).map((x) => x.detail)
    await until('created', () => told.some((x) => x.name === 'created' && x.terminal === a))
    await until('idle', () => statusOf().includes('idle'))

    await hc.port.send(a, 'w')
    await until('working', () => statusOf().includes('working'))
    await hc.port.send(a, 'd')
    await until('done', () => statusOf().includes('done'))
    await until('the turn', () => told.some((x) => x.name === 'turn' && x.terminal === a && (x.detail as { turn: number }).turn >= 1))
    expect(told.find((x) => x.name === 'turn' && x.terminal === a)!.detail).toMatchObject({ turn: 1, state: 'done' })
    expect(hc.terminal(a)).toMatchObject({ status: { state: 'done', app: 'ff-test' }, turn: 1, reported: true })

    await hc.port.send(a, 'b')
    await until('blocked', () => statusOf().includes('blocked'))
    const refused = await hc.port.send(a, 'typed-into-a-dialog').catch((e: unknown) => e)
    expect(refused).toBeInstanceOf(HcBlocked)
    expect(refused).toMatchObject({ kind: 'blocked', uncertain: false, method: 'terminal.send' })
    expect(await hc.port.read(a, 50)).not.toContain('got:typed-into-a-dialog')
    expect(consumer).toEqual(expect.arrayContaining([`created ${a}`, `status ${a}`, `turn ${a}`]))

    const killed = await hc.port.kill(a)
    expect(killed).toMatchObject({ state: 'finished', reason: 'killed' })
    await until('finished', () => told.some((x) => x.name === 'finished' && x.terminal === a))
    await hc.port.rm(a)
    await until('removed', () => told.some((x) => x.name === 'removed' && x.terminal === a))
    expect(await hc.port.get(a)).toBeUndefined()
    expect(hc.terminal(a)).toBeUndefined()
    unsubscribe()
  })

  it('goes not connected when the core stops, and follows a restarted core from a fresh snapshot', async () => {
    const seen = connections.length
    const snapshotsBefore = snapshots.length
    const stop = await core.hc(['server', 'stop'])
    expect(stop.exit).toBe(0)
    await until('the connection down', () => connections.length > seen && !hc.connected)
    expect(connections.at(-1)).toMatchObject({ connected: false })
    expect(existsSync(core.socket)).toBe(false)

    const start = await core.hc(['server', 'start'])
    expect(start.exit).toBe(0)
    core.pids = [...new Set([...core.pids, ...(await corePids(core.bin, core.env))])]
    await until('the connection up again', () => hc.connected)
    expect(connections.at(-1)).toMatchObject({ connected: true, core: { version: '0.1.22' } })
    await until('a fresh snapshot', () => snapshots.length > snapshotsBefore)
    expect(snapshots.at(-1)!.why).not.toBe('start')
    // seq restarts with each core process: the fresh snapshot is numbered from the new core
    expect(snapshots.at(-1)!.seq).toBeLessThan(10)
    expect(await hc.port.list({ all: true })).toEqual([])
    const after = await hc.port.hello()
    expect(after.core.id).toBe(connections.at(-1)!.core!.id)
  })

  it('with no core at its socket, is active and not connected, and starts no core', async () => {
    const { root, env } = coreFolder()
    const socket = env['HC_SOCKET']!
    const lonely = new Context()
    const states: HcConnectionState[] = []
    lonely.on('hc/connection', (state) => { states.push(state) })
    const plugin = lonely.plugin(HcService, { socket, backoffMinMs: 20, backoffMaxMs: 50 })
    await plugin
    await until('the no-core state', () => states.length > 0)
    await new Promise((wake) => setTimeout(wake, 500))
    expect(plugin.state).toBe(2)
    expect(lonely.get('hc')!.connected).toBe(false)
    expect(states).toEqual([expect.objectContaining({ connected: false, why: 'no_core', endpoint: socket })])
    expect(existsSync(socket)).toBe(false)
    await plugin.dispose()
    rmSync(root, { recursive: true, force: true })
  })
})
