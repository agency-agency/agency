// The facets as members of `ctx.hc` (packet H14): with no core each one rejects with HcNoCore and no socket is made;
// they carry the service's caller and are held by its compatibility gate; a stream, a doc watch and an attachment end
// with the plugin that opened them; and an `hc/event` of the eight types feed.ts does not name also tells its named
// event. hc's own answers are stood in for by spying on the service's one HcConnection; the facets against a real
// core are facets.rt.spec.ts (H17).
import { existsSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { type ChannelHandlers, HcError, type Terminal } from '@factory-floor/hc-client'
import { Context } from '@deepseek-ai/cordis'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import HcService from '../src/service.ts'
import { terminalOf } from '../src/adapter.ts'
import { type HcEventData, HcNoCore, HcPortError, type HcTerminal } from '../src/port.ts'
import { HC_NAMED_EVENTS } from '../src/facets/stream.ts'

let directory: string
const fibers: { dispose(): Promise<unknown> }[] = []
beforeEach(() => { directory = mkdtempSync(join(tmpdir(), 'agency-hc-facets-')) })
afterEach(async () => {
  for (const fiber of fibers.splice(0).reverse()) await fiber.dispose()
  vi.restoreAllMocks()
  rmSync(directory, { recursive: true, force: true })
})

const raw = (address: string): Terminal => ({ address, argv: ['sh'], cwd: '/tmp', state: 'live', labels: {}, cols: 80, rows: 24, created_ms: 1, screen: 'exact' }) as unknown as Terminal

async function service(extra: Record<string, unknown> = {}) {
  const ctx = new Context()
  const socket = join(directory, 'hc.sock')
  const fiber = ctx.plugin(HcService, { socket, backoffMinMs: 5, backoffMaxMs: 10, ...extra })
  fibers.push(fiber)
  await fiber
  return { ctx, socket, hc: ctx.get('hc')! }
}

/** The service's private feed, as service.spec.ts reaches it. */
type FeedInside = {
  refused: string | null
  table: Map<string, HcTerminal>
  stop(): void
  onEvent(wire: { type: string; terminal?: string; machine?: string; data?: Record<string, unknown> }, seq: number | null): void
}
const feedOf = (hc: unknown) => (hc as { feed: FeedInside }).feed

/** Stands in for hc's answer to every channel the service opens; the feed's own follower is stopped first. */
function fakeOpen(hc: InstanceType<typeof HcService>) {
  feedOf(hc).stop()
  const opened: { method: string; params: unknown; handlers: ChannelHandlers; close: ReturnType<typeof vi.fn>; write: ReturnType<typeof vi.fn> }[] = []
  vi.spyOn(hc.connection, 'open').mockImplementation((async (method: string, params: unknown, handlers: ChannelHandlers) => {
    const close = vi.fn(async () => {})
    const write = vi.fn()
    opened.push({ method, params, handlers, close, write })
    const channel = { id: opened.length, automaticInput: true, write, writeAutomatic: vi.fn(), resize: vi.fn(), credit: vi.fn(), focus: vi.fn(), facts: vi.fn(), close }
    return { result: method === 'events.subscribe' ? { seq: 7, terminals: [raw('t1')], channel: channel.id } : { channel: channel.id }, channel }
  }) as never)
  return opened
}

describe('with no core', () => {
  it('every facet member rejects with HcNoCore, and no socket is made', async () => {
    const { hc, socket } = await service()
    const noop = () => {}
    const calls: [string, () => Promise<unknown>][] = [
      ['launch', () => hc.launch({ argv: ['true'], name: 'one' })],
      ['input.keys', () => hc.input.keys('t1', ['Enter'])],
      ['input.interrupt', () => hc.input.interrupt('t1', 1)],
      ['keep', () => hc.keep('t1', true)],
      ['put', () => hc.put('t1', 'a.txt', new Uint8Array([104, 105]))],
      ['waits.wait', () => hc.waits.wait('t1', { timeoutS: 1 })],
      ['waits.children', () => hc.waits.children('t1', 'all', 1)],
      ['waits.screen', () => hc.waits.screen('t1', 5)],
      ['exec', () => hc.exec({ argv: ['true'] })],
      ['files.read', () => hc.files.read('/x')],
      ['files.write', () => hc.files.write('/x', 'hi')],
      ['files.edit', () => hc.files.edit('/x', [{ old: 'a', new: 'b' }])],
      ['docs.get', () => hc.docs.get('d')],
      ['docs.set', () => hc.docs.set('d', 1, 0)],
      ['docs.remove', () => hc.docs.remove('d', 1)],
      ['docs.update', () => hc.docs.update('d', (value) => value)],
      ['docs.watch', () => hc.docs.watch(['d'], noop)],
      ['machines.list', () => hc.machines.list()],
      ['machines.connect', () => hc.machines.connect('builder')],
      ['server.status', () => hc.server.status()],
      ['server.discover', () => hc.server.discover()],
      ['attach', () => hc.attach('t1', { cols: 80, rows: 24 }, { onData: noop, onClose: noop })],
      ['stream', () => hc.stream({ children_of: 't1' }, noop)],
      ['program', () => hc.program({ argv: ['true'], cwd: directory, name: 'one', labels: {} })],
    ]
    const outcomes: Record<string, unknown> = {}
    for (const [name, call] of calls) outcomes[name] = await call().then(() => 'resolved', (error: unknown) => error)
    for (const [name] of calls) expect(outcomes[name], name).toBeInstanceOf(HcNoCore)
    expect(existsSync(socket)).toBe(false)
    expect(hc.connected).toBe(false)
  })
})

describe('wiring', () => {
  it('the facets carry the configured caller', async () => {
    const { hc } = await service({ callerName: 'agency:m1' })
    const call = vi.spyOn(hc.connection, 'call').mockImplementation((async (method: string) => {
      if (method === 'terminal.keys') return { turn: 3 }
      if (method === 'terminal.wait') return { terminal: 't1', ended: false, reason: 'timeout', turn: 3 }
      if (method === 'terminal.run') return raw('t2')
      throw new Error(`unscripted ${method}`)
    }) as never)
    await expect(hc.input.keys('t1', ['Enter'])).resolves.toEqual({ turn: 3 })
    await expect(hc.waits.wait('t1', { timeoutS: 1 })).resolves.toMatchObject({ ended: false, children: [], from: null })
    await expect(hc.launch({ argv: ['true'], name: 'two' })).resolves.toMatchObject({ terminal: { address: 't2' } })
    expect(call.mock.calls.map(([method, params]) => [method, (params as { caller?: string }).caller])).toEqual([
      ['terminal.keys', 'agency:m1'],
      ['terminal.wait', 'agency:m1'],
      ['terminal.run', 'agency:m1'],
    ])
  })

  it('an incompatible core refuses every facet before anything is written', async () => {
    const { hc } = await service()
    const call = vi.spyOn(hc.connection, 'call')
    const open = vi.spyOn(hc.connection, 'open')
    feedOf(hc).refused = 'hc 0.1.0 lacks terminal.keys'
    const noop = () => {}
    for (const attempt of [
      () => hc.input.keys('t1', ['Enter']),
      () => hc.exec({ line: 'true' }),
      () => hc.docs.watch(['d'], noop),
      () => hc.attach('t1', { cols: 80, rows: 24 }, { onData: noop, onClose: noop }),
      () => hc.stream({}, noop),
    ]) {
      await expect(attempt()).rejects.toSatisfy((error: unknown) => error instanceof HcPortError && error.kind === 'incompatible')
    }
    expect(call).not.toHaveBeenCalled()
    expect(open).not.toHaveBeenCalled()
    feedOf(hc).refused = null
  })

  it('an incompatible core refuses a raw call too, as an hc-client HcError, before anything is written', async () => {
    const { hc } = await service()
    const call = vi.spyOn(hc.connection, 'call')
    feedOf(hc).refused = 'hc 0.1.0 lacks terminal.keys'
    const refused = await hc.call('terminal.list', {}).then(() => undefined, (error: unknown) => error)
    expect(refused).toBeInstanceOf(HcError)
    expect(refused).toMatchObject({ kind: 'incompatible', uncertain: false, message: 'hc 0.1.0 lacks terminal.keys' })
    expect(call).not.toHaveBeenCalled()
    feedOf(hc).refused = null
  })
})

describe('channels end with the plugin that opened them', () => {
  it('a stream: closed when its plugin unloads, and a handler that throws is logged, not thrown', async () => {
    const { ctx, hc } = await service()
    const opened = fakeOpen(hc)
    const errors: string[] = []
    ctx.logger.exporter({ export: (message) => { if (message.type === 'error') errors.push(String(message.args[0])) } })
    let pending: Promise<{ seq: number; terminals: HcTerminal[] }> | undefined
    const consumer = ctx.plugin({ inject: ['hc'], apply: (child: Context) => { pending = child.hc.stream({ children_of: 't1', docs: ['plan'] }, () => { throw new Error('consumer bug') }) } })
    await consumer
    const subscription = await pending!
    expect(subscription).toMatchObject({ seq: 7, terminals: [expect.objectContaining({ address: 't1' })] })
    expect(opened.map((o) => [o.method, o.params])).toEqual([['events.subscribe', { children_of: 't1', docs: ['plan'] }]])
    await new Promise((wake) => setImmediate(wake))
    opened[0]!.handlers.onData(new TextEncoder().encode(`${JSON.stringify({ jsonrpc: '2.0', method: 'event', params: { seq: 8, type: 'title', terminal: 't1', data: { title: 'x' } } })}\n`))
    await new Promise((wake) => setImmediate(wake))
    expect(errors).toContain('an hc listener failed: %s')
    expect(opened[0]!.close).not.toHaveBeenCalled()
    await consumer.dispose()
    expect(opened[0]!.close).toHaveBeenCalledTimes(1)
  })

  it('a doc watch: closed when its plugin unloads', async () => {
    const { ctx, hc } = await service()
    const opened = fakeOpen(hc)
    let pending: Promise<unknown> | undefined
    const consumer = ctx.plugin({ inject: ['hc'], apply: (child: Context) => { pending = child.hc.docs.watch(['plan'], () => {}) } })
    await consumer
    await pending
    expect(opened.map((o) => [o.method, o.params])).toEqual([['events.subscribe', { docs: ['plan'] }]])
    await consumer.dispose()
    expect(opened[0]!.close).toHaveBeenCalledTimes(1)
  })

  it('a doc watch or an attachment whose handler throws: logged, and the throw never reaches the shared line', async () => {
    const { ctx, hc } = await service()
    const opened = fakeOpen(hc)
    const errors: string[] = []
    ctx.logger.exporter({ export: (message) => { if (message.type === 'error') errors.push(String(message.args[0])) } })
    const bug = () => { throw new Error('consumer bug') }
    await hc.docs.watch(['plan'], bug)
    await hc.attach('t1', { cols: 80, rows: 24 }, { onData: bug, onClose: bug })
    const doc = new TextEncoder().encode(`${JSON.stringify({ jsonrpc: '2.0', method: 'event', params: { seq: 8, type: 'doc', data: { name: 'plan', version: 2 } } })}\n`)
    expect(() => opened[0]!.handlers.onData(doc)).not.toThrow()
    expect(() => opened[1]!.handlers.onData(new Uint8Array([104, 105]))).not.toThrow()
    expect(() => opened[1]!.handlers.onClose({ exit_code: 0 })).not.toThrow()
    expect(errors.filter((format) => format === 'an hc listener failed: %s')).toHaveLength(3)
  })

  it('an attachment: its own members pass through, and it closes once, by hand or when its plugin unloads', async () => {
    const { ctx, hc } = await service()
    const opened = fakeOpen(hc)
    const pending: Promise<Awaited<ReturnType<typeof hc.attach>>>[] = []
    const consumer = ctx.plugin({
      inject: ['hc'],
      apply: (child: Context) => {
        for (const terminal of ['t1', 't2']) pending.push(child.hc.attach(terminal, { cols: 80, rows: 24 }, { onData: () => {}, onClose: () => {} }))
      },
    })
    await consumer
    const [first, second] = await Promise.all(pending)
    expect(first!.automaticInput).toBe(true)
    first!.write('ls\r')
    expect(opened[0]!.write).toHaveBeenCalledWith('ls\r')
    await first!.close()
    expect(opened[0]!.close).toHaveBeenCalledTimes(1)
    expect(opened[1]!.close).not.toHaveBeenCalled()
    await consumer.dispose()
    expect(opened[0]!.close).toHaveBeenCalledTimes(1)
    expect(opened[1]!.close).toHaveBeenCalledTimes(1)
    expect(second!.automaticInput).toBe(true)
  })
})

describe('named events', () => {
  it('every one of the eight types is told by name right after its hc/event, with the terminal as the stream has it', async () => {
    const { ctx, hc } = await service()
    const feed = feedOf(hc)
    const told: [string, ...unknown[]][] = []
    ctx.on('hc/event', (event) => { told.push(['hc/event', event.type]) })
    for (const name of Object.values(HC_NAMED_EVENTS)) {
      (ctx.on as (name: string, listener: (...args: unknown[]) => void) => void)(name, (...args) => { told.push([name, ...args]) })
    }
    const terminal = terminalOf(raw('t1'))
    const data: Record<Exclude<keyof typeof HC_NAMED_EVENTS, 'doc' | 'restarted'>, Record<string, unknown>> = {
      lost: { reason: 'exited', exit_code: 1, signal: null, finished_ms: null },
      keep: { keep: true },
      title: { title: 'build' },
      labels: { labels: { 'agency.role': 'worker' } },
      size: { cols: 100, rows: 30 },
      foreground: { pid: 42, name: 'vim', argv: ['vim'], cwd: '/tmp' },
    }
    let seq = 10
    for (const [type, body] of Object.entries(data)) {
      told.length = 0
      feed.table.set('t1', terminal)
      feed.onEvent({ type, terminal: 't1', data: body }, ++seq)
      expect(told, type).toEqual([['hc/event', type], [HC_NAMED_EVENTS[type as keyof typeof data], terminal, body]])
    }
    told.length = 0
    feed.table.set('t1', terminal)
    feed.onEvent({ type: 'restarted', terminal: 't1', data: raw('t1') as unknown as Record<string, unknown> }, ++seq)
    expect(told).toEqual([['hc/event', 'restarted'], ['hc/restarted', terminal]])
    told.length = 0
    feed.onEvent({ type: 'doc', machine: 'builder', data: { name: 'plan', version: 4 } }, ++seq)
    expect(told).toEqual([['hc/event', 'doc'], ['hc/doc', { name: 'plan', version: 4 }, 'builder']])
  })

  it('a terminal event about a terminal the stream never had is told only as hc/event; created stays feed.ts\'s', async () => {
    const { ctx, hc } = await service()
    const feed = feedOf(hc)
    const told: string[] = []
    for (const name of ['hc/event', 'hc/created', ...Object.values(HC_NAMED_EVENTS)]) {
      (ctx.on as (name: string, listener: () => void) => void)(name, () => { told.push(name) })
    }
    feed.onEvent({ type: 'keep', terminal: 'zz', data: { keep: false } }, 1)
    feed.onEvent({ type: 'created', terminal: 'zz', data: raw('zz') as unknown as Record<string, unknown> }, 2)
    expect(told).toEqual(['hc/event', 'hc/event'])
  })

  it('the named events are typed on Cordis Events by the declaration merge', async () => {
    const { ctx } = await service()
    const seen: boolean[] = []
    ctx.on('hc/keep', (terminal: HcTerminal, data: HcEventData['keep']) => { seen.push(data.keep && terminal.address === 't1') })
    ctx.on('hc/doc', (data: HcEventData['doc'], machine?: string) => { seen.push(data.version > 0 && machine === undefined) })
    ctx.emit('hc/keep', terminalOf(raw('t1')), { keep: true })
    ctx.emit('hc/doc', { name: 'plan', version: 1 })
    expect(seen).toEqual([true, true])
  })
})
