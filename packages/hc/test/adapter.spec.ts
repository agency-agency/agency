// createHcPort against a scripted stand-in for HcConnection: what each port method asks hc, how hc's records become
// the port's, how hc-client errors become the port's typed errors, and how the port's own subscribe reads a stream.
import { type ChannelHandlers, HcError, HcReplyError, type HelloInfo } from '@factory-floor/hc-client'
import { describe, expect, it } from 'vitest'
import { createHcPort, type HcCaller, portError } from '../src/adapter.ts'
import { HcBlocked, HcNoCore, HcNotFound, HcPortError, type HcStreamItem, HcUncertain, HcUnavailable } from '../src/port.ts'

const HELLO: HelloInfo = { version: '0.1.22', core: { id: 'c1', name: 'nas' }, methods: ['hello'], features: ['framed'], keeps_running_after_logout: true }

/** A bare Terminal as hc may send it: optional fields left out. */
const RAW = { address: 't1', argv: ['sh'], cwd: '/tmp', state: 'live', labels: { 'floor.id': 'm1' }, cols: 80, rows: 24, created_ms: 1, screen: 'exact' }

interface Scripted {
  calls: { method: string; params: Record<string, unknown> | undefined }[]
  answer: (method: string, params: Record<string, unknown> | undefined) => unknown
  stream?: { handlers: ChannelHandlers; closed: number }
}

function scripted(answer: Scripted['answer']): { connection: HcCaller; script: Scripted } {
  const script: Scripted = { calls: [], answer }
  const connection = {
    call: async (method: string, params?: Record<string, unknown>) => {
      script.calls.push({ method, params })
      const value = script.answer(method, params)
      if (value instanceof Error) throw value
      return value
    },
    hello: async () => HELLO,
    open: async (method: string, params: Record<string, unknown>, handlers: ChannelHandlers) => {
      script.calls.push({ method, params })
      const stream = { handlers, closed: 0 }
      script.stream = stream
      return { result: script.answer(method, params), channel: { close: async () => { stream.closed++ } } }
    },
  } as unknown as HcCaller
  return { connection, script }
}

const line = (message: unknown) => new TextEncoder().encode(`${JSON.stringify(message)}\n`)
const tick = () => new Promise((resolve) => setImmediate(resolve))

