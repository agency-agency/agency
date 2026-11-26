// The index page /chat/ (plan P3 C13): its order (blocked, done unseen, working, idle, then unknown and closed), its
// words, the reducer over WorkersEvent and the payload check (src/client/index-page.ts), the server's first paint in
// that order with the index script, and the one SSE stream GET /chat/api/events, live from followWorkers or polled.
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import type { ChatApi, WorkerCard, WorkersEvent } from '@factory-floor/chat-model/api'
import { FixtureChatApi } from '../src/dev/fixture-api.ts'
import {
  applyIndexEvent, attentionCount, emptyIndex, indexLine, indexRank, indexSummary, orderWorkers, parseIndexEvent,
} from '../src/client/index-page.ts'
import { indexPage } from '../src/server/page.ts'
import { call, fakeAssets, openStream, serve, waitFor } from './helpers.ts'
import type { Running } from './helpers.ts'

const card = (worker: string, over: Partial<WorkerCard> = {}): WorkerCard => ({
  worker, id: `t-${worker}`, status: 'idle', turn: 1, seenTurn: 1, unseen: false, bound: true, harness: 'claude', ...over,
})

describe('index order and words', () => {
  it('puts blocked first, then done unseen, working, idle, unknown and closed; names break ties', () => {
    const cards = [
      card('z-idle'),
      card('closed', { status: 'closed' }),
      card('b-working', { status: 'working' }),
      card('a-idle'),
      card('unknown', { status: 'unknown' }),
      card('done', { status: 'done', turn: 4, seenTurn: 3, unseen: true }),
      card('blocked', { status: 'blocked', blockedKind: 'permission' }),
      card('a-working', { status: 'working' }),
    ]
    expect(orderWorkers(cards).map((c) => c.worker)).toEqual(
      ['blocked', 'done', 'a-working', 'b-working', 'a-idle', 'z-idle', 'unknown', 'closed'])
    expect(cards.map(indexRank)).toEqual([3, 5, 2, 3, 4, 1, 0, 2])
    // the input is not reordered in place
    expect(cards[0]!.worker).toBe('z-idle')
  })

  it('says status (kind), harness, turn, unseen and a missing transcript in words', () => {
    expect(indexLine(card('w', { status: 'blocked', blockedKind: 'question', turn: 3, bound: false, title: 'fix bug' })))
      .toBe('blocked (question) · claude · turn 3 · no transcript · fix bug')
    expect(indexLine(card('w', { status: 'done', turn: 4, unseen: true }))).toBe('done · claude · turn 4 · unseen')
    const { harness: _h, ...noHarness } = card('w')
    expect(indexLine(noHarness)).toBe('idle · turn 1')
  })

  it('counts what wants a person and sums the list up', () => {
    const cards = [card('a', { status: 'blocked' }), card('b', { status: 'done', unseen: true }), card('c'), card('d', { status: 'working' })]
    expect(attentionCount(cards)).toBe(2)
    expect(indexSummary(cards)).toBe('4 workers · 1 blocked · 1 done · 1 working · 1 idle')
    expect(indexSummary([])).toBe('0 workers')
  })
})

describe('index reducer', () => {
  it('replaces on workers, puts on worker, drops on gone, and never mutates its input', () => {
    let s = applyIndexEvent(emptyIndex(), { type: 'workers', workers: [card('a'), card('b')] })
    expect([...s.workers.keys()]).toEqual(['a', 'b'])
    const before = s
    s = applyIndexEvent(s, { type: 'worker', worker: card('a', { status: 'done', unseen: true, turn: 2 }) })
    expect(before.workers.get('a')!.status).toBe('idle')
    expect(s.workers.get('a')!.status).toBe('done')
    s = applyIndexEvent(s, { type: 'worker', worker: card('c', { status: 'working' }) })
    s = applyIndexEvent(s, { type: 'gone', worker: 'b' })
    expect(orderWorkers(s.workers.values()).map((c) => c.worker)).toEqual(['a', 'c'])
    s = applyIndexEvent(s, { type: 'workers', workers: [card('x')] })
    expect([...s.workers.keys()]).toEqual(['x'])
  })

  it('takes only well-formed payloads', () => {
    expect(parseIndexEvent(JSON.stringify({ type: 'worker', worker: card('a') }))).toEqual({ type: 'worker', worker: card('a') })
    expect(parseIndexEvent(JSON.stringify({ type: 'gone', worker: 'a' }))).toEqual({ type: 'gone', worker: 'a' })
    expect(parseIndexEvent('not json')).toBeNull()
    expect(parseIndexEvent(JSON.stringify({ type: 'worker', worker: { worker: 'a' } }))).toBeNull()
    expect(parseIndexEvent(JSON.stringify({ type: 'workers', workers: [card('a'), 7] }))).toBeNull()
    expect(parseIndexEvent(JSON.stringify({ type: 'conversation', rev: 1 }))).toBeNull()
  })
})

