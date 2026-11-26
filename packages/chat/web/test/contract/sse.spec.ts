// Contract (Y28): GET /chat/api/<worker>/events. Frames are parsed by the WHATWG field rules (test/contract/support.ts),
// so these cases read the stream the way an EventSource does: ids that increase, the heartbeat comment, the resync
// signal on a reconnect, no frame injection from turn text, fan-out to several pages, and the end of the stream.
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { ConversationTurn } from '@factory-floor/chat-model/protocol'
import { FixtureChatApi } from '../../src/dev/fixture-api.ts'
import { waitFor } from '../helpers.ts'
import { openEvents, raw, serveContract } from './support.ts'
import type { Served } from './support.ts'

let api: FixtureChatApi
let srv: Served

beforeEach(async () => {
  api = new FixtureChatApi()
  srv = await serveContract(api, { heartbeatMs: 30 })
})
afterEach(async () => {
  api.close()
  await srv.close()
})

const turn = (text: string): ConversationTurn => ({ role: 'assistant', ts: '2026-11-26T03:00:00.000Z', parts: [{ kind: 'text', text }] })
const ready = (lastEventId: string | null) => JSON.stringify({ worker: 'demo', resync: lastEventId !== null, lastEventId })

describe('stream shape', () => {
  it('answers 200 text/event-stream, no-store, nosniff, unbuffered; the first frame is retry plus the ready event', async () => {
    const ev = await openEvents(srv.port, '/chat/api/demo/events')
    expect(ev.status).toBe(200)
    expect(ev.headers['content-type']).toBe('text/event-stream; charset=utf-8')
    expect(ev.headers['cache-control']).toBe('no-store')
    expect(ev.headers['x-content-type-options']).toBe('nosniff')
    expect(ev.headers['x-accel-buffering']).toBe('no')
    await ev.until((x) => x.frames().length >= 1)
    expect(ev.frames()[0]).toEqual({ id: null, event: 'ready', data: ready(null), comments: [], retry: '3000' })
    ev.close()
  })

  it('sends the heartbeat as a comment-only frame on the configured period, with no data', async () => {
    const ev = await openEvents(srv.port, '/chat/api/demo/events')
    await ev.until((x) => x.frames().filter((f) => f.comments.includes('hb')).length >= 3)
    for (const f of ev.frames().filter((x) => x.comments.length > 0)) expect(f).toEqual({ id: null, event: null, data: null, comments: ['hb'], retry: null })
    ev.close()
  })

  it('gives every conversation event an id equal to its rev, strictly increasing, and other events no id', async () => {
    const ev = await openEvents(srv.port, '/chat/api/demo/events')
    await waitFor(() => api.listenerCount('demo') === 1)
    const revs: number[] = []
    for (let i = 0; i < 25; i++) {
      revs.push(api.pushChange('demo', { verb: 'append', turns: [turn(`a${i}`)] }))
      if (i % 3 === 0) api.setWorker('demo', { turn: 26 + i })
      if (i % 5 === 0) api.setPending('demo', [])
    }
    await ev.until((x) => x.messages().filter((m) => m.data.type === 'conversation').length === 25)
    const msgs = ev.messages()
    const conv = msgs.filter((m) => m.data.type === 'conversation')
    expect(conv.map((m) => Number(m.id))).toEqual(revs)
    expect(conv.map((m) => m.data.rev)).toEqual(revs)
    for (let i = 1; i < revs.length; i++) expect(revs[i]!).toBeGreaterThan(revs[i - 1]!)
    for (const m of msgs.filter((x) => x.data.type !== 'conversation')) expect(m.id).toBeNull()
    ev.close()
  })
})

