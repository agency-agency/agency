// Contract (Y28): the headers every HTML and JSON answer carries, and the asset route that must never serve a file
// outside dist/client however the name is spelled or encoded.
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { FixtureChatApi } from '../../src/dev/fixture-api.ts'
import { EXACT_CSP, nestedAssets, pageHeaders, raw, serveContract } from './support.ts'
import type { Served } from './support.ts'

let api: FixtureChatApi
let srv: Served
let marker: string

beforeAll(async () => {
  api = new FixtureChatApi()
  const assets = nestedAssets()
  marker = assets.marker
  srv = await serveContract(api, { assetsDir: assets.dir })
})
afterAll(async () => {
  api.close()
  await srv.close()
})

const get = (path: string, method = 'GET') => raw(srv.port, { method, path, headers: { host: `127.0.0.1:${srv.port}` } })

describe('HTML answers', () => {
  it.each([
    ['/chat/demo', 200],
    ['/chat/busy', 200],
    ['/chat/t3', 200],
    ['/chat/', 200],
    ['/chat', 200],
    ['/chat/nobody', 404],
  ])('%s (%i) carries the exact CSP, nosniff, DENY framing, no-referrer and no-store', async (path, status) => {
    const r = await get(path)
    expect(r.status).toBe(status)
    expect(r.headers['content-type']).toBe('text/html; charset=utf-8')
    expect(r.headers['content-security-policy']).toBe(EXACT_CSP)
    expect(r.headers['x-content-type-options']).toBe('nosniff')
    expect(r.headers['x-frame-options']).toBe('DENY')
    expect(r.headers['referrer-policy']).toBe('no-referrer')
    expect(r.headers['cache-control']).toBe('no-store')
  })

  it('no HTML answer holds inline script, inline style or an event-handler attribute (the CSP needs none)', async () => {
    for (const path of ['/chat/demo', '/chat/busy', '/chat/', '/chat/nobody']) {
      const body = (await get(path)).body
      expect(body, path).not.toMatch(/<script(?![^>]*\bsrc=)[^>]*>/i)
      expect(body, path).not.toMatch(/<style\b|\sstyle=/i)
      expect(body, path).not.toMatch(/\son[a-z]+\s*=/i)
    }
  })

  it('HEAD on the page answers the same headers and no body', async () => {
    const r = await get('/chat/demo', 'HEAD')
    expect(r.status).toBe(200)
    expect(r.headers['content-security-policy']).toBe(EXACT_CSP)
    expect(r.body).toBe('')
  })
})

describe('JSON answers', () => {
  it('every JSON answer, success or refusal, is application/json, nosniff and no-store', async () => {
    const answers = [
      await get('/chat/api/workers'),
      await get('/chat/api/demo/snapshot'),
      await get('/chat/api/nobody/snapshot'),
      await get('/chat/api/demo/send'),
      await raw(srv.port, { path: '/chat/api/workers', headers: { host: 'evil.example' } }),
      await raw(srv.port, { method: 'POST', path: '/chat/api/demo/seen', headers: pageHeaders(srv.port), body: '{}' }),
      await raw(srv.port, { method: 'POST', path: '/chat/api/demo/seen', headers: pageHeaders(srv.port, { 'content-type': 'text/plain' }), body: '{}' }),
    ]
    for (const r of answers) {
      expect(r.headers['content-type'], `${r.status} ${r.body}`).toBe('application/json; charset=utf-8')
      expect(r.headers['x-content-type-options']).toBe('nosniff')
      expect(r.headers['cache-control']).toBe('no-store')
      expect(() => r.json()).not.toThrow()
    }
  })
})

describe('assets cannot escape dist/client', () => {
  it('serves the hashed files of dist/client', async () => {
    expect((await get('/chat/_/main-ABCDEFGH.js')).status).toBe(200)
    expect((await get('/chat/_/chat-ABCDEFGH.css')).status).toBe(200)
  })

  it.each([
    '/chat/_/../decoy-ABCDEFGH.js',
    '/chat/_/..%2Fdecoy-ABCDEFGH.js',
    '/chat/_/..%2fdecoy-ABCDEFGH.js',
    '/chat/_/%2e%2e%2fdecoy-ABCDEFGH.js',
    '/chat/_/%2E%2E%2Fdecoy-ABCDEFGH.js',
    '/chat/_/%2e%2e/decoy-ABCDEFGH.js',
    '/chat/_/.%2e%2fdecoy-ABCDEFGH.js',
    '/chat/_/%252e%252e%252fdecoy-ABCDEFGH.js',
    '/chat/_/..%5cdecoy-ABCDEFGH.js',
    '/chat/_/..%5Cdecoy-ABCDEFGH.js',
    '/chat/_/..\\decoy-ABCDEFGH.js',
    '/chat/_/%2Ftmp%2Fdecoy-ABCDEFGH.js',
    '/chat/_//etc/passwd',
    '/chat/_/main-ABCDEFGH.js%00.css',
    '/chat/_/main-ABCDEFGH.js%2F..%2F..%2Fdecoy-ABCDEFGH.js',
    '/chat/_/.',
    '/chat/_/',
    '/chat/_/manifest.json',
    '/chat/_/..%2Fmanifest.json',
    '/chat/_/%C0%AE%C0%AE%2Fdecoy-ABCDEFGH.js',
  ])('%s is refused (404, or 400 for invalid percent-encoding) and never serves a byte from outside', async (path) => {
    const r = await get(path)
    expect([400, 404]).toContain(r.status)
    expect(r.body).not.toContain(marker)
  })

  it('a traversal one level up through the mount itself (/chat/_/../_/...) stays in the route table', async () => {
    for (const path of ['/chat/_/..', '/chat/_/%2e%2e/_/main-ABCDEFGH.js', '/chat/x/../_/../../decoy-ABCDEFGH.js']) {
      const r = await get(path)
      expect(r.body, path).not.toContain(marker)
    }
  })
})
