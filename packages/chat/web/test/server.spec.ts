// The /chat HTTP surface over FixtureChatApi on node:http port 0: pages, CSP, assets, JSON routes, guards and errors.
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { CHAT_MESSAGE_MAX } from '@factory-floor/chat-model/api'
import { CHAT_CSP, ChatError, HistoryChangedError, errorStatus, mountChat } from '../src/index.ts'
import { FixtureChatApi } from '../src/dev/fixture-api.ts'
import { call, fakeAssets, postJson, serve } from './helpers.ts'
import type { Running } from './helpers.ts'

const EXACT_CSP =
  "default-src 'self'; script-src 'self' 'wasm-unsafe-eval'; style-src 'self'; connect-src 'self'; img-src 'self' data:; frame-ancestors 'none'"

let api: FixtureChatApi
let srv: Running

beforeAll(async () => {
  api = new FixtureChatApi()
  srv = await serve(api, { assetsDir: fakeAssets() })
})
afterAll(async () => {
  api.close()
  await srv.close()
})

describe('pages', () => {
  it('serves the worker page with the exact CSP of plan §3.3, the #chat mount and the hashed assets', async () => {
    const r = await call(srv.port, { path: '/chat/demo' })
    expect(r.status).toBe(200)
    expect(r.headers['content-security-policy']).toBe(EXACT_CSP)
    expect(CHAT_CSP).toBe(EXACT_CSP)
    expect(r.headers['x-content-type-options']).toBe('nosniff')
    expect(r.headers['content-type']).toMatch(/^text\/html/)
    expect(r.body).toMatch(/<main id="chat" data-base="\/chat" data-worker="demo">/)
    expect(r.body).toContain('<script type="module" src="/chat/_/main-ABCDEFGH.js"></script>')
    expect(r.body).toContain('href="/chat/_/chat-ABCDEFGH.css"')
    expect(r.body).not.toMatch(/<script>|<style>| on\w+=/)
  })

  it('lists the workers with their status as plain links on GET /chat/, blocked first (C13 order)', async () => {
    const r = await call(srv.port, { path: '/chat/' })
    expect(r.status).toBe(200)
    expect(r.headers['content-security-policy']).toBe(EXACT_CSP)
    expect(r.body).toContain('<a href="/chat/demo">demo</a> <span class="line">done · claude · turn 26 · unseen')
    expect(r.body).toContain('<a href="/chat/busy">busy</a> <span class="line">blocked (permission)')
    expect(r.body.indexOf('/chat/busy')).toBeLessThan(r.body.indexOf('/chat/demo'))
    // a client built before C13 has no index script in its manifest: the list stays plain links
    expect(r.body).not.toContain('<script')
    expect((await call(srv.port, { path: '/chat' })).status).toBe(200)
  })

  it('finds a worker by its terminal address too, and 404s an unknown one', async () => {
    const byId = await call(srv.port, { path: '/chat/t2' })
    expect(byId.status).toBe(200)
    expect(byId.body).toContain('data-worker="busy"')
    const missing = await call(srv.port, { path: '/chat/nobody' })
    expect(missing.status).toBe(404)
    expect(missing.body).toContain('No worker named nobody.')
  })

  it('escapes a worker name in the page', async () => {
    const odd = new FixtureChatApi()
    odd.add({ worker: '<b>"x"</b>', id: 't9', status: 'idle', turn: 0, seenTurn: null, unseen: false, bound: false }, [])
    const s = await serve(odd, { assetsDir: fakeAssets() })
    try {
      const r = await call(s.port, { path: `/chat/${encodeURIComponent('<b>"x"</b>')}` })
      expect(r.status).toBe(200)
      expect(r.body).toContain('data-worker="&lt;b&gt;&quot;x&quot;&lt;/b&gt;"')
      expect(r.body).not.toContain('<b>"x"</b>')
    } finally {
      await s.close()
    }
  })

  it('still serves the page with the CSP when the client is not built, and says so', async () => {
    const s = await serve(api, { assetsDir: '/nonexistent/chat-web-dist' })
    try {
      const r = await call(s.port, { path: '/chat/demo' })
      expect(r.status).toBe(200)
      expect(r.headers['content-security-policy']).toBe(EXACT_CSP)
      expect(r.body).toContain('not built')
      expect(r.body).not.toContain('<script')
    } finally {
      await s.close()
    }
  })
})

