// HcFeed against a scripted stand-in for HcConnection that followEvents drives (open, hello, close): what the floor
// is told of the one shared stream (hc/* changes), the connection state across gaps and core restarts, the gate on an
// incompatible core, waiting with no core, and the HcLike-shaped consumers.
import { type ChannelHandlers, HcError, type HelloInfo } from '@factory-floor/hc-client'
import { afterEach, describe, expect, it } from 'vitest'
import { HC_SERVICE_USES, HcFeed, type HcFeedChanges, type HcFeedHandlers } from '../src/feed.ts'
import type { HcTerminal } from '../src/port.ts'

const raw = (address: string, extra: Record<string, unknown> = {}) => ({ address, argv: ['sh'], cwd: '/tmp', state: 'live', labels: {}, cols: 80, rows: 24, created_ms: 1, screen: 'exact', ...extra })

class ScriptedCore {
  /** what the next subscribe finds: a core (its hello and terminals), or no core at all */
  core: { hello: HelloInfo; seq: number; terminals: Record<string, unknown>[] } | null
  stream: ChannelHandlers | null = null
  opens = 0
  closes = 0
  /** while set, a subscribe waits for it before hc answers */
  hold: Promise<void> | null = null
  constructor(id = 'core-1', version = '0.1.22') {
    this.core = { hello: hello(id, version), seq: 0, terminals: [] }
  }
  readonly connection = {
    open: async (_method: string, _params: unknown, handlers: ChannelHandlers) => {
      this.opens++
      if (this.hold) await this.hold
      if (!this.core) throw new HcError('no_core', 'nothing listens at /tmp/x.sock')
      this.stream = handlers
      return { result: { seq: this.core.seq, terminals: this.core.terminals, channel: 1 }, channel: { close: async () => {} } }
    },
    hello: async () => {
      if (!this.core) throw new HcError('no_core', 'nothing listens')
      return this.core.hello
    },
    close: () => {
      this.closes++
    },
  }
  event(seq: number, type: string, terminal: string | undefined, data: Record<string, unknown> = {}) {
    this.stream!.onData(new TextEncoder().encode(`${JSON.stringify({ jsonrpc: '2.0', method: 'event', params: { seq, type, ...(terminal ? { terminal } : {}), data } })}\n`))
  }
  /** the line ends: the stream closes */
  drop() {
    const stream = this.stream
    this.stream = null
    stream?.onClose({ reason: 'connection_lost' })
  }
}

function hello(id: string, version: string): HelloInfo {
  return { version, core: { id, name: 'nas' }, methods: [...HC_SERVICE_USES], features: ['framed', 'events', 'status'] }
}

type Told = { [K in keyof HcFeedChanges]: [K, ...HcFeedChanges[K]] }[keyof HcFeedChanges]

const feeds: HcFeed[] = []
afterEach(() => {
  for (const feed of feeds.splice(0)) feed.stop()
})

function feedOn(core: ScriptedCore, extra: { recheckMs?: number } = {}) {
  const told: Told[] = []
  const logged: string[] = []
  const log = (level: string) => (format: string, ...args: unknown[]) => logged.push(`${level} ${format} ${args.join(' ')}`)
  const feed = new HcFeed(core.connection as unknown as ConstructorParameters<typeof HcFeed>[0], {
    endpoint: '/tmp/x.sock',
    emit: (name, ...args) => told.push([name, ...args] as unknown as Told),
    log: { info: log('info'), warn: log('warn'), error: log('error') },
    backoffMs: { min: 1, max: 4 },
    ...extra,
  })
  feeds.push(feed)
  feed.start()
  return { feed, told, logged, names: () => told.map((t) => t[0]) }
}

async function until(label: string, check: () => boolean, ms = 2_000): Promise<void> {
  const deadline = Date.now() + ms
  while (!check()) {
    if (Date.now() > deadline) throw new Error(`no ${label} within ${ms}ms`)
    await new Promise((wake) => setTimeout(wake, 2))
  }
}