describe('reconnect', () => {
  it('a reconnect carrying Last-Event-ID gets ready with resync true and that id, before any event', async () => {
    const first = await openEvents(srv.port, '/chat/api/demo/events')
    await waitFor(() => api.listenerCount('demo') === 1)
    const rev = api.pushChange('demo', { verb: 'append', turns: [turn('before the drop')] })
    await first.until((x) => x.messages().length === 1)
    const lastId = first.messages()[0]!.id!
    expect(lastId).toBe(String(rev))
    first.close()
    await waitFor(() => api.listenerCount('demo') === 0)

    const again = await openEvents(srv.port, '/chat/api/demo/events', { 'last-event-id': lastId })
    await again.until((x) => x.frames().length >= 1)
    expect(again.frames()[0]!.event).toBe('ready')
    expect(again.frames()[0]!.data).toBe(ready(lastId))
    again.close()
  })

  it('a Last-Event-ID full of JSON and SSE syntax is echoed as data that still parses, in one frame', async () => {
    const hostile = '"},{"resync":false,"x":"\\u0000 data: {} event: gone'
    const ev = await openEvents(srv.port, '/chat/api/demo/events', { 'last-event-id': hostile })
    await ev.until((x) => x.frames().length >= 1)
    const f = ev.frames()[0]!
    expect(f.event).toBe('ready')
    expect(JSON.parse(f.data!)).toEqual({ worker: 'demo', resync: true, lastEventId: hostile })
    expect(ev.frames().filter((x) => x.event === 'gone' || (x.data ?? '').includes('"type":"gone"'))).toEqual([])
    ev.close()
  })

  it('an empty Last-Event-ID is a fresh connection, not a resync', async () => {
    const ev = await openEvents(srv.port, '/chat/api/demo/events', { 'last-event-id': '' })
    await ev.until((x) => x.frames().length >= 1)
    expect(ev.frames()[0]!.data).toBe(ready(null))
    ev.close()
  })
})

describe('framing and fan-out', () => {
  it('turn text holding newlines, CRs and SSE field syntax stays inside one data frame', async () => {
    const ev = await openEvents(srv.port, '/chat/api/demo/events')
    await waitFor(() => api.listenerCount('demo') === 1)
    const nasty = 'line1\n\nevent: gone\ndata: {"type":"gone"}\n\nid: 999\r\nretry: 1\r\n: hb\n'
    api.pushChange('demo', { verb: 'append', turns: [turn(nasty)] })
    api.setWorker('demo', { msg: nasty })
    await ev.until((x) => x.messages().length === 2)
    const [conv, worker] = ev.messages()
    expect(conv!.data.change.turns[0].parts[0].text).toBe(nasty)
    expect(worker!.data.worker.msg).toBe(nasty)
    expect(ev.frames().filter((f) => f.event === 'gone' || f.id === '999' || f.retry === '1')).toEqual([])
    expect(ev.ended()).toBe(false)
    ev.close()
  })

  it('two pages on one worker each get every event; closing one keeps the other subscribed', async () => {
    const a = await openEvents(srv.port, '/chat/api/demo/events')
    const b = await openEvents(srv.port, '/chat/api/demo/events')
    await waitFor(() => api.listenerCount('demo') === 2)
    api.pushChange('demo', { verb: 'append', turns: [turn('both')] })
    await a.until((x) => x.messages().length === 1)
    await b.until((x) => x.messages().length === 1)
    a.close()
    await waitFor(() => api.listenerCount('demo') === 1)
    const rev = api.pushChange('demo', { verb: 'append', turns: [turn('b only')] })
    await b.until((x) => x.messages().length === 2)
    expect(b.messages()[1]!.id).toBe(String(rev))
    b.close()
    await waitFor(() => api.listenerCount('demo') === 0)
  })

  it('a stream is per worker: events of another worker never reach it', async () => {
    const ev = await openEvents(srv.port, '/chat/api/demo/events')
    await waitFor(() => api.listenerCount('demo') === 1)
    api.pushChange('busy', { verb: 'append', turns: [turn('not yours')] })
    api.setWorker('busy', { status: 'working' })
    api.pushChange('demo', { verb: 'append', turns: [turn('yours')] })
    await ev.until((x) => x.messages().length >= 1)
    await new Promise((r) => setTimeout(r, 50))
    expect(ev.messages().map((m) => m.data.change?.turns[0].parts[0].text)).toEqual(['yours'])
    ev.close()
  })

  it('gone is the last frame and the response ends; the subscription is released', async () => {
    const ev = await openEvents(srv.port, '/chat/api/demo/events')
    await waitFor(() => api.listenerCount('demo') === 1)
    api.remove('demo')
    await ev.until((x) => x.ended())
    const last = ev.frames().at(-1)!
    expect(JSON.parse(last.data!)).toEqual({ type: 'gone' })
    expect(api.listenerCount('demo')).toBe(0)
  })
})

describe('stream refusals', () => {
  it('a foreign Origin or a cross-site fetch is 403 and never subscribes', async () => {
    for (const headers of [{ origin: 'http://evil.example' }, { 'sec-fetch-site': 'cross-site' }]) {
      const r = await raw(srv.port, { path: '/chat/api/demo/events', headers: { host: `127.0.0.1:${srv.port}`, ...headers } })
      expect(r.status).toBe(403)
      expect(r.headers['content-type']).toMatch(/^application\/json/)
    }
    expect(api.listenerCount('demo')).toBe(0)
  })
})
