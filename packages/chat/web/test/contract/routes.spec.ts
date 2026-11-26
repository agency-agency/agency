// Contract (Y28): the route table of plan P3 §3.3. Unknown workers are 404 on every route, the wrong method is 405
// with an Allow header, path shapes outside the table are 404, and a worker is reached by its URL-encoded name.
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { FixtureChatApi } from '../../src/dev/fixture-api.ts'
import { fakeAssets } from '../helpers.ts'
import { EXACT_CSP, GOOD_BODY, POST_ROUTES, pageHeaders, raw, serveContract } from './support.ts'
import type { Served } from './support.ts'

let api: FixtureChatApi
let srv: Served

beforeAll(async () => {
  api = new FixtureChatApi()
  api.add({ worker: 'team/alpha one', id: 't20', status: 'idle', turn: 0, seenTurn: null, unseen: false, bound: false }, [])
  api.add({ worker: 'ünïcødé', id: 't21', status: 'idle', turn: 0, seenTurn: null, unseen: false, bound: false }, [])
  srv = await serveContract(api, { assetsDir: fakeAssets() })
})
afterAll(async () => {
  api.close()
  await srv.close()
})

const get = (path: string, method = 'GET') => raw(srv.port, { method, path, headers: { host: `127.0.0.1:${srv.port}` } })
const post = (path: string, body = GOOD_BODY) => raw(srv.port, { method: 'POST', path, headers: pageHeaders(srv.port), body })

describe('unknown worker', () => {
  it.each([
    ['GET', '/chat/api/nobody/snapshot'],
    ['GET', '/chat/api/nobody/events'],
    ['POST', '/chat/api/nobody/send'],
    ['POST', '/chat/api/nobody/interrupt'],
    ['POST', '/chat/api/nobody/seen'],
    ['POST', '/chat/api/nobody/approvals/ap-1'],
  ])('%s %s is 404 unknown_worker and calls nothing', async (method, path) => {
    const before = api.calls.length
    const r = method === 'GET' ? await get(path) : await post(path)
    expect(r.status).toBe(404)
    expect(r.json()).toEqual({ error: 'unknown_worker' })
    expect(r.headers['content-type']).toMatch(/^application\/json/)
    expect(api.calls.length).toBe(before)
  })

  it('the page of an unknown worker is a 404 HTML page under the same CSP, with the name escaped', async () => {
    const r = await get(`/chat/${encodeURIComponent('<img src=x onerror=alert(1)>')}`)
    expect(r.status).toBe(404)
    expect(r.headers['content-type']).toMatch(/^text\/html/)
    expect(r.headers['content-security-policy']).toBe(EXACT_CSP)
    expect(r.body).not.toContain('<img')
    expect(r.body).toContain('&lt;img src=x onerror=alert(1)&gt;')
  })

  it('a worker that ended (gone) is 404 on every route afterwards', async () => {
    const local = new FixtureChatApi()
    const s = await serveContract(local, { assetsDir: fakeAssets() })
    try {
      local.remove('plain')
      const routes: [string, string][] = [['GET', '/chat/plain'], ['GET', '/chat/api/plain/snapshot'], ['GET', '/chat/api/plain/events'], ['POST', '/chat/api/plain/send'], ['POST', '/chat/api/plain/seen']]
      for (const [method, path] of routes) {
        const r = await raw(s.port, { method, path, headers: pageHeaders(s.port), body: method === 'POST' ? GOOD_BODY : undefined })
        expect(r.status, path).toBe(404)
      }
    } finally {
      await s.close()
    }
  })
})

