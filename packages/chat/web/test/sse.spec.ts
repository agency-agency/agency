// GET /chat/api/<worker>/events: the ready message, ids = rev, the heartbeat, Last-Event-ID resync, gone, disconnect.
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { FixtureChatApi } from '../src/dev/fixture-api.ts'
import { formatEvent } from '../src/index.ts'
import { call, openStream, serve, waitFor } from './helpers.ts'
import type { Running } from './helpers.ts'

let api: FixtureChatApi
let srv: Running

beforeEach(async () => {
  api = new FixtureChatApi()
  srv = await serve(api, { heartbeatMs: 40 })
})
afterEach(async () => {
  api.close()
  await srv.close()
})

const turn = (text: string) => ({ role: 'assistant' as const, ts: '2026-11-26T02:00:00.000Z', parts: [{ kind: 'text' as const, text }] })

describe('events stream', () => {
  it('opens with SSE headers and a ready message that is not a resync', async () => {
    const s = await openStream(srv.port, '/chat/api/demo/events')
    expect(s.status).toBe(200)
    expect(s.headers['content-type']).toBe('text/event-stream; charset=utf-8')
    expect(s.headers['cache-control']).toBe('no-store')
    await s.until((x) => x.text().includes('event: ready'))
    expect(s.text()).toMatch(/^retry: 3000\nevent: ready\ndata: \{"worker":"demo","resync":false,"lastEventId":null\}\n\n/)
    s.close()
  })

  it('delivers conversation events with the SSE id equal to rev, and other events without an id', async () => {
    const s = await openStream(srv.port, '/chat/api/demo/events')
    await waitFor(() => api.listenerCount('demo') === 1)
    const rev = api.pushChange('demo', { verb: 'append', turns: [turn('one')] })
    api.setWorker('demo', { status: 'working' })
    const rev2 = api.pushChange('demo', { verb: 'patch-last', turn: turn('one, two') })
    await s.until((x) => x.messages().length >= 3)
    const [a, b, c] = s.messages()
    expect(a).toEqual({ id: String(rev), data: { type: 'conversation', rev, change: { verb: 'append', turns: [turn('one')] } } })
    expect(b!.id).toBeNull()
    expect(b!.data.type).toBe('worker')
    expect(b!.data.worker.status).toBe('working')
    expect(c!.id).toBe(String(rev2))
    expect(rev2).toBe(rev + 1)
    s.close()
  })

  it('sends a heartbeat comment on the configured period', async () => {
    const s = await openStream(srv.port, '/chat/api/demo/events')
    await s.until((x) => (x.text().match(/^: hb$/gm) ?? []).length >= 2, 2000)
    s.close()
  })

  it('marks a reconnect that carries Last-Event-ID as a resync', async () => {
    const s = await openStream(srv.port, '/chat/api/demo/events', { 'last-event-id': '7' })
    await s.until((x) => x.text().includes('event: ready'))
    expect(s.text()).toContain('data: {"worker":"demo","resync":true,"lastEventId":"7"}')
    s.close()
  })

  it('unsubscribes from the api when the browser disconnects', async () => {
    const s = await openStream(srv.port, '/chat/api/demo/events')
    await waitFor(() => api.listenerCount('demo') === 1)
    s.close()
    await waitFor(() => api.listenerCount('demo') === 0)
  })

  it('unsubscribes when the browser leaves before follow is called (listener registered first)', async () => {
    const slow = new FixtureChatApi()
    let subscribed = 0
    let unsubscribed = 0
    const follow = slow.follow.bind(slow)
    slow.follow = (worker, cb) => {
      subscribed++
      const off = follow(worker, cb)
      return () => {
        unsubscribed++
        off()
      }
    }
    const s2 = await serve(slow, { heartbeatMs: 40 })
    try {
      const s = await openStream(s2.port, '/chat/api/demo/events')
      s.close()
      await waitFor(() => subscribed === 1 && unsubscribed === 1)
      expect(slow.listenerCount('demo')).toBe(0)
    } finally {
      await s2.close()
    }
  })

  it('writes gone and ends the stream when the worker goes away', async () => {
    const s = await openStream(srv.port, '/chat/api/demo/events')
    await waitFor(() => api.listenerCount('demo') === 1)
    api.remove('demo')
    await s.until((x) => x.messages().some((m) => m.data.type === 'gone'))
    expect((await call(srv.port, { path: '/chat/api/demo/snapshot' })).status).toBe(404)
  })

  it('formats a conversation event as id + data and any other as data only', () => {
    expect(formatEvent({ type: 'conversation', rev: 9, change: { verb: 'replace', turns: [] } }))
      .toBe('id: 9\ndata: {"type":"conversation","rev":9,"change":{"verb":"replace","turns":[]}}\n\n')
    expect(formatEvent({ type: 'gone' })).toBe('data: {"type":"gone"}\n\n')
    expect(formatEvent({ type: 'pending', pending: [{ clientId: 'a', text: 'line1\nline2', state: 'queued', at: 1 }] }).split('\n')).toHaveLength(3)
  })
})