describe('assets', () => {
  it('serves a hashed asset with its type, nosniff and an immutable cache', async () => {
    const r = await call(srv.port, { path: '/chat/_/main-ABCDEFGH.js' })
    expect(r.status).toBe(200)
    expect(r.headers['content-type']).toBe('text/javascript; charset=utf-8')
    expect(r.headers['cache-control']).toContain('immutable')
    expect(r.headers['x-content-type-options']).toBe('nosniff')
    expect(r.body).toContain('console.log')
  })

  it.each([
    '/chat/_/secret.txt',
    '/chat/_/manifest.json',
    '/chat/_/..%2Fpackage.json',
    '/chat/_/%2e%2e%2fpackage.json',
    '/chat/_/../package.json',
    '/chat/_/a/b.js',
    '/chat/_/.hidden.js',
    '/chat/_/missing-ABCDEFGH.js',
  ])('refuses %s with 404', async (path) => {
    expect((await call(srv.port, { path })).status).toBe(404)
  })
})

describe('JSON routes', () => {
  it('GET /chat/api/workers returns the worker cards', async () => {
    const r = await call(srv.port, { path: '/chat/api/workers' })
    expect(r.status).toBe(200)
    expect(r.headers['cache-control']).toBe('no-store')
    expect(r.json().map((w: { worker: string }) => w.worker)).toEqual(['demo', 'busy', 'plain'])
  })

  it('GET snapshot returns the newest page and a cursor; before=<cursor> returns the page before it', async () => {
    const r = await call(srv.port, { path: '/chat/api/demo/snapshot' })
    expect(r.status).toBe(200)
    const snap = r.json()
    expect(snap.worker.worker).toBe('demo')
    expect(snap.conversation.turns).toHaveLength(12)
    expect(typeof snap.conversation.cursor).toBe('string')
    expect(snap.rev).toBe(1)
    const older = (await call(srv.port, { path: `/chat/api/demo/snapshot?before=${encodeURIComponent(snap.conversation.cursor)}&limit=5` })).json()
    expect(older.conversation.turns).toHaveLength(5)
    expect(older.conversation.turns.at(-1).ts < snap.conversation.turns[0].ts).toBe(true)
  })

  it('maps a stale cursor (HistoryChangedError) to 409 history_changed', async () => {
    const r = await call(srv.port, { path: '/chat/api/demo/snapshot?before=h-old%3A3' })
    expect(r.status).toBe(409)
    expect(r.json()).toEqual({ error: 'history_changed' })
  })

  it('refuses a bad limit and an empty cursor with 400', async () => {
    expect((await call(srv.port, { path: '/chat/api/demo/snapshot?limit=0' })).status).toBe(400)
    expect((await call(srv.port, { path: '/chat/api/demo/snapshot?limit=abc' })).status).toBe(400)
    expect((await call(srv.port, { path: '/chat/api/demo/snapshot?before=' })).status).toBe(400)
  })

  it.each([
    ['GET', '/chat/api/nobody/snapshot'],
    ['GET', '/chat/api/nobody/events'],
    ['POST', '/chat/api/nobody/send'],
    ['POST', '/chat/api/nobody/seen'],
    ['POST', '/chat/api/nobody/approvals/ap-1'],
  ])('%s %s for an unknown worker is 404 unknown_worker', async (method, path) => {
    const r = method === 'GET' ? await call(srv.port, { path }) : await postJson(srv.port, path, { text: 'x', clientId: 'c1', decision: 'allow' })
    expect(r.status).toBe(404)
    expect(r.json()).toEqual({ error: 'unknown_worker' })
  })

  it('answers 404 for an unknown route and 405 (with Allow) for the wrong method', async () => {
    expect((await call(srv.port, { path: '/chat/api/demo/nothing' })).status).toBe(404)
    expect((await call(srv.port, { path: '/chat/demo/extra' })).status).toBe(404)
    expect((await call(srv.port, { path: '/other' })).status).toBe(404)
    const get = await call(srv.port, { path: '/chat/api/demo/send' })
    expect(get.status).toBe(405)
    expect(get.headers.allow).toBe('POST')
    const post = await postJson(srv.port, '/chat/api/demo/snapshot', {})
    expect(post.status).toBe(405)
    expect((await postJson(srv.port, '/chat/demo', {})).status).toBe(405)
  })
})

