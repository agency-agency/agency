// Derived from devswha/ovis@741a7f1d (MIT), server/herdr-core/connection.test.ts
// Changed: vitest; the S1 §12 probe cases (early frames, timeout kills only a silent line, abandoned channel CLOSE) as specs, plus uncertain outcomes, $/cancelRequest, per-method timeouts and the event-channel bonus credit.
import { describe, expect, it, vi } from 'vitest'
import {
  encodeFrame,
  EVENT_BONUS_CREDIT,
  FRAME_CLOSE,
  FRAME_CREDIT,
  FRAME_DATA,
  type Frame,
  HcConnection,
  makeFrameReader,
  methodTimeoutMs,
  parseHello,
} from '../src/connection.ts'
import { HcError, HcReplyError } from '../src/errors.ts'
import { FakeCore, HELLO_RESULT, tick } from './fake-core.ts'

function connection(options: ConstructorParameters<typeof HcConnection>[1] = {}) {
  const core = new FakeCore()
  let spawned = 0
  const hc = new HcConnection(() => {
    spawned++
    return core.transport()
  }, options)
  return { core, hc, spawned: () => spawned }
}

const creditOf = (frame: Frame) => new DataView(frame.payload.buffer, frame.payload.byteOffset, 4).getUint32(0, true)

describe('frame codec', () => {
  it('encodes the 9-byte header and reads frames split across chunks at any byte', () => {
    const frames = [encodeFrame(0, FRAME_DATA, '{"a":1}'), encodeFrame(7, FRAME_CREDIT, new Uint8Array([1, 0, 0, 0])), encodeFrame(3, FRAME_CLOSE, '')]
    const all = new Uint8Array(frames.reduce((n, f) => n + f.length, 0))
    let at = 0
    for (const f of frames) {
      all.set(f, at)
      at += f.length
    }
    expect([...all.subarray(0, 9)]).toEqual([0, 0, 0, 0, 0, 7, 0, 0, 0])
    for (let cut = 1; cut < all.length; cut++) {
      const got: Frame[] = []
      const read = makeFrameReader((f) => got.push(f), () => {})
      read(all.slice(0, cut))
      read(all.slice(cut))
      expect(got.map((f) => [f.channel, f.kind, new TextDecoder().decode(f.payload)])).toEqual([[0, 0, '{"a":1}'], [7, 1, '\x01\x00\x00\x00'], [3, 2, '']])
    }
  })

  it('stops at a length past hc\'s 16 MiB ceiling and says so once', () => {
    const header = new Uint8Array(9)
    new DataView(header.buffer).setUint32(5, 16 * 1024 * 1024 + 1, true)
    const invalid: string[] = []
    const got: Frame[] = []
    const read = makeFrameReader((f) => got.push(f), (why) => invalid.push(why))
    read(header)
    read(encodeFrame(0, FRAME_DATA, 'x'))
    expect(invalid).toHaveLength(1)
    expect(got).toEqual([])
  })
})

describe('parseHello', () => {
  it('takes a generation 1 framed hello and refuses anything else', () => {
    expect(parseHello(JSON.stringify({ result: HELLO_RESULT }))).toEqual({ version: '0.1.22', core: { id: 'c0ffee', name: 'fake' }, methods: HELLO_RESULT.methods, features: HELLO_RESULT.features })
    expect(parseHello(JSON.stringify({ result: { ...HELLO_RESULT, generation: 2 } }))).toMatch(/generation 2/)
    expect(parseHello(JSON.stringify({ result: { ...HELLO_RESULT, framed: false } }))).toMatch(/framed/)
    expect(parseHello(JSON.stringify({ error: { message: 'no' } }))).toMatch(/refused hello: no/)
    expect(parseHello('nope')).toMatch(/not JSON/)
  })
})

