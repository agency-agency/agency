// Derived from Norman-else/dsh-claude@e78e581 (MIT), src/http.ts
// Changed: new spec for the ported route discipline (the donor's route tests target its own routes).
/**
 * Route discipline coverage: trustedRequest on fake and real requests, the
 * unary wrapper (JSON headers, 405, 403, body cap, invalid JSON, budget 504,
 * disconnect abort), stream eviction and reopen, StreamRegistry directly,
 * registration checks, and removal through the returned disposer. Every server
 * is a WebServer on 127.0.0.1 port 0.
 */

import { once } from 'node:events'
import { request as httpRequest, type IncomingMessage, type OutgoingHttpHeaders, type ClientRequest } from 'node:http'
import { afterEach, describe, expect, it } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import WebServer from '../src/index.ts'
import {
  CLIENT_GRACE_MS, ROUTE_BUDGET_MS, StreamRegistry, clientBudgetMs, registerPluginRoute, trustedRequest,
  type PluginRoute, type PluginRouteIo,
} from '../src/route.ts'

let contexts: Context[] = []
let clients: ClientRequest[] = []

afterEach(async () => {
  for (const client of clients) client.destroy()
  clients = []
  const active = contexts
  contexts = []
  await Promise.all(active.map(context => context.fiber.dispose()))
})

async function startServer(): Promise<{ ctx: Context; port: number }> {
  const ctx = new Context()
  contexts.push(ctx)
  await ctx.plugin(WebServer, { host: '127.0.0.1', port: 0 })
  const port = ctx.webServer.port
  if (port === undefined) throw new Error('route test: the listener has not bound a port')
  return { ctx, port }
}

interface Reply { status: number; headers: IncomingMessage['headers']; body: string }

/** One request with full control of Host, Origin and the other headers (fetch cannot set Host). */
function send(port: number, path: string, init: { method?: string; headers?: OutgoingHttpHeaders; body?: string } = {}): Promise<Reply> {
  const { promise, resolve, reject } = Promise.withResolvers<Reply>()
  const headers: OutgoingHttpHeaders = { host: `127.0.0.1:${String(port)}`, ...init.headers }
  if (init.body !== undefined) headers['content-length'] = Buffer.byteLength(init.body)
  const client = httpRequest({ host: '127.0.0.1', port, path, method: init.method ?? 'GET', headers, agent: false }, (res) => {
    let body = ''
    res.setEncoding('utf8')
    res.on('data', (chunk: string) => { body += chunk })
    res.on('end', () => { resolve({ status: res.statusCode ?? 0, headers: res.headers, body }) })
  })
  client.on('error', reject)
  client.end(init.body)
  return promise
}

/** Open a streaming GET and resolve once its headers arrive; `ended` settles when the server ends it. */
async function openStream(port: number, path: string): Promise<{ client: ClientRequest; res: IncomingMessage; ended: Promise<void> }> {
  const client = httpRequest({ host: '127.0.0.1', port, path, headers: { host: `127.0.0.1:${String(port)}` }, agent: false })
  clients.push(client)
  client.on('error', () => {})
  client.end()
  const [res] = await once(client, 'response') as [IncomingMessage]
  res.resume()
  const ended = new Promise<void>((resolve) => { res.once('end', resolve) })
  return { client, res, ended }
}

/** Resolve when `signal` aborts (at once if it already has). */
function aborted(signal: AbortSignal): Promise<void> {
  if (signal.aborted) return Promise.resolve()
  return new Promise((resolve) => { signal.addEventListener('abort', () => { resolve() }, { once: true }) })
}

function fakeRequest(remoteAddress: string, headers: IncomingMessage['headers']): IncomingMessage {
  return { socket: { remoteAddress }, headers } as unknown as IncomingMessage
}

const ok: PluginRoute = {
  mode: 'unary', kind: 'exact', path: '/ok', methods: ['GET'], budget: 'fast',
  handler: async () => ({ status: 200, value: { ok: true } }),
}

