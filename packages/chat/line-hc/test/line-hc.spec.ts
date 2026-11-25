// LineHc against a scripted unix-socket core in a temp dir: the call rules (ids, timeouts, uncertain, never retried),
// the live-core guard, the pool, and the subscription (snapshot, events, missed, reconnect after a restart, watchdog).
import type { HcEventLike, HcTerminalLike } from '@factory-floor/chat-model/hc-port'
import { afterEach, describe, expect, it } from 'vitest'
import { LineHc, LineHcError, lineSplitter, refusal, timeoutFor, type LineHcOptions } from '../src/index.ts'
import { scriptedCore, until, type ScriptedCore } from './scripted-core.ts'

let core: ScriptedCore | undefined
let hc: LineHc | undefined
afterEach(async () => {
  hc?.close()
  hc = undefined
  await core?.close()
  core = undefined
})

const open = (c: ScriptedCore, more: Partial<LineHcOptions> = {}) =>
  (hc = new LineHc({ socket: c.path, env: { HC_SANDBOX_ROOT: c.dir }, backoffMs: [10, 40], ...more }))

async function rejection(promise: Promise<unknown>): Promise<LineHcError> {
  try {
    await promise
  } catch (error) {
    return error as LineHcError
  }
  throw new Error('expected a rejection')
}

describe('LineHc calls', () => {
  it('says hello with generation 1 and no framing, then matches the answer by id', async () => {
    core = await scriptedCore((m, conn) => conn.reply(m.id, { version: '0.1.22', echo: m.params }))
    const result = await open(core).call('server.status', { x: 1 })
    expect(result).toEqual({ version: '0.1.22', echo: { x: 1 } })
    const [hello, call] = core.requests
    expect(hello).toMatchObject({ jsonrpc: '2.0', method: 'hello', params: { generation: 1 } })
    expect(hello?.params).not.toHaveProperty('framed')
    expect(call).toMatchObject({ jsonrpc: '2.0', method: 'server.status', params: { x: 1 } })
    expect(typeof call?.id).toBe('number')
    expect(hc!.hello).toMatchObject({ generation: 1, version: '0.1.22' })
  })

  it('an error reply rejects with data.kind and hint, uncertain false, and the connection is reused', async () => {
    const kinds = ['not_found', 'blocked', 'status_mismatch', 'finished', 'unavailable']
    let n = 0
    core = await scriptedCore((m, conn) => conn.fail(m.id, kinds[n++ % kinds.length]!, 'no', 'read its screen first'))
    const client = open(core)
    for (const kind of kinds) {
      const error = await rejection(client.call('terminal.send', { terminal: 't1', text: 'x' }))
      expect(error).toBeInstanceOf(LineHcError)
      expect([error.kind, error.hint, error.uncertain, error.code]).toEqual([kind, 'read its screen first', false, -32000])
    }
    expect(core.conns).toHaveLength(1)
  })

  it('a timeout rejects uncertain, the request is written exactly once, and nothing retries it', async () => {
    core = await scriptedCore(() => {})
    const error = await rejection(open(core).call('terminal.send', { terminal: 't1', text: 'deploy' }, { timeoutMs: 80 }))
    expect([error.kind, error.uncertain]).toEqual(['timeout', true])
    await new Promise((resolve) => setTimeout(resolve, 200))
    expect(core.requests.filter((m) => m.method === 'terminal.send')).toHaveLength(1)
  })

  it('a connection closed after the request was written rejects uncertain', async () => {
    core = await scriptedCore((_m, conn) => conn.destroy())
    const error = await rejection(open(core).call('terminal.send', { terminal: 't1', text: 'x' }))
    expect([error.kind, error.uncertain]).toEqual(['closed', true])
    expect(core.requests.filter((m) => m.method === 'terminal.send')).toHaveLength(1)
  })

  it('no core at the socket: rejects before any write, uncertain false', async () => {
    core = await scriptedCore(() => {})
    await core.stop()
    const error = await rejection(open(core).call('terminal.send', { terminal: 't1', text: 'x' }))
    expect([error.kind, error.uncertain]).toEqual(['no_core', false])
    expect(core.requests).toEqual([])
  })

  it('a hello hc refuses fails the call before its request, uncertain false', async () => {
    core = await scriptedCore(() => {}, { hello: (m, conn) => conn.fail(m.id, 'unsupported_generation') })
    const error = await rejection(open(core).call('terminal.get', { terminal: 't1' }))
    expect([error.kind, error.uncertain]).toEqual(['unsupported_generation', false])
    expect(core.requests.map((m) => m.method)).toEqual(['hello'])
  })

  it('a slow call does not hold up another; idle connections are reused; the pool cap queues unwritten calls', async () => {
    core = await scriptedCore((m, conn) => {
      if (m.method === 'terminal.wait') setTimeout(() => conn.reply(m.id, 'slow'), 150)
      else conn.reply(m.id, m.method)
    })
    const client = open(core, { maxConnections: 2 })
    const order: string[] = []
    const slow = client.call('terminal.wait', {}).then((r) => order.push(String(r)))
    const fast = client.call('terminal.get', {}).then((r) => order.push(String(r)))
    await Promise.all([slow, fast])
    expect(order).toEqual(['terminal.get', 'slow'])
    expect(core.conns).toHaveLength(2)
    await client.call('server.status')
    expect(core.conns).toHaveLength(2)
    // two slow calls hold both connections: a third waits, unwritten, until one is free
    const both = [client.call('terminal.wait', {}), client.call('terminal.wait', {})]
    const third = client.call('terminal.list', {})
    await new Promise((resolve) => setTimeout(resolve, 50))
    expect(core.requests.filter((m) => m.method === 'terminal.list')).toHaveLength(0)
    expect(await third).toBe('terminal.list')
    await Promise.all(both)
    expect(core.conns).toHaveLength(2)
  })

  it('one answer split over two chunks and a notification plus an answer in one chunk both parse', async () => {
    core = await scriptedCore((m, conn) => {
      const line = JSON.stringify({ jsonrpc: '2.0', id: m.id, result: { text: 'héllo wörld' } })
      if (m.method === 'a') {
        const bytes = Buffer.from(`${line}\n`)
        conn.socket.write(bytes.subarray(0, 25))
        setTimeout(() => conn.socket.write(bytes.subarray(25)), 20)
      } else conn.raw(`${JSON.stringify({ jsonrpc: '2.0', method: 'heartbeat', params: { seq: 1 } })}\n${line}\n`)
    })
    const client = open(core)
    expect(await client.call('a')).toEqual({ text: 'héllo wörld' })
    expect(await client.call('b')).toEqual({ text: 'héllo wörld' })
  })

  it('an answer line over the size limit rejects uncertain', async () => {
    core = await scriptedCore((m, conn) => conn.reply(m.id, 'x'.repeat(5_000)))
    const error = await rejection(open(core, { lineMaxBytes: 1_000 }).call('terminal.read', { terminal: 't1' }))
    expect([error.kind, error.uncertain]).toEqual(['too_long', true])
  })

  it('timeouts: terminal.send 75 s, others 10 s, and hc\'s own wait timeout plus a margin when longer', () => {
    const defaults = { timeoutMs: 10_000, methodTimeouts: { 'terminal.send': 75_000 } }
    expect(timeoutFor('terminal.send', { text: 'x' }, defaults)).toBe(75_000)
    expect(timeoutFor('terminal.get', {}, defaults)).toBe(10_000)
    expect(timeoutFor('terminal.wait', { timeout: 30 }, defaults)).toBe(35_000)
    expect(timeoutFor('terminal.send', { wait: true, timeout: 120 }, defaults)).toBe(125_000)
    expect(timeoutFor('terminal.get', { timeout: 120 }, defaults)).toBe(10_000)
  })
})