describe('first paint', () => {
  it('lists the workers in the index order, links the index script when the client has one, and counts in the title', () => {
    const dir = fakeAssets()
    writeFileSync(join(dir, 'index-ABCDEFGH.js'), '')
    const manifest = { js: 'main-ABCDEFGH.js', css: 'chat-ABCDEFGH.css', index: 'index-ABCDEFGH.js' }
    const html = indexPage([card('idle'), card('blocked', { status: 'blocked', blockedKind: 'auth' }), card('w <x>', { status: 'working' })], '/chat', manifest)
    expect(html).toContain('<script type="module" src="/chat/_/index-ABCDEFGH.js"></script>')
    expect(html).not.toContain('main-ABCDEFGH.js"></script>')
    expect(html).toContain('<main id="chat-index" data-base="/chat">')
    expect(html).toContain('<title>(1) chat · workers</title>')
    const order = ['/chat/blocked', '/chat/w%20%3Cx%3E', '/chat/idle'].map((href) => html.indexOf(`href="${href}"`))
    expect(order.every((at) => at > 0)).toBe(true)
    expect([...order].sort((a, b) => a - b)).toEqual(order)
    expect(html).toContain('w &lt;x&gt;</a>')
    expect(indexPage([], '/chat', manifest)).toContain('<li class="none">No workers.</li>')
  })
})

/** A ChatApi with followWorkers, driven by hand. */
class LiveIndexApi extends FixtureChatApi implements ChatApi {
  readonly watchers = new Set<(e: WorkersEvent) => void>()
  followWorkers(onEvent: (e: WorkersEvent) => void): () => void {
    this.watchers.add(onEvent)
    onEvent({ type: 'workers', workers: this.workers() })
    return () => { this.watchers.delete(onEvent) }
  }
  push(event: WorkersEvent): void {
    for (const w of this.watchers) w(event)
  }
}

describe('GET /chat/api/events', () => {
  let srv: Running | undefined
  let api: FixtureChatApi | undefined
  afterEach(async () => {
    api?.close()
    await srv?.close()
    srv = undefined
    api = undefined
  })

  it('opens with ready and every card, then streams each change and each worker gone; leaving unsubscribes', async () => {
    const live = new LiveIndexApi()
    api = live
    srv = await serve(live, { heartbeatMs: 40 })
    const s = await openStream(srv.port, '/chat/api/events')
    expect(s.status).toBe(200)
    expect(s.headers['content-type']).toBe('text/event-stream; charset=utf-8')
    await s.until((x) => x.messages().length >= 1)
    expect(s.text()).toMatch(/^retry: 3000\nevent: ready\ndata: \{"index":true\}\n\n/)
    const first = s.messages()[0]!.data as WorkersEvent
    expect(first.type).toBe('workers')
    expect(first.type === 'workers' && first.workers.map((w) => w.worker).sort()).toEqual(['busy', 'demo', 'plain'])
    live.push({ type: 'worker', worker: card('demo', { status: 'working' }) })
    live.push({ type: 'gone', worker: 'plain' })
    await s.until((x) => x.messages().length >= 3)
    expect(s.messages().slice(1).map((m) => m.data)).toEqual([
      { type: 'worker', worker: card('demo', { status: 'working' }) },
      { type: 'gone', worker: 'plain' },
    ])
    await s.until((x) => x.text().includes(': hb'))
    s.close()
    await waitFor(() => live.watchers.size === 0)
  })

  it('polls a ChatApi without followWorkers and sends the list again only when it changed', async () => {
    const fixture = new FixtureChatApi()
    api = fixture
    srv = await serve(fixture, { heartbeatMs: 1_000, indexPollMs: 30 })
    const s = await openStream(srv.port, '/chat/api/events')
    await s.until((x) => x.messages().length >= 1)
    await new Promise((r) => setTimeout(r, 120))
    expect(s.messages()).toHaveLength(1)
    fixture.setWorker('plain', { status: 'blocked', blockedKind: 'question' })
    await s.until((x) => x.messages().length >= 2)
    const latest = s.messages().at(-1)!.data as WorkersEvent
    expect(latest.type === 'workers' && latest.workers.find((w) => w.worker === 'plain')?.status).toBe('blocked')
    s.close()
  })

  it('refuses a cross-origin reader and anything but GET', async () => {
    api = new LiveIndexApi()
    srv = await serve(api)
    const cross = await call(srv.port, { path: '/chat/api/events', headers: { origin: 'http://evil.example' } })
    expect(cross.status).toBe(403)
    const post = await call(srv.port, { method: 'POST', path: '/chat/api/events' })
    expect(post.status).toBe(405)
    expect(post.headers['allow']).toBe('GET')
    // a worker named `events` keeps its own routes: /chat/api/events/<action>
    expect((await call(srv.port, { path: '/chat/api/events/snapshot' })).status).toBe(404)
  })
})
