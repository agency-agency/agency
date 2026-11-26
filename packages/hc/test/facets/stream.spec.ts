import { HcError, HcReplyError } from '@factory-floor/hc-client'
import { describe, expect, it } from 'vitest'
import { createHcStream, HC_NAMED_EVENTS } from '../../src/facets/stream.ts'
import { HcNoCore, HcNotFound, HcPortError, type HcStreamItem } from '../../src/port.ts'
import { scripted } from '../scripted.ts'

const RAW = { address: 't1', argv: ['sh'], cwd: '/tmp', state: 'live', labels: { 'agency.id': 'm1' }, cols: 80, rows: 24, created_ms: 1, screen: 'exact' }
const line = (message: unknown) => new TextEncoder().encode(`${JSON.stringify(message)}\n`)
const tick = () => new Promise((resolve) => setImmediate(resolve))

describe('HC_NAMED_EVENTS', () => {
  it('maps all eight extra event types to hc/<type>', () => {
    expect(HC_NAMED_EVENTS).toEqual({
      lost: 'hc/lost',
      restarted: 'hc/restarted',
      keep: 'hc/keep',
      title: 'hc/title',
      labels: 'hc/labels',
      size: 'hc/size',
      foreground: 'hc/foreground',
      doc: 'hc/doc',
    })
  })
})

describe('createHcStream', () => {
  it('refuses unsent when the gate returns an error', async () => {
    const { connection, script } = scripted(() => ({ seq: 0, terminals: [], channel: 1 }))
    const gateError = new HcPortError('incompatible', 'hc 0.1.21 is older than 0.1.22')
    const stream = createHcStream(connection, { gate: () => gateError })
    await expect(stream({ labels: { a: '1' }, terminal: 't1', children_of: 't0', docs: ['state*'] }, () => {})).rejects.toBe(gateError)
    expect(script.calls).toEqual([])
  })

  it('wraps open errors with portError', async () => {
    const { connection: noCoreConn } = scripted(() => { throw new HcError('no_core', 'nothing listens') })
    await expect(createHcStream(noCoreConn)({}, () => {})).rejects.toBeInstanceOf(HcNoCore)

    const { connection: notFoundConn } = scripted(() => { throw new HcReplyError('not_found', 'no terminal t9') })
    await expect(createHcStream(notFoundConn)({ terminal: 't9' }, () => {})).rejects.toBeInstanceOf(HcNotFound)
  })

  it('passes all four filter fields unchanged, delivers event and missed items after snapshot, and stops on close()', async () => {
    const items: HcStreamItem[] = []
    const { connection, script } = scripted(() => ({ seq: 5, terminals: [RAW], channel: 1 }))
    const stream = createHcStream(connection)

    const filter = {
      labels: { 'agency.id': 'm1' },
      terminal: 't1',
      children_of: 't0',
      docs: ['agency-*', 'manifest'] as const,
    }
    const pending = stream(filter, (item) => items.push(item))

    // Early lines arrive before the snapshot resolves; items at or below snapshot seq are dropped.
    await Promise.resolve()
    script.stream!.handlers.onData(line({ jsonrpc: '2.0', method: 'event', params: { seq: 5, type: 'status', terminal: 't1', data: {} } }))
    script.stream!.handlers.onData(line({ jsonrpc: '2.0', method: 'event', params: { seq: 6, type: 'doc', machine: 'nas', data: { name: 'agency-1', version: 2 } } }))

    const sub = await pending
    expect(script.calls).toEqual([{
      method: 'events.subscribe',
      params: {
        labels: { 'agency.id': 'm1' },
        terminal: 't1',
        children_of: 't0',
        docs: ['agency-*', 'manifest'],
      },
    }])
    expect(sub.seq).toBe(5)
    expect(sub.terminals[0]).toMatchObject({ address: 't1', turn: 0, status: null, reported: false })
    expect(items).toEqual([])

    await tick()
    expect(items).toEqual([
      { type: 'doc', seq: 6, machine: 'nas', data: { name: 'agency-1', version: 2 } },
    ])

    script.stream!.handlers.onData(line({ jsonrpc: '2.0', method: 'missed', params: { seq: 9, terminals: [RAW] } }))
    script.stream!.handlers.onData(line({ jsonrpc: '2.0', method: 'event', params: { seq: 8, type: 'title', terminal: 't1', data: { title: 'stale' } } }))
    script.stream!.handlers.onData(line({ jsonrpc: '2.0', method: 'event', params: { seq: 10, type: 'restarted', terminal: 't1', data: { ...RAW, address: 't1', pid: 42 } } }))

    expect(items.map((i) => `${i.type}:${'seq' in i ? i.seq : ''}`)).toEqual(['doc:6', 'missed:9', 'restarted:10'])
    expect(items[1]).toMatchObject({ type: 'missed', seq: 9, terminals: [{ address: 't1', turn: 0, reported: false }] })
    expect(items[2]).toMatchObject({ type: 'restarted', seq: 10, terminal: 't1', data: { address: 't1', pid: 42, turn: 0, reported: false } })

    sub.close()
    sub.close()
    script.stream!.handlers.onData(line({ jsonrpc: '2.0', method: 'event', params: { seq: 11, type: 'removed', terminal: 't1', data: {} } }))
    script.stream!.handlers.onClose(null)
    expect(items).toHaveLength(3)
    expect(script.stream!.closed).toBe(1)
  })

  it('delivers one closed item when the stream ends and ignores later items', async () => {
    const items: HcStreamItem[] = []
    const { connection, script } = scripted(() => ({ seq: 0, terminals: [], channel: 1 }))
    const stream = createHcStream(connection)
    await stream({}, (item) => items.push(item))
    await tick()

    script.stream!.handlers.onClose({ reason: 'done' })
    script.stream!.handlers.onData(line({ jsonrpc: '2.0', method: 'event', params: { seq: 1, type: 'removed', terminal: 't1', data: {} } }))
    expect(items).toEqual([{ type: 'closed', why: 'the event stream closed' }])
    expect(script.stream!.closed).toBe(1)
    expect(script.calls[0]).toEqual({ method: 'events.subscribe', params: {} })
  })
})
