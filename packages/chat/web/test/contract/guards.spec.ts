// Contract (Y28): the loopback, Host, same-origin and POST guards of plan P3 §3.3, tried on every POST route, with
// the refusal checked before the worker is looked up and before the api is called. Tests only; src is not edited.
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { POST_BODY_MAX } from '../../src/index.ts'
import { FixtureChatApi } from '../../src/dev/fixture-api.ts'
import { fakeAssets } from '../helpers.ts'
import { GOOD_BODY, POST_ROUTES, pageHeaders, raw, serveContract } from './support.ts'
import type { Served } from './support.ts'

let api: FixtureChatApi
let srv: Served

beforeAll(async () => {
  api = new FixtureChatApi()
  srv = await serveContract(api, { assetsDir: fakeAssets() })
})
afterAll(async () => {
  api.close()
  await srv.close()
})

const post = (path: string, extra: Record<string, string> = {}, body: string = GOOD_BODY) =>
  raw(srv.port, { method: 'POST', path, headers: pageHeaders(srv.port, extra), body })

/** Runs `fn` and answers how many api calls it caused. */
async function callsDuring(fn: () => Promise<unknown>): Promise<number> {
  const before = api.calls.length
  await fn()
  return api.calls.length - before
}

describe('same-origin guard on every POST route', () => {
  const foreign = (port: number) => [
    'http://evil.example',
    'null',
    `http://127.0.0.1:${port + 1}`,
    `http://localhost:${port}`,
    'http://127.0.0.1',
    `http://127.0.0.1:${port}.evil.example`,
  ]

  it.each(POST_ROUTES)('%s refuses every foreign Origin with 403 cross_origin and calls nothing', async (path) => {
    for (const origin of foreign(srv.port)) {
      let r: Awaited<ReturnType<typeof post>> | undefined
      expect(await callsDuring(async () => (r = await post(path, { origin })))).toBe(0)
      expect(r!.status, origin).toBe(403)
      expect(r!.json(), origin).toEqual({ error: 'cross_origin' })
    }
  })

  it.each(POST_ROUTES)('%s refuses Sec-Fetch-Site cross-site and same-site with 403 cross_site', async (path) => {
    for (const site of ['cross-site', 'same-site']) {
      const r = await post(path, { 'sec-fetch-site': site })
      expect(r.status, site).toBe(403)
      expect(r.json()).toEqual({ error: 'cross_site' })
    }
  })

  it('accepts the page own origin, an absent Origin, and Sec-Fetch-Site same-origin or none', async () => {
    const accepted: Record<string, string>[] = [{ origin: `http://127.0.0.1:${srv.port}` }, {}, { 'sec-fetch-site': 'same-origin' }, { 'sec-fetch-site': 'none' }]
    for (const extra of accepted) {
      const r = await post('/chat/api/demo/seen', extra, '{}')
      expect(r.status, JSON.stringify(extra)).toBe(200)
    }
  })
})

describe('POST header and media-type guard on every POST route', () => {
  it.each(POST_ROUTES)('%s refuses a missing or wrong x-ff-chat with 403 missing_header', async (path) => {
    for (const value of [undefined, '0', 'true', '', '11']) {
      const headers = pageHeaders(srv.port)
      if (value === undefined) delete headers['x-ff-chat']
      else headers['x-ff-chat'] = value
      let r: Awaited<ReturnType<typeof raw>> | undefined
      expect(await callsDuring(async () => (r = await raw(srv.port, { method: 'POST', path, headers, body: GOOD_BODY })))).toBe(0)
      expect(r!.status, String(value)).toBe(403)
      expect(r!.json()).toEqual({ error: 'missing_header' })
    }
  })

  it.each(POST_ROUTES)('%s refuses every non-JSON content type (the CSRF simple-request types first) with 415', async (path) => {
    const types = [undefined, 'text/plain', 'application/x-www-form-urlencoded', 'multipart/form-data; boundary=x', 'text/json', 'application/jsonp', 'application/json-seq']
    for (const type of types) {
      const headers = pageHeaders(srv.port)
      if (type === undefined) delete headers['content-type']
      else headers['content-type'] = type
      let r: Awaited<ReturnType<typeof raw>> | undefined
      expect(await callsDuring(async () => (r = await raw(srv.port, { method: 'POST', path, headers, body: GOOD_BODY })))).toBe(0)
      expect(r!.status, String(type)).toBe(415)
      expect(r!.json()).toEqual({ error: 'unsupported_media_type' })
    }
  })

  it('accepts JSON with a charset parameter and in any letter case', async () => {
    for (const type of ['application/json; charset=utf-8', 'Application/JSON', 'application/json ; charset=UTF-8']) {
      expect((await post('/chat/api/demo/seen', { 'content-type': type }, '{}')).status, type).toBe(200)
    }
  })
})

