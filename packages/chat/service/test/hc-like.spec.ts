// hcLikeOf (orchestrator resolution 15): chat's HcLike over hc-client's HcConnection and followEvents. The connection
// here is a stand-in with HcConnection's call, open and hello; the real one meets a private core in
// packages/chat/e2e (run-packages.mjs, under runtime-test with a private core).
import { HcError, HcReplyError, type ChannelHandlers, type HcConnection } from '@factory-floor/hc-client'
import type { HcEventLike, HcTerminalLike } from '@factory-floor/chat-model/hc-port'
import { describe, expect, it } from 'vitest'

import { hcLikeOf } from '../src/hc-like.ts'
import { waitFor } from './helpers.ts'

const term = (address: string) => ({ address, state: 'live', labels: {}, argv: ['sh'], cwd: '/', cols: 80, rows: 24, created_ms: 1, screen: 'exact' })

class StandIn {
  readonly calls: { method: string; params: unknown; opts: unknown }[] = []
  readonly opened: { method: string; params: unknown; handlers: ChannelHandlers }[] = []
  closed = 0
  answer: (method: string) => unknown = () => ({})

  call(method: string, params: unknown, opts: unknown): Promise<unknown> {
    this.calls.push({ method, params, opts })
    return Promise.resolve().then(() => this.answer(method))
  }

  async open(method: string, params: unknown, handlers: ChannelHandlers) {
    this.opened.push({ method, params, handlers })
    const n = this.opened.length
    return { result: { channel: n, seq: n * 10, terminals: [term(`t${n}`)] }, channel: { close: async () => { this.closed++ } } }
  }

  async hello() {
    return { version: '0.1.22', core: { id: 'c1', name: 'stand-in' }, methods: [], features: [] }
  }

  line(message: unknown, at = this.opened.length - 1): void {
    this.opened[at]!.handlers.onData(new TextEncoder().encode(`${JSON.stringify(message)}\n`))
  }
}

const event = (seq: number, type: string, terminal: string, data: Record<string, unknown> = {}) =>
  ({ jsonrpc: '2.0', method: 'event', params: { seq, type, terminal, data } })

describe('hcLikeOf', () => {
  it('passes a call through with its timeout, and hc-client errors keep kind and uncertain', async () => {
    const conn = new StandIn()
    const hc = hcLikeOf(conn as unknown as HcConnection)
    conn.answer = () => ({ version: '0.1.22' })
    expect(await hc.call('server.status')).toEqual({ version: '0.1.22' })
    await hc.call('terminal.send', { terminal: 't1', text: 'hi' }, { timeoutMs: 75_000 })
    expect(conn.calls[1]).toEqual({ method: 'terminal.send', params: { terminal: 't1', text: 'hi' }, opts: { timeoutMs: 75_000 } })
    conn.answer = () => { throw new HcError('timeout', 'no answer', { uncertain: true }) }
    await expect(hc.call('terminal.send', { terminal: 't1', text: 'x' })).rejects.toMatchObject({ kind: 'timeout', uncertain: true })
    conn.answer = () => { throw new HcReplyError('status_mismatch', 'not idle') }
    await expect(hc.call('terminal.send', { terminal: 't1', text: 'x' })).rejects.toMatchObject({ kind: 'status_mismatch', uncertain: false })
  })

  it('subscribes with the given params: a snapshot, then newer events with their seq; after a gap, lost and a fresh snapshot', async () => {
    const conn = new StandIn()
    const hc = hcLikeOf(conn as unknown as HcConnection, { follow: { params: { labels: { 'floor.id': 'm1' } }, backoffMs: { min: 5, max: 10 } } })
    const told: unknown[] = []
    const stop = hc.subscribe({
      snapshot: (terminals: HcTerminalLike[], seq: number) => told.push(['snapshot', terminals.map((t) => t.address), seq]),
      event: (ev: HcEventLike) => told.push(['event', ev.type, ev.terminal, ev.seq]),
      lost: (why: string) => told.push(['lost', why]),
    })
    await waitFor(() => told.length === 1, 2_000, 'the first snapshot')
    expect(conn.opened[0]).toMatchObject({ method: 'events.subscribe', params: { labels: { 'floor.id': 'm1' } } })
    conn.line(event(9, 'title', 't1', { title: 'old' }))
    conn.line(event(11, 'status', 't1', { status: { state: 'working' }, records: {}, reported: true }))
    await waitFor(() => told.length === 2, 2_000, 'the event')
    conn.opened[0]!.handlers.onClose(null)
    await waitFor(() => told.length === 4, 2_000, 'the second snapshot')
    expect(told).toEqual([['snapshot', ['t1'], 10], ['event', 'status', 't1', 11], ['lost', 'resync'], ['snapshot', ['t2'], 20]])
    // the gap closed the first stream; stop closes the second
    stop()
    expect(conn.closed).toBe(2)
  })
})