describe('the live-core guard', () => {
  it('refuses without HC_SANDBOX_ROOT or FF_CHAT_ALLOW_LIVE=1, before any connect', async () => {
    core = await scriptedCore(() => {})
    let thrown: unknown
    try {
      new LineHc({ socket: core.path, env: {} })
    } catch (error) {
      thrown = error
    }
    expect(thrown).toBeInstanceOf(LineHcError)
    expect(thrown).toMatchObject({ kind: 'refused', uncertain: false })
    expect(core.conns).toHaveLength(0)
    expect(() => new LineHc({ socket: core!.path, env: { FF_CHAT_ALLOW_LIVE: '1' } }).close()).not.toThrow()
  })

  it('refuses live session names, the live runtime dir and a socket that is not an explicit absolute path', () => {
    const sandbox = { HC_SANDBOX_ROOT: '/tmp/x' }
    expect(refusal('/run/user/1000/herdr-core/default.sock', sandbox)).toMatch(/live NAS session/)
    expect(refusal('/tmp/s/kitty-hc.sock', sandbox)).toMatch(/live NAS session/)
    expect(refusal('herdr-core/sandbox.sock', sandbox)).toMatch(/absolute/)
    expect(refusal('/tmp/s/sandbox.sock', sandbox)).toBeNull()
    expect(refusal('/tmp/s/sandbox.sock', { HC_SANDBOX_ROOT: '' })).toMatch(/HC_SANDBOX_ROOT/)
    expect(refusal('/run/user/1000/herdr-core/default.sock', { FF_CHAT_ALLOW_LIVE: '1' })).toBeNull()
  })
})