describe('HcConnection', () => {
  it('sends a generation 1 framed hello and answers a call by id', async () => {
    const { core, hc } = connection()
    const listed = hc.call('terminal.list', {})
    await core.until(() => core.hello !== null)
    expect(core.hello).toMatchObject({ id: 0, method: 'hello', params: { generation: 1, framed: true } })
    core.sendHello()
    const request = await core.request('terminal.list')
    core.reply(request.id!, { terminals: [], hidden_finished: 0, machines: [] })
    expect(await listed).toEqual({ terminals: [], hidden_finished: 0, machines: [] })
  })

  it('delivers a stream frame that came before the call\'s answer, after it', async () => {
    const { core, hc } = connection()
    core.sendHello()
    const data: string[] = []
    const opened = hc.open('events.subscribe', {}, { onData: (p) => data.push(new TextDecoder().decode(p)), onClose: () => {} })
    const request = await core.request('events.subscribe')
    core.line(1, { jsonrpc: '2.0', method: 'event', params: { seq: 1, type: 'created', terminal: 't1' } })
    core.reply(request.id!, { channel: 1, seq: 0, terminals: [] })
    const { result } = await opened
    expect(result.seq).toBe(0)
    expect(data).toHaveLength(1)
    expect(JSON.parse(data[0]!)).toMatchObject({ params: { seq: 1, type: 'created' } })
  })

  it('credits an event channel 1 MiB up front, and each data frame back; manual credit sends neither', async () => {
    const { core, hc } = connection()
    core.sendHello()
    const opened = hc.open('events.subscribe', {}, { onData: () => {}, onClose: () => {} })
    core.reply((await core.request('events.subscribe')).id!, { channel: 1, seq: 0, terminals: [] })
    await opened
    await core.until(() => core.frames.some((f) => f.channel === 1 && f.kind === FRAME_CREDIT))
    expect(creditOf(core.frames.find((f) => f.channel === 1 && f.kind === FRAME_CREDIT)!)).toBe(EVENT_BONUS_CREDIT)
    core.line(1, { method: 'heartbeat', params: { seq: 0 } })
    await core.until(() => core.frames.filter((f) => f.channel === 1 && f.kind === FRAME_CREDIT).length === 2)

    const manual = hc.open('events.subscribe', {}, { onData: () => {}, onClose: () => {}, credit: 'manual' })
    core.reply((await core.request('events.subscribe', 1)).id!, { channel: 2, seq: 0, terminals: [] })
    await manual
    core.line(2, { method: 'heartbeat', params: { seq: 0 } })
    await tick(20)
    expect(core.frames.filter((f) => f.channel === 2 && f.kind === FRAME_CREDIT)).toEqual([])
  })

  it('a timed-out call on a line heard since only rejects; on a silent line it ends the line', async () => {
    const { core, hc, spawned } = connection({ timeoutMs: 60 })
    core.sendHello()
    const slow = hc.call('server.status', {})
    await core.request('server.status')
    // something else arrives on the line after the call was sent: the line is alive
    setTimeout(() => core.line(9, { method: 'heartbeat' }), 10)
    await expect(slow).rejects.toMatchObject({ kind: 'timeout', uncertain: true })
    expect(core.ended).toBe(false)
    expect(spawned()).toBe(1)

    const silent = hc.call('server.status', {})
    await expect(silent).rejects.toMatchObject({ kind: 'timeout', uncertain: true })
    expect(core.ended).toBe(true)
    // the next call connects again
    void hc.call('server.status', {}).catch(() => {})
    expect(spawned()).toBe(2)
    hc.close()
  })

  it('tells hc to end a channel whose call gave up waiting', async () => {
    const { core, hc } = connection({ timeoutMs: 50 })
    core.sendHello()
    const opened = hc.open('terminal.attach', { terminal: 't1', cols: 80, rows: 24 }, { onData: () => {}, onClose: () => {} })
    const request = await core.request('terminal.attach')
    setTimeout(() => core.line(9, { method: 'heartbeat' }), 10)
    await expect(opened).rejects.toMatchObject({ kind: 'timeout' })
    core.reply(request.id!, { channel: 4, terminal: {}, automatic_input: false, resize_notifications: false })
    await core.until(() => core.frames.some((f) => f.channel === 4 && f.kind === FRAME_CLOSE))
  })

  it('a reply error is an HcReplyError with hc\'s kind, hint and code, never uncertain', async () => {
    const { core, hc } = connection()
    core.sendHello()
    const send = hc.call('terminal.send', { terminal: 't1', text: 'x', if: 'idle' })
    core.error((await core.request('terminal.send')).id!, 'blocked', 't1 is blocked (question)', { hint: 'read its screen first' })
    const error = await send.catch((e: unknown) => e)
    expect(error).toBeInstanceOf(HcReplyError)
    expect(error).toMatchObject({ kind: 'blocked', uncertain: false, hint: 'read its screen first', code: -32000, message: 't1 is blocked (question)' })
  })

  it('a line that ends fails a sent call as uncertain and an unsent one as certain', async () => {
    const { core, hc } = connection()
    const before = hc.call('server.status', {})
    await core.until(() => core.hello !== null)
    core.end()
    await expect(before).rejects.toMatchObject({ kind: 'closed', uncertain: false })

    const again = connection()
    again.core.sendHello()
    const sent = again.hc.call('terminal.run', { argv: ['sh'] })
    await again.core.request('terminal.run')
    again.core.end()
    await expect(sent).rejects.toMatchObject({ kind: 'closed', uncertain: true })
  })

  it('a transport that knows why it failed names it: no_core', async () => {
    const { core, hc } = connection()
    core.failure = new HcError('no_core', 'no herdr-core listens at /x.sock (ENOENT)')
    const call = hc.call('server.status', {})
    const hello = hc.hello()
    core.end()
    await expect(call).rejects.toMatchObject({ kind: 'no_core', uncertain: false })
    await expect(hello).rejects.toMatchObject({ kind: 'no_core' })
  })

  it('an abort after the send writes $/cancelRequest for that id and rejects as uncertain', async () => {
    const { core, hc } = connection()
    core.sendHello()
    const abort = new AbortController()
    const send = hc.call('terminal.send', { terminal: 't1', text: 'hello' }, { signal: abort.signal })
    const request = await core.request('terminal.send')
    abort.abort()
    await expect(send).rejects.toMatchObject({ kind: 'aborted', uncertain: true })
    const cancel = await core.request('$/cancelRequest')
    expect(cancel).toMatchObject({ params: { id: request.id } })
    expect(cancel.id).toBeUndefined()
    // a late answer is dropped
    core.reply(request.id!, { turn: 1 })
    await tick(5)
    await expect(hc.call('terminal.list', {}, { signal: AbortSignal.abort() })).rejects.toMatchObject({ kind: 'aborted', uncertain: false })
  })

  it('a channel handler that throws is handed to onHandlerError and the line stays up', async () => {
    const errors: unknown[] = []
    const { core, hc, spawned } = connection({ onHandlerError: (error) => errors.push(error) })
    core.sendHello()
    const reasons: unknown[] = []
    const opened = hc.open('events.subscribe', {}, { onData: () => { throw new Error('consumer bug') }, onClose: (r) => { reasons.push(r); throw new Error('close bug') } })
    core.reply((await core.request('events.subscribe')).id!, { channel: 1, seq: 0, terminals: [] })
    await opened
    core.line(1, { jsonrpc: '2.0', method: 'event', params: { seq: 1 } })
    core.frame(1, FRAME_CLOSE, '')
    await tick(5)
    expect(errors.map((e) => (e as Error).message)).toEqual(['consumer bug', 'close bug'])
    expect(reasons).toHaveLength(1)
    // the same line still answers a call
    const call = hc.call('terminal.list', {})
    core.reply((await core.request('terminal.list')).id!, { terminals: [] })
    await expect(call).resolves.toBeDefined()
    expect(spawned()).toBe(1)
  })

  it('without onHandlerError, a throwing channel handler is rethrown from a microtask, not swallowed, and the line stays up', async () => {
    const { core, hc, spawned } = connection()
    core.sendHello()
    const opened = hc.open('events.subscribe', {}, { onData: () => { throw new Error('consumer bug') }, onClose: () => {} })
    core.reply((await core.request('events.subscribe')).id!, { channel: 1, seq: 0, terminals: [] })
    await opened
    // every microtask still runs; a throw from one is kept here instead of failing the run as an uncaught error
    const rethrown: unknown[] = []
    const queue = globalThis.queueMicrotask
    const spy = vi.spyOn(globalThis, 'queueMicrotask').mockImplementation((callback) => queue(() => {
      try { callback() } catch (error) { rethrown.push(error) }
    }))
    try {
      core.line(1, { jsonrpc: '2.0', method: 'event', params: { seq: 1 } })
      await tick(5)
    } finally {
      spy.mockRestore()
    }
    expect(rethrown.map((e) => (e as Error).message)).toEqual(['consumer bug'])
    const call = hc.call('terminal.list', {})
    core.reply((await core.request('terminal.list')).id!, { terminals: [] })
    await expect(call).resolves.toBeDefined()
    expect(spawned()).toBe(1)
  })

  it('close() ends every channel with connection_lost', async () => {
    const { core, hc } = connection()
    core.sendHello()
    const reasons: unknown[] = []
    const opened = hc.open('terminal.attach', { terminal: 't1', cols: 80, rows: 24 }, { onData: () => {}, onClose: (r) => reasons.push(r) })
    core.reply((await core.request('terminal.attach')).id!, { channel: 2, terminal: {}, automatic_input: true, resize_notifications: false })
    const { channel } = await opened
    expect(channel.automaticInput).toBe(true)
    hc.close()
    expect(reasons).toEqual([{ reason: 'connection_lost' }])
  })
})

describe('methodTimeoutMs', () => {
  it('gives the waits and draft-holding calls their own time, and everything else the default', () => {
    expect(methodTimeoutMs('terminal.list', {})).toBe(10_000)
    expect(methodTimeoutMs('terminal.wait', {})).toBe(180_000 + 30_000 + 5_000)
    expect(methodTimeoutMs('terminal.wait', { timeout: 20 }, 10_000, { machineTimeoutMs: 10_000 })).toBe(35_000)
    expect(methodTimeoutMs('terminal.send', { terminal: 't1', text: 'x' })).toBe(70_000)
    expect(methodTimeoutMs('terminal.send', { terminal: 't1', text: 'x', wait: true, timeout: 30 })).toBe(65_000)
    expect(methodTimeoutMs('terminal.run', { argv: ['claude'] })).toBe(70_000)
    expect(methodTimeoutMs('machine.exec', { argv: ['true'], timeout: 5 })).toBe(40_000)
    expect(methodTimeoutMs('terminal.interrupt', { terminal: 't1' })).toBe(15_000)
  })
})