describe('body size guard on every POST route', () => {
  const big = JSON.stringify({ text: 'x', clientId: 'c-big', decision: 'allow', pad: 'p'.repeat(POST_BODY_MAX) })

  it.each(POST_ROUTES)('%s refuses a body above 64 KiB with 413, declared or streamed, and calls nothing', async (path) => {
    const declared = { 'content-length': String(Buffer.byteLength(big)) }
    const streamed = { 'transfer-encoding': 'chunked' }
    for (const extra of [declared, streamed]) {
      let r: Awaited<ReturnType<typeof post>> | undefined
      expect(await callsDuring(async () => (r = await post(path, extra, big)))).toBe(0)
      expect(r!.status, JSON.stringify(extra)).toBe(413)
      expect(r!.json()).toEqual({ error: 'payload_too_large' })
    }
  })

  it('takes a body of exactly 64 KiB and refuses one byte more', async () => {
    const shell = (pad: string) => JSON.stringify({ text: 'edge', clientId: 'c-edge', pad })
    const fill = POST_BODY_MAX - Buffer.byteLength(shell(''))
    const exact = shell('p'.repeat(fill))
    const over = shell('p'.repeat(fill + 1))
    expect(Buffer.byteLength(exact)).toBe(POST_BODY_MAX)
    const ok = await post('/chat/api/demo/send', { 'transfer-encoding': 'chunked' }, exact)
    expect(ok.status).toBe(200)
    expect(ok.json()).toEqual({ clientId: 'c-edge', state: 'accepted' })
    const refused = await post('/chat/api/demo/send', { 'transfer-encoding': 'chunked' }, over)
    expect(refused.status).toBe(413)
  })

  it('refuses a body that is not a JSON object with 400 bad_json on every POST route', async () => {
    for (const path of POST_ROUTES) {
      for (const body of ['[1,2]', 'null', '"text"', '42', '{"a":', 'not json']) {
        const r = await post(path, {}, body)
        expect(r.status, `${path} ${body}`).toBe(400)
        expect(r.json()).toEqual({ error: 'bad_json' })
      }
    }
  })
})

describe('guards answer before the worker is looked up', () => {
  it('a refused POST to an unknown worker is 403 or 415, never 404 (no worker-name oracle)', async () => {
    const path = '/chat/api/nobody/send'
    expect((await post(path, { origin: 'http://evil.example' })).status).toBe(403)
    expect((await post(path, { 'x-ff-chat': '0' })).status).toBe(403)
    expect((await post(path, { 'content-type': 'text/plain' })).status).toBe(415)
    expect((await post(path)).status).toBe(404)
  })

  it('a cross-origin read of an unknown worker snapshot or events is 403, never 404', async () => {
    for (const path of ['/chat/api/nobody/snapshot', '/chat/api/nobody/events', '/chat/api/workers']) {
      const r = await raw(srv.port, { path, headers: { host: `127.0.0.1:${srv.port}`, origin: 'http://evil.example' } })
      expect(r.status, path).toBe(403)
    }
  })
})

describe('loopback peer and Host', () => {
  it('refuses a request with no Host header with 403 bad_host', async () => {
    for (const path of ['/chat/demo', '/chat/api/workers', '/chat/', '/chat/api/demo/snapshot']) {
      const r = await raw(srv.port, { path })
      expect(r.status, path).toBe(403)
      expect(r.json()).toEqual({ error: 'bad_host' })
    }
  })

  it('refuses DNS-rebinding Host names that only look like loopback', async () => {
    const hosts = ['evil.example', `127.0.0.1.evil.example:${srv.port}`, `localhost.evil.example:${srv.port}`, `127.0.0.1.nip.io:${srv.port}`, '0.0.0.0', '10.0.0.1', '[::2]']
    for (const host of hosts) {
      const r = await raw(srv.port, { path: '/chat/demo', headers: { host } })
      expect(r.status, host).toBe(403)
      expect(r.json()).toEqual({ error: 'bad_host' })
    }
  })

  it('accepts every loopback Host spelling: 127.0.0.0/8, localhost in any case, [::1]', async () => {
    for (const host of [`127.0.0.1:${srv.port}`, `127.1.2.3:${srv.port}`, `LOCALHOST:${srv.port}`, `[::1]:${srv.port}`, 'localhost']) {
      expect((await raw(srv.port, { path: '/chat/demo', headers: { host } })).status, host).toBe(200)
    }
  })

  it('refuses a non-loopback peer with 403 not_loopback even when it sends a loopback Host, on every route kind', async () => {
    const lan = await serveContract(api, { assetsDir: fakeAssets() }, '192.168.1.20')
    try {
      for (const [method, path] of [['GET', '/chat/demo'], ['GET', '/chat/api/workers'], ['GET', '/chat/_/main-ABCDEFGH.js'], ['POST', '/chat/api/demo/seen']] as const) {
        let r: Awaited<ReturnType<typeof raw>> | undefined
        expect(await callsDuring(async () => (r = await raw(lan.port, { method, path, headers: pageHeaders(lan.port), body: method === 'POST' ? '{}' : undefined })))).toBe(0)
        expect(r!.status, path).toBe(403)
        expect(r!.json()).toEqual({ error: 'not_loopback' })
      }
    } finally {
      await lan.close()
    }
  })

  it('treats an IPv4-mapped loopback peer as loopback and an IPv4-mapped LAN peer as not', async () => {
    const mapped = await serveContract(api, { assetsDir: fakeAssets() }, '::ffff:127.0.0.1')
    const lan = await serveContract(api, { assetsDir: fakeAssets() }, '::ffff:10.1.2.3')
    try {
      expect((await raw(mapped.port, { path: '/chat/demo', headers: { host: `127.0.0.1:${mapped.port}` } })).status).toBe(200)
      expect((await raw(lan.port, { path: '/chat/demo', headers: { host: `127.0.0.1:${lan.port}` } })).status).toBe(403)
    } finally {
      await mapped.close()
      await lan.close()
    }
  })
})