describe('POST guard', () => {
  it('refuses a foreign Origin with 403 on every POST route', async () => {
    const before = api.calls.length
    for (const path of ['/chat/api/demo/send', '/chat/api/demo/interrupt', '/chat/api/demo/seen', '/chat/api/busy/approvals/ap-1']) {
      const r = await postJson(srv.port, path, { text: 'x', clientId: 'c1', decision: 'allow' }, { origin: 'http://evil.example' })
      expect(r.status, path).toBe(403)
      expect(r.json().error).toBe('cross_origin')
    }
    expect(api.calls.length).toBe(before)
  })

  it('accepts a same-origin Origin and an absent one', async () => {
    const same = await postJson(srv.port, '/chat/api/demo/seen', {}, { origin: `http://127.0.0.1:${srv.port}` })
    expect(same.status).toBe(200)
    expect((await postJson(srv.port, '/chat/api/demo/seen', {})).status).toBe(200)
  })

  it('refuses a cross-site Sec-Fetch-Site with 403', async () => {
    const r = await postJson(srv.port, '/chat/api/demo/seen', {}, { 'sec-fetch-site': 'cross-site' })
    expect(r.status).toBe(403)
    expect(r.json().error).toBe('cross_site')
  })

  it('refuses a POST without x-ff-chat: 1 with 403', async () => {
    const r = await call(srv.port, { method: 'POST', path: '/chat/api/demo/send', headers: { 'content-type': 'application/json' }, body: '{}' })
    expect(r.status).toBe(403)
    expect(r.json().error).toBe('missing_header')
    const wrong = await postJson(srv.port, '/chat/api/demo/send', {}, { 'x-ff-chat': 'yes' })
    expect(wrong.status).toBe(403)
  })

  it('refuses a non-JSON content type with 415', async () => {
    const r = await call(srv.port, { method: 'POST', path: '/chat/api/demo/send', headers: { 'content-type': 'text/plain', 'x-ff-chat': '1' }, body: '{}' })
    expect(r.status).toBe(415)
    const form = await call(srv.port, { method: 'POST', path: '/chat/api/demo/seen', headers: { 'content-type': 'application/x-www-form-urlencoded', 'x-ff-chat': '1' }, body: 'a=1' })
    expect(form.status).toBe(415)
  })

  it('refuses a body over 64 KiB with 413, declared or streamed', async () => {
    const big = JSON.stringify({ text: 'x'.repeat(70 * 1024), clientId: 'c-big' })
    const declared = await call(srv.port, {
      method: 'POST', path: '/chat/api/demo/send', body: big,
      headers: { 'content-type': 'application/json', 'x-ff-chat': '1', 'content-length': String(Buffer.byteLength(big)) },
    })
    expect(declared.status).toBe(413)
    const chunked = await call(srv.port, {
      method: 'POST', path: '/chat/api/demo/send', body: big,
      headers: { 'content-type': 'application/json', 'x-ff-chat': '1', 'transfer-encoding': 'chunked' },
    })
    expect(chunked.status).toBe(413)
    expect(api.calls.some((c) => (c.args as { clientId?: string } | undefined)?.clientId === 'c-big')).toBe(false)
  })

  it('refuses a body that is not a JSON object with 400', async () => {
    const r = await call(srv.port, { method: 'POST', path: '/chat/api/demo/send', headers: { 'content-type': 'application/json', 'x-ff-chat': '1' }, body: '[1,2' })
    expect(r.status).toBe(400)
  })
})

describe('loopback and Host', () => {
  it('refuses a non-loopback Host (DNS rebinding) with 403 on pages and API alike', async () => {
    for (const path of ['/chat/demo', '/chat/api/workers', '/chat/']) {
      const r = await call(srv.port, { path, headers: { host: 'evil.example:3182' } })
      expect(r.status, path).toBe(403)
    }
    expect((await call(srv.port, { path: '/chat/demo', headers: { host: `localhost:${srv.port}` } })).status).toBe(200)
  })

  it('accepts a Host listed in allowedHosts', async () => {
    const s = await serve(api, { assetsDir: fakeAssets(), allowedHosts: ['host.example'] })
    try {
      expect((await call(s.port, { path: '/chat/demo', headers: { host: 'host.example:3082' } })).status).toBe(200)
      expect((await call(s.port, { path: '/chat/demo', headers: { host: 'other.example' } })).status).toBe(403)
    } finally {
      await s.close()
    }
  })

  it('refuses a cross-origin read of the API with 403', async () => {
    const r = await call(srv.port, { path: '/chat/api/demo/snapshot', headers: { origin: 'http://evil.example' } })
    expect(r.status).toBe(403)
    const site = await call(srv.port, { path: '/chat/api/workers', headers: { 'sec-fetch-site': 'same-site' } })
    expect(site.status).toBe(403)
  })
})