describe('HcFeed', () => {
  it('tells the first snapshot as connected then missed (why start), then each event with the terminal after it', async () => {
    const core = new ScriptedCore()
    core.core!.terminals = [raw('t1', { turn: 2 })]
    core.core!.seq = 4
    const { feed, told, names } = feedOn(core)
    await until('the snapshot', () => feed.state.connected)
    expect(told[0]).toEqual(['connection', expect.objectContaining({ connected: true, coreChanged: false, why: null, core: { id: 'core-1', name: 'nas', version: '0.1.22' }, endpoint: '/tmp/x.sock' })])
    expect(told[1]).toEqual(['missed', expect.objectContaining({ why: 'start', seq: 4, coreChanged: false, terminals: [expect.objectContaining({ address: 't1', turn: 2 })] })])

    core.event(5, 'created', 't2', raw('t2'))
    core.event(6, 'status', 't2', { status: { state: 'working', app: 'fake' }, records: {}, reported: true })
    core.event(7, 'status', 't2', { status: { state: 'done', app: 'fake' }, records: {}, reported: true })
    core.event(8, 'turn', 't2', { turn: 1, state: 'done' })
    core.event(9, 'status', 't2', { status: null, records: {}, reported: true })
    core.event(10, 'finished', 't2', { reason: 'exited', exit_code: 0, signal: null, finished_ms: 9 })
    core.event(11, 'removed', 't2')
    // a spawn_failed run: removed with no created before it
    core.event(12, 'removed', 't3')
    expect(names().slice(2)).toEqual(['event', 'created', 'event', 'status', 'event', 'status', 'event', 'turn', 'event', 'status', 'event', 'finished', 'event', 'removed', 'event'])
    const status = told.filter((t) => t[0] === 'status')
    expect(status[0]![1]).toMatchObject({ address: 't2', status: { state: 'working' }, reported: true })
    expect(told.find((t) => t[0] === 'turn')![1]).toMatchObject({ address: 't2', turn: 1, status: { state: 'done' } })
    expect(told.find((t) => t[0] === 'finished')).toEqual(['finished', expect.objectContaining({ address: 't2', state: 'finished', exit_code: 0 }), { reason: 'exited', exit_code: 0, signal: null, finished_ms: 9 }])
    expect(told.find((t) => t[0] === 'removed')).toEqual(['removed', 't2', expect.objectContaining({ address: 't2', state: 'finished' })])
    expect(feed.terminals().map((t) => t.address)).toEqual(['t1'])
    expect(told.at(-1)).toEqual(['event', expect.objectContaining({ type: 'removed', seq: 12, terminal: 't3' }), undefined])
  })

  it('goes not connected on a gap, follows again, and says when the core is a new one', async () => {
    const core = new ScriptedCore('core-1')
    core.core!.terminals = [raw('t1')]
    const { feed, told } = feedOn(core)
    await until('the snapshot', () => feed.state.connected)
    core.core = { hello: hello('core-2', '0.1.22'), seq: 0, terminals: [] }
    core.drop()
    expect(feed.state).toMatchObject({ connected: false, why: 'resync', core: { id: 'core-1' } })
    await until('the new core', () => feed.state.connected)
    const connections = told.filter((t) => t[0] === 'connection').map((t) => t[1])
    expect(connections).toEqual([
      expect.objectContaining({ connected: true, coreChanged: false }),
      expect.objectContaining({ connected: false, why: 'resync' }),
      expect.objectContaining({ connected: true, coreChanged: true, core: { id: 'core-2', name: 'nas', version: '0.1.22' } }),
    ])
    expect(told.filter((t) => t[0] === 'missed').map((t) => t[1])).toEqual([
      expect.objectContaining({ why: 'start', coreChanged: false }),
      expect.objectContaining({ why: 'resync', coreChanged: true, seq: 0, terminals: [] }),
    ])
    expect(feed.terminals()).toEqual([])
  })

  it('waits with no core, telling not-connected once, and follows the core once one is up', async () => {
    const core = new ScriptedCore()
    const up = core.core
    core.core = null
    const { feed, told, logged } = feedOn(core)
    await until('a few retries', () => core.opens >= 4)
    expect(feed.state).toMatchObject({ connected: false, why: 'no_core', core: null })
    expect(told).toEqual([['connection', expect.objectContaining({ connected: false, why: 'no_core' })]])
    expect(logged.filter((l) => l.startsWith('warn'))).toHaveLength(1)
    core.core = up
    await until('the core', () => feed.state.connected)
    expect(told.map((t) => t[0])).toEqual(['connection', 'connection', 'missed'])
  })

  it('refuses an incompatible core: not connected, every port call gated, the line closed, looked at again later', async () => {
    const core = new ScriptedCore('old', '0.1.21')
    const { feed, told, logged } = feedOn(core, { recheckMs: 20 })
    await until('the refusal', () => feed.state.why?.startsWith('incompatible') === true)
    expect(feed.state).toMatchObject({ connected: false, core: { id: 'old', version: '0.1.21' } })
    expect(feed.state.why).toContain('older than 0.1.22')
    expect(feed.gate()).toMatchObject({ kind: 'incompatible' })
    expect(core.closes).toBe(1)
    expect(told.map((t) => t[0])).toEqual(['connection'])
    expect(logged.some((l) => l.startsWith('error refusing hc'))).toBe(true)
    core.core = { hello: hello('new', '0.1.22'), seq: 0, terminals: [] }
    await until('the new core', () => feed.state.connected)
    expect(feed.gate()).toBeUndefined()
    expect(feed.state).toMatchObject({ coreChanged: true, core: { id: 'new' } })
  })

  it('keeps refusing calls while it looks at a refused core again, until a compatible snapshot is in', async () => {
    const core = new ScriptedCore('old', '0.1.21')
    const { feed } = feedOn(core, { recheckMs: 20 })
    await until('the refusal', () => feed.gate() !== undefined)
    const opens = core.opens
    const answer = Promise.withResolvers<void>()
    core.hold = answer.promise
    await until('the second look', () => core.opens > opens)
    expect(feed.gate()).toMatchObject({ kind: 'incompatible' })
    core.core = { hello: hello('new', '0.1.22'), seq: 0, terminals: [] }
    core.hold = null
    answer.resolve()
    await until('the compatible core', () => feed.state.connected)
    expect(feed.gate()).toBeUndefined()
  })

  it('tells a missed that brings its own snapshot as hc/missed why missed, and stays connected', async () => {
    const core = new ScriptedCore()
    core.core!.terminals = [raw('t1')]
    const { feed, told } = feedOn(core)
    await until('the snapshot', () => feed.state.connected)
    core.stream!.onData(new TextEncoder().encode(`${JSON.stringify({ jsonrpc: '2.0', method: 'missed', params: { seq: 9, terminals: [raw('t2')] } })}\n`))
    expect(told.filter((t) => t[0] === 'missed').map((t) => t[1])).toEqual([
      expect.objectContaining({ why: 'start' }),
      expect.objectContaining({ why: 'missed', seq: 9, coreChanged: false, terminals: [expect.objectContaining({ address: 't2' })] }),
    ])
    expect(told.filter((t) => t[0] === 'connection')).toHaveLength(1)
    expect(feed.terminals().map((t) => t.address)).toEqual(['t2'])
  })

  it('hands each consumer a snapshot, then events, lost on a gap and a fresh snapshot after; a throwing one hurts nobody', async () => {
    const core = new ScriptedCore()
    core.core!.terminals = [raw('t1')]
    core.core!.seq = 3
    const { feed } = feedOn(core)
    await until('the snapshot', () => feed.state.connected)
    const seen: string[] = []
    const handlers: HcFeedHandlers = {
      snapshot: (terminals: HcTerminal[], seq) => seen.push(`snapshot ${seq} ${terminals.map((t) => t.address).join(',')}`),
      event: (event) => seen.push(`event ${event.seq} ${event.type}`),
      lost: (why) => seen.push(`lost ${why}`),
    }
    const broken = feed.subscribe({ snapshot: () => { throw new Error('consumer bug') }, event: () => { throw new Error('consumer bug') } })
    const unsubscribe = feed.subscribe(handlers)
    expect(seen).toEqual([])
    await Promise.resolve()
    core.event(4, 'created', 't2', raw('t2'))
    core.drop()
    await until('the fresh snapshot', () => seen.length >= 4)
    expect(seen).toEqual(['snapshot 3 t1', 'event 4 created', 'lost resync', 'snapshot 3 t1'])
    unsubscribe()
    broken()
    core.event(1, 'removed', 't1')
    expect(seen).toHaveLength(4)
  })
})