describe('trustedRequest', () => {
  it('trusts a loopback request with a loopback Host and no Origin', () => {
    expect(trustedRequest(fakeRequest('127.0.0.1', { host: '127.0.0.1:3082' }))).toBe(true)
    expect(trustedRequest(fakeRequest('::1', { host: '[::1]:3082' }))).toBe(true)
    expect(trustedRequest(fakeRequest('::ffff:127.0.0.1', { host: 'localhost' }))).toBe(true)
  })

  it('refuses a request with no Host', () => {
    expect(trustedRequest(fakeRequest('127.0.0.1', {}))).toBe(false)
  })

  it('refuses a remote address whatever its headers say', () => {
    expect(trustedRequest(fakeRequest('10.0.0.5', { host: '127.0.0.1:3082' }))).toBe(false)
  })

  it('refuses a malformed Origin', () => {
    expect(trustedRequest(fakeRequest('127.0.0.1', { host: '127.0.0.1:3082', origin: 'not a url' }))).toBe(false)
  })

  it.each([
    ['Host 127.0.0.1:<port>, no Origin', (port: number) => ({ host: `127.0.0.1:${String(port)}` }), 200],
    ['Host localhost:<port>', (port: number) => ({ host: `localhost:${String(port)}` }), 200],
    ['Host evil.example', () => ({ host: 'evil.example' }), 403],
    ['Origin http://evil.example with a loopback Host', (port: number) => ({ host: `127.0.0.1:${String(port)}`, origin: 'http://evil.example' }), 403],
    ['Origin equal to the loopback Host', (port: number) => ({ host: `127.0.0.1:${String(port)}`, origin: `http://127.0.0.1:${String(port)}` }), 200],
    ['Origin on another loopback port', (port: number) => ({ host: `127.0.0.1:${String(port)}`, origin: `http://127.0.0.1:${String(port + 1)}` }), 403],
    ['sec-fetch-site: cross-site', (port: number) => ({ host: `127.0.0.1:${String(port)}`, 'sec-fetch-site': 'cross-site' }), 403],
  ] as const)('over HTTP: %s answers %i', async (_name, headers, status) => {
    const { ctx, port } = await startServer()
    registerPluginRoute(ctx, ok)
    const reply = await send(port, '/ok', { headers: headers(port) })
    expect(reply.status).toBe(status)
    if (status === 403) expect(JSON.parse(reply.body)).toEqual({ error: 'forbidden' })
  })
})

describe('budgets', () => {
  it('gives the client one grace period more than the server budget', () => {
    expect(ROUTE_BUDGET_MS).toEqual({ fast: 5_000, local: 45_000, remote: 150_000 })
    expect(clientBudgetMs('fast')).toBe(ROUTE_BUDGET_MS.fast + CLIENT_GRACE_MS)
    expect(clientBudgetMs('remote')).toBe(153_000)
  })
})