describe('createHcPort calls', () => {
  it('runs detached with the port caller and gives the record with its empty fields filled', async () => {
    const { connection, script } = scripted(() => RAW)
    const port = createHcPort(connection, { caller: 'floor:m1' })
    const t = await port.run({ argv: ['sh'], cwd: '/tmp', env: { A: '1' }, labels: { 'floor.id': 'm1' }, name: 'fl-x-a1', outlive_parent: true, no_parent: true, no_notify: true })
    expect(script.calls[0]).toEqual({
      method: 'terminal.run',
      params: { argv: ['sh'], cwd: '/tmp', env: { A: '1' }, labels: { 'floor.id': 'm1' }, name: 'fl-x-a1', outlive_parent: true, no_parent: true, no_notify: true, caller: 'floor:m1' },
    })
    expect(t).toMatchObject({ address: 't1', state: 'live', exit_code: null, signal: null, status: null, status_ms: null, turn: 0, reported: false })
  })

  it('gives the port shapes for list, read, rm, label, send, wait, kill and templates', async () => {
    const { connection, script } = scripted((method) => ({
      'terminal.list': { terminals: [RAW], hidden_finished: 0, machines: [] },
      'terminal.read': { text: 'hello', complete: true, how: 'history' },
      'terminal.rm': { removed: 't1' },
      'terminal.label': { ...RAW, labels: { a: 'b' } },
      'terminal.send': { turn: 3 },
      'terminal.wait': { terminal: 't1', ended: false, reason: 'timeout', turn: 3, children: [] },
      'terminal.kill': { ...RAW, state: 'finished', reason: 'killed', signal: 1 },
      'templates.list': { templates: [{ name: 'claude', description: 'd', command: 'claude' }] },
    })[method])
    const port = createHcPort(connection)
    expect(await port.list({ labels: { 'floor.id': 'm1' } })).toHaveLength(1)
    expect(await port.read('t1', 10)).toBe('hello')
    expect(await port.rm('t1')).toBeUndefined()
    expect(await port.label('t1', { a: 'b' })).toBeUndefined()
    // `started` is null, never false, for a program that never reported (measured on 0.1.22)
    expect(await port.send('t1', 'hi', { if: 'idle' })).toEqual({ turn: 3, started: null, status: null })
    expect(await port.wait('t1', 5)).toEqual({ terminal: 't1', ended: false, reason: 'timeout', status: null, exit_code: null, signal: null, turn: 3 })
    expect(await port.kill('t1')).toMatchObject({ state: 'finished', reason: 'killed', signal: 1 })
    expect(await port.templates()).toEqual([{ name: 'claude', description: 'd', command: 'claude', error: null }])
    expect(script.calls.find((c) => c.method === 'terminal.send')!.params).toEqual({ terminal: 't1', text: 'hi', if: 'idle' })
    expect(script.calls.find((c) => c.method === 'terminal.wait')!.params).toEqual({ terminal: 't1', timeout: 5 })
  })

  it('says hello with the generation and whether the core outlives a logout', async () => {
    const port = createHcPort(scripted(() => null).connection)
    expect(await port.hello()).toEqual({ core: { id: 'c1', name: 'nas' }, version: '0.1.22', generation: 1, keeps_running_after_logout: true, methods: ['hello'], features: ['framed'] })
  })

  it('maps hc refusals to the typed errors, and a missing terminal to undefined on get', async () => {
    const { connection } = scripted((method) => method === 'terminal.get'
      ? new HcReplyError('not_found', 'no terminal t9')
      : new HcReplyError('blocked', 't1 is blocked (question)', { hint: 'read its screen first' }))
    const port = createHcPort(connection)
    expect(await port.get('t9')).toBeUndefined()
    const error = await port.send('t1', 'x').catch((e: unknown) => e)
    expect(error).toBeInstanceOf(HcBlocked)
    expect(error).toMatchObject({ kind: 'blocked', uncertain: false, hint: 'read its screen first', method: 'terminal.send' })
    await expect(port.kill('t9')).rejects.toBeInstanceOf(HcBlocked)
  })

  it('reports a send whose answer never came as uncertain, and never sends it again', async () => {
    const { connection, script } = scripted(() => new HcError('timeout', 'hc terminal.send timed out after 70000ms', { uncertain: true }))
    const port = createHcPort(connection)
    const error = await port.send('t1', 'go').catch((e: unknown) => e)
    expect(error).toBeInstanceOf(HcUncertain)
    expect(error).toMatchObject({ kind: 'uncertain', uncertain: true, method: 'terminal.send' })
    expect(script.calls.filter((c) => c.method === 'terminal.send')).toHaveLength(1)
  })

  it('maps no_core to HcNoCore and an unsent call on a dead line to HcUnavailable; a bug stays itself', () => {
    expect(portError(new HcError('no_core', 'nothing listens'), 'terminal.list')).toBeInstanceOf(HcNoCore)
    expect(portError(new HcError('closed', 'the line to hc ended'), 'terminal.run')).toBeInstanceOf(HcUnavailable)
    expect(portError(new HcError('closed', 'the line to hc ended', { uncertain: true }), 'terminal.run')).toBeInstanceOf(HcUncertain)
    expect(portError(new HcReplyError('not_found', 'x'), 'terminal.get')).toBeInstanceOf(HcNotFound)
    expect(portError(new HcReplyError('machine_unknown', 'x'), 'terminal.get')).toMatchObject({ kind: 'machine_unknown' })
    const bug = new TypeError('oops')
    expect(portError(bug, 'terminal.get')).toBe(bug)
  })

  it('refuses every call unsent while the gate says so', async () => {
    const { connection, script } = scripted(() => RAW)
    const port = createHcPort(connection, { gate: () => new HcPortError('incompatible', 'hc 0.1.21 is older than 0.1.22') })
    await expect(port.get('t1')).rejects.toMatchObject({ kind: 'incompatible' })
    await expect(port.subscribe({}, () => {})).rejects.toMatchObject({ kind: 'incompatible' })
    expect(script.calls).toEqual([])
  })
})