describe('actions', () => {
  it('send returns the receipt and passes text, clientId and mode to the api', async () => {
    const r = await postJson(srv.port, '/chat/api/demo/send', { text: 'hello there', clientId: 'c-1', mode: 'steer' })
    expect(r.status).toBe(200)
    expect(r.json()).toEqual({ clientId: 'c-1', state: 'accepted' })
    expect(api.calls.at(-1)).toEqual({ method: 'send', worker: 'demo', args: { text: 'hello there', clientId: 'c-1', mode: 'steer' } })
  })

  it('send refuses text above CHAT_MESSAGE_MAX with 400 PROMPT_REFUSED, and an empty one with 400', async () => {
    const before = api.calls.length
    const long = await postJson(srv.port, '/chat/api/demo/send', { text: 'y'.repeat(CHAT_MESSAGE_MAX + 1), clientId: 'c-long' })
    expect(long.status).toBe(400)
    expect(long.json()).toEqual({ clientId: 'c-long', state: 'refused', reason: 'PROMPT_REFUSED' })
    const blank = await postJson(srv.port, '/chat/api/demo/send', { text: '  \n', clientId: 'c-blank' })
    expect(blank.status).toBe(400)
    expect(blank.json().state).toBe('refused')
    expect(api.calls.length).toBe(before)
  })

  it('send refuses a missing or odd clientId and an unknown mode', async () => {
    expect((await postJson(srv.port, '/chat/api/demo/send', { text: 'x' })).status).toBe(400)
    expect((await postJson(srv.port, '/chat/api/demo/send', { text: 'x', clientId: 'has space' })).status).toBe(400)
    expect((await postJson(srv.port, '/chat/api/demo/send', { text: 'x', clientId: 'c-2', mode: 'yell' })).status).toBe(400)
  })

  it('answers an approval, and 404s an unknown approval id, 400s a bad decision', async () => {
    expect((await postJson(srv.port, '/chat/api/busy/approvals/ap-1', { decision: 'maybe' })).status).toBe(400)
    const ok = await postJson(srv.port, '/chat/api/busy/approvals/ap-1', { decision: 'allow' })
    expect(ok.status).toBe(200)
    expect(api.calls.at(-1)).toEqual({ method: 'answer', worker: 'busy', args: { approvalId: 'ap-1', decision: 'allow' } })
    const again = await postJson(srv.port, '/chat/api/busy/approvals/ap-1', { decision: 'deny' })
    expect(again.status).toBe(404)
    expect(again.json()).toEqual({ error: 'unknown_approval' })
  })

  it('interrupt and seen call the api and answer ok', async () => {
    expect((await postJson(srv.port, '/chat/api/demo/interrupt', {})).json()).toEqual({ ok: true })
    expect(api.calls.at(-1)).toEqual({ method: 'interrupt', worker: 'demo' })
    const empty = await call(srv.port, { method: 'POST', path: '/chat/api/demo/seen', headers: { 'content-type': 'application/json', 'x-ff-chat': '1' } })
    expect(empty.status).toBe(200)
    expect(api.workers().find((w) => w.worker === 'demo')?.seenTurn).toBe(26)
  })

  it('maps an api failure to 500 internal without leaking its message', async () => {
    const broken = new FixtureChatApi()
    broken.markSeen = async () => {
      throw new Error('secret path /home/x/.claude')
    }
    const s = await serve(broken, { assetsDir: fakeAssets() })
    try {
      const r = await postJson(s.port, '/chat/api/demo/seen', {})
      expect(r.status).toBe(500)
      expect(r.body).toBe('{"error":"internal"}')
    } finally {
      await s.close()
    }
  })
})

describe('mount and error mapping', () => {
  it('mountChat registers the single prefix /chat and hands back the disposer', () => {
    const routes: { kind: string; path: string }[] = []
    const dispose = mountChat({ register: (r) => (routes.push(r), () => routes.splice(0)) }, api)
    expect(routes).toEqual([expect.objectContaining({ kind: 'prefix', path: '/chat' })])
    dispose()
    expect(routes).toEqual([])
  })

  it('errorStatus reads code, hc kind and the error class names', () => {
    expect(errorStatus(new HistoryChangedError())).toEqual({ status: 409, error: 'history_changed' })
    expect(errorStatus(Object.assign(new Error('x'), { name: 'HistoryChangedError' }))).toEqual({ status: 409, error: 'history_changed' })
    expect(errorStatus(new ChatError('unavailable'))).toEqual({ status: 503, error: 'unavailable' })
    expect(errorStatus(Object.assign(new Error('gone'), { kind: 'not_found' }))).toEqual({ status: 404, error: 'not_found' })
    expect(errorStatus(new Error('boom'))).toEqual({ status: 500, error: 'internal' })
    expect(errorStatus('nope')).toEqual({ status: 500, error: 'internal' })
  })
})