describe('registerPluginRoute: unary', () => {
  it('answers JSON with no-store and nosniff, and hands the handler its method and URL', async () => {
    const { ctx, port } = await startServer()
    registerPluginRoute(ctx, {
      mode: 'unary', kind: 'prefix', path: '/api/echo', methods: ['GET'], budget: 'fast',
      handler: async (io) => ({ status: 200, value: { method: io.method, path: io.url.pathname, q: io.url.searchParams.get('q') } }),
    })
    const reply = await send(port, '/api/echo/one?q=two')
    expect(reply.status).toBe(200)
    expect(reply.headers['content-type']).toBe('application/json; charset=utf-8')
    expect(reply.headers['cache-control']).toBe('no-store')
    expect(reply.headers['x-content-type-options']).toBe('nosniff')
    expect(JSON.parse(reply.body)).toEqual({ method: 'GET', path: '/api/echo/one', q: 'two' })
  })

  it('answers 405 to a method the route does not list, and 403 to an untrusted Host without calling the handler', async () => {
    const { ctx, port } = await startServer()
    let calls = 0
    registerPluginRoute(ctx, { ...ok, handler: async () => { calls += 1; return { status: 200, value: {} } } })
    const wrongMethod = await send(port, '/ok', { method: 'POST', body: '{}' })
    expect(wrongMethod.status).toBe(405)
    expect(JSON.parse(wrongMethod.body)).toEqual({ error: 'method not allowed' })
    const foreign = await send(port, '/ok', { headers: { host: 'evil.example' } })
    expect(foreign.status).toBe(403)
    expect(JSON.parse(foreign.body)).toEqual({ error: 'forbidden' })
    expect(calls).toBe(0)
  })

  it('reads a POST body once as JSON, answers 413 over the cap and 400 on invalid JSON', async () => {
    const { ctx, port } = await startServer()
    registerPluginRoute(ctx, {
      mode: 'unary', kind: 'exact', path: '/body', methods: ['POST'], budget: 'fast',
      handler: async (io) => ({ status: 200, value: await io.body() }),
    })
    registerPluginRoute(ctx, {
      mode: 'unary', kind: 'exact', path: '/small', methods: ['POST'], budget: 'fast',
      handler: async (io) => ({ status: 200, value: await io.body(16) }),
    })
    const parsed = await send(port, '/body', { method: 'POST', body: JSON.stringify({ title: 'a ticket', n: 3 }) })
    expect(parsed.status).toBe(200)
    expect(JSON.parse(parsed.body)).toEqual({ title: 'a ticket', n: 3 })
    const empty = await send(port, '/body', { method: 'POST', body: '' })
    expect(JSON.parse(empty.body)).toEqual({})
    const large = await send(port, '/small', { method: 'POST', body: JSON.stringify({ text: 'longer than sixteen bytes' }) })
    expect(large.status).toBe(413)
    expect(JSON.parse(large.body)).toMatchObject({ error: 'body-too-large' })
    const invalid = await send(port, '/body', { method: 'POST', body: '{not json' })
    expect(invalid.status).toBe(400)
    expect(typeof (JSON.parse(invalid.body) as { error: unknown }).error).toBe('string')
  })

  it('answers 504 with the budget class when the handler outlives its budget, and aborts the handler signal', async () => {
    const { ctx, port } = await startServer()
    let reason: unknown
    registerPluginRoute(ctx, {
      mode: 'unary', kind: 'exact', path: '/slow', methods: ['GET'], budget: 'fast',
      handler: async (io) => {
        let timer: ReturnType<typeof setTimeout> | undefined
        await Promise.race([aborted(io.signal), new Promise((resolve) => { timer = setTimeout(resolve, 2_000) })])
        clearTimeout(timer)
        reason = io.signal.reason
        return { status: 200, value: { late: true } }
      },
    }, { fast: 50, local: 50, remote: 50 })
    const reply = await send(port, '/slow')
    expect(reply.status).toBe(504)
    expect(JSON.parse(reply.body)).toEqual({ error: 'deadline', budget: 'fast', ms: 50 })
    await expect.poll(() => (reason as Error | undefined)?.name, { timeout: 2_000 }).toBe('TimeoutError')
  })

  it('aborts the handler signal when the client disconnects before the first answer', async () => {
    const { ctx, port } = await startServer()
    const entered = Promise.withResolvers<void>()
    const signalled = Promise.withResolvers<boolean>()
    registerPluginRoute(ctx, {
      mode: 'unary', kind: 'exact', path: '/hang', methods: ['GET'], budget: 'remote',
      handler: async (io: PluginRouteIo) => {
        entered.resolve()
        await aborted(io.signal)
        signalled.resolve(io.signal.aborted)
        return { status: 200, value: {} }
      },
    })
    const client = httpRequest({ host: '127.0.0.1', port, path: '/hang', headers: { host: `127.0.0.1:${String(port)}` }, agent: false })
    client.on('error', () => {})
    client.end()
    await entered.promise
    client.destroy()
    const timeout = new Promise<boolean>((resolve) => { setTimeout(() => { resolve(false) }, 2_000).unref() })
    expect(await Promise.race([signalled.promise, timeout])).toBe(true)
  })
})