describe('LineHc subscribe', () => {
  type Seen = { snapshots: [string[], number][]; events: HcEventLike[]; lost: string[] }
  const watch = (client: LineHc, params?: Record<string, unknown>) => {
    const seen: Seen = { snapshots: [], events: [], lost: [] }
    const stop = client.subscribe(
      {
        snapshot: (terminals: HcTerminalLike[], seq: number) => seen.snapshots.push([terminals.map((t) => t.address), seq]),
        event: (event) => seen.events.push(event),
        lost: (why) => seen.lost.push(why),
      },
      params ? { params } : {},
    )
    return { seen, stop }
  }
  const event = (seq: number, type = 'status', terminal = 't1') => ({ seq, type, terminal, data: {} })
  const t = (address: string) => ({ address, cwd: '/', argv: [], state: 'live', labels: {} })

  it('delivers the snapshot then the events in order, on a connection of its own, dropping seqs the snapshot covers', async () => {
    core = await scriptedCore((m, conn) => {
      if (m.method !== 'events.subscribe') return conn.reply(m.id, 'ok')
      conn.raw(`${JSON.stringify({ jsonrpc: '2.0', id: m.id, result: { seq: 5, terminals: [t('t1')] } })}\n${JSON.stringify({ jsonrpc: '2.0', method: 'event', params: event(5) })}\n`)
      conn.notify('event', event(6))
      conn.notify('heartbeat', { seq: 6 })
      conn.notify('event', event(7, 'turn'))
    })
    const client = open(core)
    const { seen } = watch(client, { labels: { 'ff.floor': '1' } })
    await until(() => seen.events.length === 2)
    expect(seen.snapshots).toEqual([[['t1'], 5]])
    expect(seen.events.map((e) => [e.seq, e.type])).toEqual([[6, 'status'], [7, 'turn']])
    expect(core.requests.find((m) => m.method === 'events.subscribe')?.params).toEqual({ labels: { 'ff.floor': '1' } })
    await client.call('server.status')
    expect(core.conns).toHaveLength(2)
  })

  it('a missed notification is a new snapshot; later events follow it', async () => {
    core = await scriptedCore((m, conn) => {
      conn.reply(m.id, { seq: 1, terminals: [t('t1')] })
      conn.notify('event', event(2))
      conn.notify('missed', { seq: 57, terminals: [t('t1'), t('t2')] })
      conn.notify('event', event(50))
      conn.notify('event', event(58))
    })
    const { seen } = watch(open(core))
    await until(() => seen.events.length === 2)
    expect(seen.snapshots).toEqual([[['t1'], 1], [['t1', 't2'], 57]])
    expect(seen.events.map((e) => e.seq)).toEqual([2, 58])
    expect(seen.lost).toEqual([])
  })

  it('after the core restarts (seq back at 0) it reconnects with backoff and a new snapshot replaces the old state', async () => {
    let generation = 0
    core = await scriptedCore((m, conn) => {
      generation++
      if (generation === 1) {
        conn.reply(m.id, { seq: 40, terminals: [t('t1')] })
        conn.notify('event', event(41))
      } else {
        conn.reply(m.id, { seq: 0, terminals: [t('t3')] })
        conn.notify('event', event(1, 'created', 't4'))
      }
    })
    const { seen } = watch(open(core))
    await until(() => seen.events.length === 1)
    await core.restart()
    await until(() => seen.events.length === 2)
    expect(seen.lost).toHaveLength(1)
    expect(seen.snapshots).toEqual([[['t1'], 40], [['t3'], 0]])
    expect(seen.events.map((e) => [e.seq, e.terminal])).toEqual([[41, 't1'], [1, 't4']])
  })

  it('a line that is not JSON, or silence past the watchdog, resubscribes', async () => {
    let n = 0
    core = await scriptedCore((m, conn) => {
      n++
      conn.reply(m.id, { seq: n, terminals: [] })
      if (n === 1) conn.raw('this is not json\n')
      // n === 2: stays silent until the watchdog fires
    })
    const { seen } = watch(open(core, { watchdogMs: 150 }))
    await until(() => seen.snapshots.length === 3)
    expect(seen.lost[0]).toMatch(/not JSON/)
    expect(seen.lost[1]).toMatch(/nothing heard/)
  })

  it('while no core answers it keeps retrying with backoff; unsubscribing stops it and closes the socket', async () => {
    core = await scriptedCore((m, conn) => conn.reply(m.id, { seq: 0, terminals: [] }))
    await core.stop()
    const { seen, stop } = watch(open(core))
    await until(() => seen.lost.length >= 3)
    expect(seen.lost[0]).toMatch(/no_core|ENOENT|ECONNREFUSED/)
    await core.restart()
    await until(() => seen.snapshots.length === 1)
    stop()
    const conns = core.conns.length
    await until(() => core!.conns.every((c) => c.socket.destroyed || c.socket.readyState !== 'open'))
    await new Promise((resolve) => setTimeout(resolve, 100))
    expect(core.conns).toHaveLength(conns)
    expect(seen.snapshots).toHaveLength(1)
  })
})

describe('lineSplitter', () => {
  it('keeps a multibyte character split across chunks whole, skips blank lines and stops on an oversize line', () => {
    const lines: string[] = []
    let over = 0
    const feed = lineSplitter(16, (line) => lines.push(line), () => over++)
    const bytes = Buffer.from('ü1\n\n')
    feed(bytes.subarray(0, 1))
    feed(bytes.subarray(1))
    feed(Buffer.from('a\nb'))
    feed(Buffer.from('c\n'))
    feed(Buffer.from('x'.repeat(20)))
    feed(Buffer.from('\nlater\n'))
    expect(lines).toEqual(['ü1', 'a', 'bc'])
    expect(over).toBe(1)
  })
})