describe('method table', () => {
  it.each(POST_ROUTES)('GET %s is 405 with Allow: POST', async (path) => {
    for (const method of ['GET', 'HEAD', 'PUT', 'DELETE', 'PATCH']) {
      const r = await get(path, method)
      expect(r.status, method).toBe(405)
      expect(r.headers.allow, method).toBe('POST')
    }
  })

  it.each([
    ['/chat/api/demo/snapshot', 'GET, HEAD'],
    ['/chat/api/demo/events', 'GET'],
    ['/chat/api/workers', 'GET, HEAD'],
    ['/chat/demo', 'GET, HEAD'],
    ['/chat/', 'GET, HEAD'],
    ['/chat/_/main-ABCDEFGH.js', 'GET, HEAD'],
  ])('POST %s is 405 with Allow: %s and calls nothing', async (path, allow) => {
    const before = api.calls.length
    const r = await post(path)
    expect(r.status).toBe(405)
    expect(r.headers.allow).toBe(allow)
    expect(r.json()).toEqual({ error: 'method_not_allowed' })
    expect(api.calls.length).toBe(before)
  })

  it('HEAD on the events stream is 405 (a stream is GET only); HEAD on a JSON read is allowed', async () => {
    const head = await get('/chat/api/demo/events', 'HEAD')
    expect(head.status).toBe(405)
    expect(head.headers.allow).toBe('GET')
    const snap = await get('/chat/api/demo/snapshot', 'HEAD')
    expect(snap.status).toBe(200)
    expect(snap.body).toBe('')
  })
})

describe('path shapes', () => {
  it.each([
    '/chat/api/demo',
    '/chat/api/demo/',
    '/chat/api/demo/nothing',
    '/chat/api/demo/snapshot/extra',
    '/chat/api/demo/events/extra',
    '/chat/api/workers/extra',
    '/chat/api/',
    '/chat/api',
    '/chat/demo/extra',
    '/chatter',
    '/other/chat/demo',
  ])('GET %s is 404', async (path) => {
    expect((await get(path)).status).toBe(404)
  })

  it('approvals needs exactly one id segment: none, an empty one or two are 404', async () => {
    expect((await post('/chat/api/busy/approvals')).status).toBe(404)
    expect((await post('/chat/api/busy/approvals/')).status).toBe(404)
    expect((await post('/chat/api/busy/approvals/ap-1/extra')).status).toBe(404)
  })

  it('a path segment that is not valid percent-encoding is 400 bad_path', async () => {
    for (const path of ['/chat/%E0%A4%A', '/chat/api/%ZZ/snapshot', '/chat/api/demo%/send']) {
      const r = path.endsWith('/send') ? await post(path) : await get(path)
      expect(r.status, path).toBe(400)
      expect(r.json()).toEqual({ error: 'bad_path' })
    }
  })

  it('reaches a worker by its URL-encoded name, slash, space and non-ASCII included', async () => {
    for (const name of ['team/alpha one', 'ünïcødé']) {
      const enc = encodeURIComponent(name)
      const page = await get(`/chat/${enc}`)
      expect(page.status, name).toBe(200)
      const snap = await get(`/chat/api/${enc}/snapshot`)
      expect(snap.status, name).toBe(200)
      expect(snap.json().worker.worker).toBe(name)
      const seen = await post(`/chat/api/${enc}/seen`, '{}')
      expect(seen.status, name).toBe(200)
      expect(api.calls.at(-1)).toEqual({ method: 'seen', worker: name })
    }
  })

  it('a worker is also reached by its terminal address, and the api always gets the worker name', async () => {
    const r = await post('/chat/api/t1/interrupt', '{}')
    expect(r.status).toBe(200)
    expect(api.calls.at(-1)).toEqual({ method: 'interrupt', worker: 'demo' })
  })

  it('serves nothing outside the mount: a handler mounted at /chat answers 404 elsewhere, and a custom base moves every route', async () => {
    const moved = await serveContract(api, { assetsDir: fakeAssets(), base: '/floor/chat/' })
    try {
      const at = (path: string) => raw(moved.port, { path, headers: { host: `127.0.0.1:${moved.port}` } })
      expect((await at('/floor/chat/demo')).status).toBe(200)
      expect((await at('/floor/chat/api/demo/snapshot')).status).toBe(200)
      expect((await at('/chat/demo')).status).toBe(404)
      expect((await at('/floor/chat/demo')).body).toContain('data-base="/floor/chat"')
    } finally {
      await moved.close()
    }
  })
})