describe('registerPluginRoute: stream', () => {
  it('evicts the oldest live stream past maxConcurrent and supersedes a reopen under the same key', async () => {
    const { ctx, port } = await startServer()
    registerPluginRoute(ctx, {
      mode: 'stream', kind: 'exact', path: '/events', methods: ['GET'], maxConcurrent: 2,
      streamKey: url => url.searchParams.get('k') ?? '',
      handler: async (res, io) => {
        res.writeHead(200, { 'content-type': 'text/plain; charset=utf-8' })
        res.write('open\n')
        await aborted(io.signal)
      },
    })
    const a = await openStream(port, '/events?k=a')
    const b = await openStream(port, '/events?k=b')
    const c = await openStream(port, '/events?k=c')
    await a.ended
    expect(b.res.complete).toBe(false)
    expect(c.res.complete).toBe(false)
    const b2 = await openStream(port, '/events?k=b')
    await b.ended
    expect(c.res.complete).toBe(false)
    expect(b2.res.complete).toBe(false)
  })

  it('answers 500 when a stream handler fails before writing headers', async () => {
    const { ctx, port } = await startServer()
    registerPluginRoute(ctx, {
      mode: 'stream', kind: 'exact', path: '/broken', methods: ['GET'], maxConcurrent: 1,
      streamKey: () => '',
      handler: async () => { throw new Error('no source') },
    })
    const reply = await send(port, '/broken')
    expect(reply.status).toBe(500)
    expect(JSON.parse(reply.body)).toEqual({ error: 'stream-failed' })
  })
})

describe('StreamRegistry', () => {
  it('keeps paths apart, evicts the oldest, closes a superseded key, and releases only its own entry', () => {
    const registry = new StreamRegistry()
    const closed: string[] = []
    registry.admit('/x', 'a', 2, () => { closed.push('x:a') })
    registry.admit('/y', 'a', 1, () => { closed.push('y:a') })
    const releaseB = registry.admit('/x', 'b', 2, () => { closed.push('x:b') })
    expect(closed).toEqual([])
    registry.admit('/x', 'c', 2, () => { closed.push('x:c') })
    expect(closed).toEqual(['x:a'])
    registry.admit('/x', 'b', 2, () => { closed.push('x:b2') })
    expect(closed).toEqual(['x:a', 'x:b'])
    // The superseded response releasing late must not drop its successor: /x
    // still holds c and b2, so a third arrival evicts c.
    releaseB()
    registry.admit('/x', 'd', 2, () => { closed.push('x:d') })
    expect(closed).toEqual(['x:a', 'x:b', 'x:c'])
  })
})

describe('registerPluginRoute: lifecycle', () => {
  it('removes the route when the returned disposer runs', async () => {
    const { ctx, port } = await startServer()
    let calls = 0
    const dispose = registerPluginRoute(ctx, { ...ok, handler: async () => { calls += 1; return { status: 200, value: {} } } })
    expect((await send(port, '/ok')).status).toBe(200)
    expect(calls).toBe(1)
    await dispose()
    expect((await send(port, '/ok')).status).toBe(404)
    expect(calls).toBe(1)
  })

  it('refuses a budget or a stream ceiling that cannot work at registration', async () => {
    const { ctx } = await startServer()
    expect(() => registerPluginRoute(ctx, ok, { fast: 0, local: 1, remote: 1 })).toThrow(/budget fast/)
    expect(() => registerPluginRoute(ctx, {
      mode: 'stream', kind: 'exact', path: '/none', methods: ['GET'], maxConcurrent: 0, streamKey: () => '',
      handler: async () => {},
    })).toThrow(/maxConcurrent/)
  })
})