describe('createHcPort subscribe', () => {
  it('gives the snapshot, then early and later items in order, dropping events the snapshot already holds', async () => {
    const items: HcStreamItem[] = []
    const { connection, script } = scripted(() => ({ seq: 5, terminals: [RAW], channel: 1 }))
    const port = createHcPort(connection)
    const pending = port.subscribe({ labels: { 'floor.id': 'm1' } }, (item) => items.push(item))
    // hc may send a stream's first lines with its reply: here, before the subscriber has its snapshot
    await Promise.resolve()
    script.stream!.handlers.onData(line({ jsonrpc: '2.0', method: 'event', params: { seq: 5, type: 'status', terminal: 't1', data: {} } }))
    script.stream!.handlers.onData(line({ jsonrpc: '2.0', method: 'event', params: { seq: 6, type: 'created', terminal: 't2', data: { ...RAW, address: 't2' } } }))
    const sub = await pending
    expect(sub.seq).toBe(5)
    expect(sub.terminals[0]).toMatchObject({ address: 't1', turn: 0, status: null })
    expect(items).toEqual([])
    await tick()
    script.stream!.handlers.onData(line({ jsonrpc: '2.0', method: 'heartbeat', params: { seq: 6 } }))
    script.stream!.handlers.onData(line({ jsonrpc: '2.0', method: 'missed', params: { seq: 9, terminals: [RAW] } }))
    script.stream!.handlers.onData(line({ jsonrpc: '2.0', method: 'event', params: { seq: 8, type: 'turn', terminal: 't1', data: { turn: 1, state: 'done' } } }))
    script.stream!.handlers.onData(line({ jsonrpc: '2.0', method: 'event', params: { seq: 10, type: 'turn', terminal: 't1', data: { turn: 1, state: 'done' } } }))
    expect(items.map((i) => `${i.type}:${'seq' in i ? i.seq : ''}`)).toEqual(['created:6', 'heartbeat:6', 'missed:9', 'turn:10'])
    expect(items[0]).toMatchObject({ type: 'created', terminal: 't2', data: { address: 't2', reported: false, turn: 0 } })
    expect(script.calls[0]).toEqual({ method: 'events.subscribe', params: { labels: { 'floor.id': 'm1' } } })
  })

  it('ends with one closed item when the stream closes or a line is not JSON, and says nothing after close()', async () => {
    const items: HcStreamItem[] = []
    const { connection, script } = scripted(() => ({ seq: 0, terminals: [], channel: 1 }))
    const port = createHcPort(connection)
    await port.subscribe({}, (item) => items.push(item))
    await tick()
    script.stream!.handlers.onData(new TextEncoder().encode('not json\n'))
    script.stream!.handlers.onClose({ reason: 'connection_lost' })
    expect(items).toEqual([{ type: 'closed', why: 'hc sent an event line that is not JSON' }])
    expect(script.stream!.closed).toBe(1)

    const later: HcStreamItem[] = []
    const second = await port.subscribe({}, (item) => later.push(item))
    await tick()
    second.close()
    script.stream!.handlers.onData(line({ jsonrpc: '2.0', method: 'heartbeat', params: { seq: 1 } }))
    script.stream!.handlers.onClose(null)
    expect(later).toEqual([])
    expect(script.stream!.closed).toBe(1)
  })

  it('ends with a closed item on a missed that brings no snapshot, never an empty one', async () => {
    const items: HcStreamItem[] = []
    const { connection, script } = scripted(() => ({ seq: 0, terminals: [RAW], channel: 1 }))
    await createHcPort(connection).subscribe({}, (item) => items.push(item))
    await tick()
    script.stream!.handlers.onData(line({ jsonrpc: '2.0', method: 'missed', params: { seq: 4 } }))
    script.stream!.handlers.onData(line({ jsonrpc: '2.0', method: 'event', params: { seq: 5, type: 'removed', terminal: 't1', data: {} } }))
    expect(items).toEqual([{ type: 'closed', why: 'hc sent a missed without its snapshot' }])
    expect(script.stream!.closed).toBe(1)
  })

  it('keeps the stream going when a listener throws, and hands the error to onListenerError', async () => {
    const errors: unknown[] = []
    const seen: string[] = []
    const { connection, script } = scripted(() => ({ seq: 0, terminals: [], channel: 1 }))
    const port = createHcPort(connection, { onListenerError: (error) => errors.push(error) })
    await port.subscribe({}, (item) => {
      seen.push(item.type)
      if (item.type === 'heartbeat') throw new Error('consumer bug')
    })
    await tick()
    script.stream!.handlers.onData(line({ jsonrpc: '2.0', method: 'heartbeat', params: { seq: 0 } }))
    script.stream!.handlers.onData(line({ jsonrpc: '2.0', method: 'event', params: { seq: 1, type: 'removed', terminal: 't1', data: {} } }))
    expect(seen).toEqual(['heartbeat', 'removed'])
    expect(errors).toHaveLength(1)
  })
})
