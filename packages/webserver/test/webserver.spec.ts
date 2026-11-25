// Derived from deepseek-ai/deepseek-harness@4b399c3 (MIT), packages/host/webserver/tests/webserver.spec.ts
// Changed: direct Context/WebServer plugin loading without Loader, no TLS tests, local PeerScope, defaultAuth and SSE disposal tests.
/**
 * WebServer coverage: boots WebServer directly via Cordis Context on 127.0.0.1
 * port 0 and exercises HTTP routing precedence, index injections and taps,
 * fallback-seat semantics, defaultAuth ('anonymous' vs 'required') and
 * webserver/authorize, per-request error containment, gzip, upgrades,
 * resources, readResource, SSE forced close on dispose, and bind-address
 * validation.
 */

import { once } from 'node:events'
import { connect, createServer as createTcpServer, type AddressInfo } from 'node:net'
import { Duplex } from 'node:stream'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import WebServer, {
  bindUrlHost, isLoopbackHost, normalizeBindAddress, renderIndexInjections, type Config, type PeerScope,
  type WebAuthRequest, type WebResource, type WebRoute,
} from '../src/index.ts'

// Cordis FiberState is a `declare const enum`, absent at runtime.
const FAILED = 3

let contexts: Context[] = []

afterEach(async () => {
  const active = contexts
  contexts = []
  await Promise.all(active.map(context => context.fiber.dispose()))
})

async function startServer(config: Partial<Config> = {}): Promise<Context> {
  const ctx = new Context()
  contexts.push(ctx)
  await ctx.plugin(WebServer, { host: '127.0.0.1', port: 0, ...config })
  return ctx
}

/** The port a started listener bound; a test that reads it before `listen` fails here. */
function boundPort(port: number | undefined): number {
  if (port === undefined) throw new Error('webserver test: the listener has not bound a port')
  return port
}

/** Write one raw request (fetch always sends Host) and collect the response text until the server closes. */
async function rawExchange(listenerPort: number | undefined, text: string): Promise<string> {
  const socket = connect(boundPort(listenerPort), '127.0.0.1')
  await once(socket, 'connect')
  const { promise, resolve, reject } = Promise.withResolvers<string>()
  let received = ''
  socket.setEncoding('utf8')
  socket.on('data', (chunk: string) => { received += chunk })
  socket.once('close', () => { resolve(received) })
  socket.once('error', reject)
  socket.write(text)
  try {
    return await promise
  } finally {
    socket.destroy()
  }
}

/** GET (by default) one path against the running server; returns status plus a body prefix. */
async function request(
  port: number | undefined,
  path: string,
  init?: RequestInit,
): Promise<{ status: number; body: string; headers: Headers }> {
  const response = await fetch(`http://127.0.0.1:${String(boundPort(port))}${path}`, init)
  return { status: response.status, body: (await response.text()).slice(0, 80), headers: response.headers }
}

/** Open one raw upgrade request and return after the handler writes its response. */
async function upgrade(listenerPort: number | undefined, path: string): Promise<ReturnType<typeof connect>> {
  const port = boundPort(listenerPort)
  const socket = connect(port, '127.0.0.1')
  await once(socket, 'connect')
  const response = once(socket, 'data')
  socket.write([
    `GET ${path} HTTP/1.1`,
    `Host: 127.0.0.1:${String(port)}`,
    'Connection: Upgrade',
    'Upgrade: dsh-test',
    '',
    '',
  ].join('\r\n'))
  const [data] = await response as [Buffer]
  expect(String(data)).toContain('101 Switching Protocols')
  return socket
}

describe('WebServer', () => {
  it('defaults config host to 127.0.0.1, port to 3082, and defaultAuth to anonymous', () => {
    expect(WebServer.Config({})).toEqual({
      host: '127.0.0.1',
      port: 3082,
      defaultAuth: 'anonymous',
      compression: 'none',
      compressionLevel: 1,
      compressionThresholdBytes: 1024,
    })
  })

  it('serves routes, upgrades, and fallback registered without auth when defaultAuth is anonymous', async () => {
    const ctx = await startServer()
    const server = ctx.webServer
    let routePeer: PeerScope | undefined = { id: 'sentinel', signal: new AbortController().signal }
    let upgradePeer: PeerScope | undefined = { id: 'sentinel', signal: new AbortController().signal }
    let fallbackPeer: PeerScope | undefined = { id: 'sentinel', signal: new AbortController().signal }

    server.register({
      kind: 'exact',
      path: '/open',
      handler: (_req, res, peer) => {
        routePeer = peer
        res.end('open')
      },
    })
    server.registerUpgrade({
      path: '/ws',
      handler: (_req, socket, _head, peer) => {
        upgradePeer = peer
        socket.end('HTTP/1.1 101 Switching Protocols\r\nConnection: Upgrade\r\nUpgrade: dsh-test\r\n\r\n')
      },
    })
    server.registerFallback((_req, res, peer) => {
      fallbackPeer = peer
      res.end('fallback')
    })

    expect(await request(server.port, '/open')).toMatchObject({ status: 200, body: 'open' })
    expect(routePeer).toBeUndefined()
    expect(await request(server.port, '/anything')).toMatchObject({ status: 200, body: 'fallback' })
    expect(fallbackPeer).toBeUndefined()
    const upgraded = await rawExchange(server.port,
      'GET /ws HTTP/1.1\r\nHost: localhost\r\nConnection: Upgrade\r\nUpgrade: dsh-test\r\n\r\n')
    expect(upgraded).toContain('101 Switching Protocols')
    expect(upgradePeer).toBeUndefined()
  })

  it('refuses routes, upgrades, and fallback registered without auth when defaultAuth is required and no authorizer is present', async () => {
    const ctx = await startServer({ defaultAuth: 'required' })
    const server = ctx.webServer
    const reached = vi.fn<WebRoute['handler']>((_req, res) => { res.end('unexpected') })
    server.register({ kind: 'exact', path: '/closed', handler: reached })
    server.registerUpgrade({ path: '/ws', handler: () => { throw new Error('must not dispatch') } })
    server.registerFallback(reached)

    expect(await request(server.port, '/closed')).toMatchObject({ status: 503, body: 'authentication unavailable' })
    expect(await request(server.port, '/fallback')).toMatchObject({ status: 503, body: 'authentication unavailable' })
    const upgraded = await rawExchange(server.port,
      'GET /ws HTTP/1.1\r\nHost: localhost\r\nConnection: Upgrade\r\nUpgrade: dsh-test\r\n\r\n')
    expect(upgraded).toContain('503 Service Unavailable')
    expect(reached).not.toHaveBeenCalled()
  })

  it.each([401, 403, 503] as const)('marks HTTP and upgrade admission refusals %s as non-cacheable', async (status) => {
    const ctx = await startServer({ defaultAuth: 'required' })
    const handler = vi.fn()
    ctx.webServer.register({ kind: 'exact', path: '/private', handler })
    ctx.webServer.registerUpgrade({ path: '/private', handler })
    ctx.on('webserver/authorize', () => ({ kind: 'deny', status }))

    const response = await request(ctx.webServer.port, '/private')
    expect(response.status).toBe(status)
    expect(response.headers.get('cache-control')).toBe('no-store')
    const upgraded = await rawExchange(ctx.webServer.port,
      'GET /private HTTP/1.1\r\nHost: localhost\r\nConnection: Upgrade\r\nUpgrade: dsh-test\r\n\r\n')
    expect(upgraded).toMatch(new RegExp(`^HTTP/1.1 ${String(status)} `, 'u'))
    expect(upgraded).toContain('\r\nCache-Control: no-store\r\n')
    expect(handler).not.toHaveBeenCalled()
  })

  it('authenticates matched HTTP routes once and forwards the admitted Peer', async () => {
    const ctx = await startServer({ defaultAuth: 'required' })
    const server = ctx.webServer
    const abort = new AbortController()
    const peer: PeerScope = { id: 'route-auth', signal: abort.signal }
    const reached: (PeerScope | undefined)[] = []
    const handler: WebRoute['handler'] = (_req, res, admitted) => { reached.push(admitted); res.end('allowed') }
    server.register({ kind: 'exact', path: '/private', handler })
    server.register({ kind: 'prefix', path: '/public', auth: 'anonymous', handler })
    server.register({ kind: 'exact', path: '/public/secret', auth: 'deny', handler })
    expect(await request(server.port, '/private')).toMatchObject({ status: 503, body: 'authentication unavailable' })
    expect((await request(server.port, '/public')).status).toBe(200)
    expect(reached).toEqual([undefined])
    const seen: WebAuthRequest[] = []
    const listener = ctx.plugin({ apply(scope: Context) {
      scope.on('webserver/authorize', (incoming, policy) => {
        seen.push(incoming)
        if (policy === 'anonymous') return { kind: 'allow' }
        if (incoming.headers instanceof Headers || incoming.headers.authorization !== 'Bearer valid') return { kind: 'deny', status: 401 }
        return { kind: 'allow', peer }
      })
    } })
    await listener
    const later = vi.fn(() => ({ kind: 'deny' as const, status: 403 as const }))
    const removeLater = ctx.on('webserver/authorize', later)
    expect((await request(server.port, '/missing')).status).toBe(404)
    expect(await request(server.port, '/public/secret')).toMatchObject({ status: 403, body: 'forbidden' })
    expect(seen).toHaveLength(0)
    expect((await request(server.port, '/private')).status).toBe(401)
    expect((await request(server.port, '/private', { headers: { authorization: 'Bearer valid' } })).status).toBe(200)
    expect(reached.at(-1)).toBe(peer)
    expect(seen.at(-1)).toMatchObject({ method: 'GET', transport: 'http' })
    expect(seen.at(-1)?.url.pathname).toBe('/private')
    expect(seen.at(-1)?.socket?.destroyed).toBe(false)
    expect(later).not.toHaveBeenCalled()
    abort.abort()
    expect((await request(server.port, '/private', { headers: { authorization: 'Bearer valid' } })).status).toBe(401)
    await listener.dispose()
    removeLater()
    expect(await request(server.port, '/private')).toMatchObject({ status: 503, body: 'authentication unavailable' })
  })

  it('resolves selectors for resources and fallback while trusting explicit in-process Peers', async () => {
    const ctx = await startServer({ defaultAuth: 'required' })
    const server = ctx.webServer
    const peer: PeerScope = { id: 'resource-auth', signal: new AbortController().signal }
    const resource = vi.fn(async (_request: Request, admitted?: PeerScope) => {
      expect(admitted).toBe(peer)
      return new Response('resource')
    })
    server.register({ kind: 'exact', path: '/resource', resource, auth: incoming => incoming.url.searchParams.has('deny') ? 'deny' : 'required' })
    const authorize = vi.fn(() => ({ kind: 'allow' as const, peer }))
    ctx.on('webserver/authorize', authorize)
    expect(await request(server.port, '/resource', { method: 'HEAD' })).toMatchObject({ status: 200, body: '' })
    expect(authorize).toHaveBeenCalledTimes(1)
    expect(resource).toHaveBeenCalledTimes(1)
    const direct = await server.readResource(new Request('http://reader.invalid/resource', { headers: { authorization: 'invalid' } }), peer)
    expect(await direct.text()).toBe('resource')
    expect(authorize).toHaveBeenCalledTimes(1)
    expect((await server.readResource(new Request('http://reader.invalid/resource?deny'), peer)).status).toBe(403)
    expect((await request(server.port, '/resource?deny', { method: 'HEAD' })).status).toBe(403)
    expect(resource).toHaveBeenCalledTimes(2)
    expect(authorize).toHaveBeenCalledTimes(1)
    const release = server.registerFallback({ auth: incoming => incoming.url.pathname === '/blocked' ? 'deny' : 'required', resource })
    expect((await request(server.port, '/fallback')).body).toBe('resource')
    expect((await request(server.port, '/blocked')).status).toBe(403)
    release()
  })

  it('requires admission for bare fallback handlers and rejects an allow without a required Peer', async () => {
    const ctx = await startServer({ defaultAuth: 'required' })
    const reached = vi.fn<WebRoute['handler']>((_req, res) => { res.end('unexpected') })
    ctx.webServer.registerFallback(reached)
    expect((await request(ctx.webServer.port, '/fallback')).status).toBe(503)
    const stop = ctx.on('webserver/authorize', () => ({ kind: 'allow' }))
    expect((await request(ctx.webServer.port, '/fallback')).status).toBe(503)
    stop()
    ctx.on('webserver/authorize', () => { throw new Error('authorization failed') })
    expect((await request(ctx.webServer.port, '/fallback')).status).toBe(400)
    expect(reached).not.toHaveBeenCalled()
  })

  it('authorizes upgrade routes before dispatch and forwards their Peer', async () => {
    const ctx = await startServer({ defaultAuth: 'required' })
    const server = ctx.webServer
    const peer: PeerScope = { id: 'upgrade-auth', signal: new AbortController().signal }
    const stages: string[] = []
    const removeMiddleware = ctx.on('webserver/upgrade', async (_request, _socket, _head, incomingPeer, next) => {
      expect(incomingPeer).toBe(peer)
      stages.push('before')
      await next()
      stages.push('after')
    })
    let admitted: PeerScope | undefined
    server.registerUpgrade({ path: '/private', handler(_req, socket, _head, incoming) {
      admitted = incoming
      stages.push('handler')
      socket.end('HTTP/1.1 101 Switching Protocols\r\nConnection: Upgrade\r\nUpgrade: dsh-test\r\n\r\n')
    } })
    server.registerUpgrade({ path: '/denied', auth: 'deny', handler() { throw new Error('must not dispatch') } })
    const exchange = (path: string) => rawExchange(server.port, `GET ${path} HTTP/1.1\r\nHost: localhost\r\nConnection: Upgrade\r\nUpgrade: dsh-test\r\n\r\n`)
    expect(await exchange('/private')).toContain('503 Service Unavailable')
    expect(await exchange('/denied')).toContain('403 Forbidden')
    expect(await exchange('/missing')).toBe('')
    const reject = ctx.on('webserver/authorize', () => ({ kind: 'deny', status: 401 }))
    expect(await exchange('/private')).toContain('401 Unauthorized')
    expect(stages).toEqual([])
    reject()
    let incoming: WebAuthRequest | undefined
    const allow = ctx.on('webserver/authorize', (req) => { incoming = req; return { kind: 'allow', peer } })
    expect(await exchange('/private?x=1')).toContain('101 Switching Protocols')
    expect(admitted).toBe(peer)
    expect(stages).toEqual(['before', 'handler', 'after'])
    removeMiddleware()
    const veto = ctx.on('webserver/upgrade', async (_req, socket) => { socket.end('HTTP/1.1 409 Conflict\r\n\r\n') })
    expect(await exchange('/private?x=1')).toContain('409 Conflict')
    expect(stages).toEqual(['before', 'handler', 'after'])
    veto()
    expect(incoming?.url.search).toBe('?x=1')
    expect(incoming?.transport).toBe('upgrade')
    await vi.waitFor(() => { expect(incoming?.signal?.aborted).toBe(true) })
    allow()
    ctx.on('webserver/authorize', () => { throw new Error('upgrade authorization failed') })
    expect(await exchange('/private')).toBe('')
  })

  it('propagates HTTP cancellation to authorization and the resource without reauthenticating', async () => {
    const ctx = await startServer()
    const cancelled = Promise.withResolvers<undefined>()
    let admissionSignal: AbortSignal | undefined
    let resourceSignal: AbortSignal | undefined
    ctx.on('webserver/authorize', (incoming) => { admissionSignal = incoming.signal; return { kind: 'allow' } })
    ctx.webServer.register({ kind: 'exact', path: '/stream', auth: 'anonymous', resource: async (incoming) => {
      resourceSignal = incoming.signal
      return new Response(new ReadableStream<Uint8Array>({
        start(controller) { controller.enqueue(new TextEncoder().encode('ready')) },
        cancel() { cancelled.resolve(undefined) },
      }))
    } })
    const abort = new AbortController()
    const response = await fetch(`${ctx.webServer.getOrigin()}/stream`, { signal: abort.signal })
    await response.body!.getReader().read()
    expect(admissionSignal?.aborted).toBe(false)
    abort.abort()
    await cancelled.promise
    expect(admissionSignal?.aborted).toBe(true)
    expect(resourceSignal?.aborted).toBe(true)
  })

  it('contains selector failures and never dispatches a synchronously closed request', async () => {
    const ctx = await startServer()
    const server = ctx.webServer
    const handler = vi.fn<WebRoute['handler']>((_req, res) => { res.end('unexpected') })
    server.register({ kind: 'exact', path: '/throws', auth() { throw new Error('selector failed') }, handler })
    expect((await request(server.port, '/throws')).status).toBe(400)
    server.register({ kind: 'exact', path: '/closed', auth: 'anonymous', handler })
    let closeRequest = (): void => {}
    ctx.on('webserver/request', async (req, _res, next) => { closeRequest = () => { req.socket.destroy() }; await next() })
    ctx.on('webserver/authorize', () => { closeRequest(); return { kind: 'allow' } })
    expect(await rawExchange(server.port, 'GET /closed HTTP/1.1\r\nHost: localhost\r\nConnection: close\r\n\r\n')).toBe('')
    expect(handler).not.toHaveBeenCalled()
  })

  it('dispatches anonymous upgrades without a provider and contains selector and handler failures', async () => {
    const ctx = await startServer()
    const server = ctx.webServer
    const exchange = (path: string) => rawExchange(server.port, `GET ${path} HTTP/1.1\r\nHost: localhost\r\nConnection: Upgrade\r\nUpgrade: dsh-test\r\n\r\n`)
    server.registerUpgrade({ path: '/public', auth: 'anonymous', handler(_req, socket, _head, peer) {
      expect(peer).toBeUndefined()
      socket.end('HTTP/1.1 101 Switching Protocols\r\nConnection: Upgrade\r\nUpgrade: dsh-test\r\n\r\n')
    } })
    expect(await exchange('/public')).toContain('101 Switching Protocols')
    server.registerUpgrade({ path: '/selector', auth() { throw new Error('upgrade selector failed') }, handler() {} })
    server.registerUpgrade({ path: '/sync', auth: 'anonymous', handler() { throw new Error('sync upgrade failed') } })
    server.registerUpgrade({ path: '/async', auth: 'anonymous', async handler() { throw new Error('async upgrade failed') } })
    for (const path of ['/selector', '/sync', '/async']) expect(await exchange(path)).toBe('')
    expect(await exchange('http://[')).toBe('')
  })

  it('does not dispatch upgrades destroyed during synchronous admission', async () => {
    const ctx = await startServer()
    const handler = vi.fn()
    ctx.webServer.registerUpgrade({ path: '/closed', auth: 'anonymous', handler })
    const socket = new Duplex({ read() {}, write(_chunk, _encoding, callback) { callback() } })
    const closed = once(socket, 'close')
    ctx.on('webserver/authorize', (incoming) => {
      expect(incoming.socket).toBe(socket)
      socket.destroy()
      return { kind: 'allow' }
    })
    const server = Reflect.get(ctx.webServer, 'server') as { emit(event: 'upgrade', req: object, socket: Duplex, head: Buffer): boolean }
    server.emit('upgrade', { url: '/closed', method: 'GET', headers: {} }, socket, Buffer.alloc(0))
    await closed
    expect(handler).not.toHaveBeenCalled()
  })

  it('runs HTTP middleware before dispatch and delegates only through next', async () => {
    const ctx = await startServer()
    const server = ctx.webServer
    const calls: string[] = []
    server.register({ auth: 'anonymous', kind: 'exact', path: '/resource', resource: async () => {
      calls.push('resource')
      return new Response('resource')
    } })
    const middleware = ctx.plugin({ apply(scope: Context) {
      scope.on('webserver/request', async (req, res, next) => {
        calls.push('before')
        if (req.url === '/exchange') {
          res.writeHead(303, { location: './', 'set-cookie': 'fixture=valid' })
          res.end()
          return
        }
        await next()
        calls.push('after')
      })
    } })
    await middleware
    expect((await request(server.port, '/resource')).body).toBe('resource')
    expect(calls).toEqual(['before', 'resource', 'after'])
    calls.length = 0
    const response = await fetch(`http://127.0.0.1:${String(server.port)}/exchange`, { redirect: 'manual' })
    expect(response.status).toBe(303)
    expect(response.headers.get('set-cookie')).toBe('fixture=valid')
    await response.text()
    expect(calls).toEqual(['before'])
    calls.length = 0
    const peer: PeerScope = { id: 'mw', signal: new AbortController().signal }
    expect(await (await server.readResource(new Request('http://reader.invalid/resource'), peer)).text()).toBe('resource')
    expect(calls).toEqual(['resource'])
    await middleware.dispose()
    calls.length = 0
    expect((await request(server.port, '/resource')).body).toBe('resource')
    expect(calls).toEqual(['resource'])
  })

  it('contains synchronous middleware failures before reaching the route', async () => {
    const ctx = await startServer()
    let reached = false
    ctx.webServer.register({ auth: 'anonymous', kind: 'exact', path: '/guarded', handler(_req, res) {
      reached = true
      res.end('unexpected')
    } })
    ctx.on('webserver/request', () => { throw new Error('middleware failed') })
    expect((await request(ctx.webServer.port, '/guarded')).status).toBe(400)
    expect(reached).toBe(false)
  })

  it('accepts one concrete IP literal, keeping an IPv6 zone for listen', () => {
    for (const host of ['127.0.0.1', '10.1.2.3', '0.1.2.3', '::1', 'fd00::1', '::ffff:10.1.2.3', '::ffff:0.1.2.3', '0:0:0:0:0:0:0:1', 'fe80::1%lo', '::0.0.0.1', '::0.0.0.1%lo', '::127.0.0.1']) {
      expect(WebServer.Config({ host, port: 0 }).host).toBe(host)
    }
  })

  it('rejects every wildcard spelling by address value, not by text', () => {
    // Every spelling node:net accepts that parses to the unspecified address:
    // IPv4 any, IPv6 any in long and short forms, IPv4-compatible, and the
    // IPv4-mapped forms of IPv4 any, with or without a zone.
    for (const host of [
      '0.0.0.0', '::', '::0', '0000::', '0::', '0:0:0:0:0:0:0:0', '::0.0.0.0', '::0.0.0.0%lo', '::%lo',
      '::ffff:0.0.0.0', '::ffff:0:0', '::ffff:0000:0000', '0:0:0:0:0:ffff:0:0',
      '0:0:0:0:0:ffff:0.0.0.0', '::ffff:0.0.0.0%eth0',
    ]) {
      expect(() => WebServer.Config({ host, port: 0 })).toThrow(
        /is an unspecified \(wildcard\) address, which is not supported/,
      )
    }
    for (const host of ['localhost', 'example.com', '*', '[::]', '[fd00::1]', '10.1.2.3/8']) {
      expect(() => WebServer.Config({ host, port: 0 }))
        .toThrow(/is not a concrete IPv4 or IPv6 address literal/)
    }
  })

  it('denies the IPv4-mapped wildcard through plugin load, not only the schema', async () => {
    const ctx = new Context()
    contexts.push(ctx)
    const fiber = ctx.plugin(WebServer, { host: '::ffff:0.0.0.0', port: 0 })
    await expect(fiber).rejects.toThrow(/is an unspecified \(wildcard\) address/)
    expect(fiber.state).toBe(FAILED)
  })

  it('classifies loopback bind addresses from the parsed value, including mapped and zone forms', () => {
    for (const host of ['127.0.0.1', '127.8.9.10', '127.5.5.5', '::1', '0:0:0:0:0:0:0:1', '::ffff:127.0.0.1', '::ffff:7f00:1', '::1%lo', '::0.0.0.1', '::0.0.0.1%lo']) {
      expect(isLoopbackHost(host)).toBe(true)
    }
    // A dotted-quad tail is the address's own low 32 bits, never an IPv4 tail:
    // ::127.0.0.1 is the unrelated IPv6 address ::7f00:1, not IPv4 loopback.
    for (const host of ['10.1.2.3', '::ffff:10.1.2.3', 'fd00::1', 'fe80::1%lo', '::2', 'localhost', '::127.0.0.1', '::127.0.0.1%lo', '::0.0.0.2']) {
      expect(isLoopbackHost(host)).toBe(false)
    }
  })

  it('reads a dotted-quad IPv6 tail as the address it names', () => {
    const rows: [string, string][] = [
      ['::0.0.0.1', '::1'],
      ['::0.0.0.1%lo', '::1'],
      ['::127.0.0.1', '::7f00:1'],
      ['::1', '::1'],
      ['10.1.2.3', '10.1.2.3'],
      // Genuinely IPv4-mapped literals keep their IPv4 form for a browser URL.
      ['::ffff:127.0.0.1', '127.0.0.1'],
      ['::ffff:7f00:1', '127.0.0.1'],
      ['::ffff:10.1.2.3', '10.1.2.3'],
    ]
    for (const [host, text] of rows) expect(normalizeBindAddress(host)).toBe(text)
    expect(() => normalizeBindAddress('localhost')).toThrow(/is not a concrete IPv4 or IPv6 address literal/)
  })

  it('writes bind addresses in their URL host form', () => {
    const rows: [string, string | undefined][] = [
      ['127.0.0.1', '127.0.0.1'],
      ['::ffff:127.0.0.1%lo', '127.0.0.1'],
      ['::1', '[::1]'],
      ['::0.0.0.1%lo', '[::1]'],
      ['10.1.2.3', '10.1.2.3'],
      ['fd00::1', '[fd00::1]'],
      // A zone selects an interface and no URL can carry it; only a loopback zone is redundant.
      ['fe80::1%eth0', undefined],
      ['::127.0.0.1%lo', undefined],
    ]
    for (const [host, text] of rows) expect(bindUrlHost(host)).toBe(text)
  })

  it('reports no origin before binding or for a bind address that no URL can express', () => {
    expect(() => new WebServer(new Context(), WebServer.Config({ host: '127.0.0.1', port: 0 })).getOrigin())
      .toThrow('webserver: origin read before the listener bound a port')
    expect(() => new WebServer(new Context(), WebServer.Config({ host: 'fe80::1%eth0', port: 0 })).getOrigin())
      .toThrow('webserver: bind address "fe80::1%eth0" carries an interface zone id, which no URL can express')
  })

  it('applies gzip only to eligible socket-backed HTTP responses', async () => {
    expect(WebServer.Config({ host: '127.0.0.1', port: 0 })).toEqual({
      host: '127.0.0.1',
      port: 0,
      defaultAuth: 'anonymous',
      compression: 'none',
      compressionLevel: 1,
      compressionThresholdBytes: 1024,
    })
    expect(() => WebServer.Config({
      host: '127.0.0.1', port: 0, compressionLevel: 10,
    })).toThrow()

    const ctx = await startServer({
      compression: 'gzip',
      compressionLevel: 1,
      compressionThresholdBytes: 16,
    })
    const server = ctx.webServer
    const body = 'compressible response '.repeat(8)
    server.register({
      auth: 'anonymous',
      kind: 'exact',
      path: '/text',
      handler: (_req, res) => {
        res.writeHead(200, {
          'content-type': 'text/plain; charset=utf-8',
          'content-length': String(Buffer.byteLength(body)),
        })
        res.end(body)
      },
    })
    server.register({
      auth: 'anonymous',
      kind: 'exact',
      path: '/stream',
      handler: (_req, res) => {
        res.writeHead(200, { 'content-type': 'application/json' })
        res.write(body.slice(0, 40))
        res.end(body.slice(40))
      },
    })
    server.register({
      auth: 'anonymous',
      kind: 'exact',
      path: '/small',
      handler: (_req, res) => {
        res.writeHead(200, { 'content-type': 'text/plain', 'content-length': '5' })
        res.end('small')
      },
    })
    server.register({
      auth: 'anonymous',
      kind: 'exact',
      path: '/events',
      handler: (_req, res) => {
        res.writeHead(200, { 'content-type': 'text/event-stream' })
        res.end(body)
      },
    })
    server.register({
      auth: 'anonymous',
      kind: 'exact',
      path: '/archive',
      handler: (_req, res) => {
        res.writeHead(200, { 'content-type': 'application/gzip' })
        res.end(body)
      },
    })
    server.register({
      auth: 'anonymous',
      kind: 'exact',
      path: '/range',
      handler: (_req, res) => {
        res.writeHead(206, { 'content-type': 'text/plain', 'content-range': 'bytes 0-15/160' })
        res.end(body.slice(0, 16))
      },
    })

    const compressed = await request(server.port, '/text', { headers: { 'accept-encoding': 'br, gzip, deflate' } })
    expect(compressed).toMatchObject({ status: 200, body: body.slice(0, 80) })
    expect(compressed.headers.get('content-encoding')).toBe('gzip')
    expect(compressed.headers.get('content-length')).toBeNull()
    expect(compressed.headers.get('vary')).toBe('Accept-Encoding')
    const streamed = await request(server.port, '/stream', { headers: { 'accept-encoding': 'gzip' } })
    expect(streamed).toMatchObject({ body: body.slice(0, 80) })
    expect(streamed.headers.get('content-encoding')).toBe('gzip')
    expect((await request(server.port, '/small', { headers: { 'accept-encoding': 'gzip' } }))
      .headers.get('content-encoding')).toBeNull()

    const identity = await request(server.port, '/text', {
      headers: { 'accept-encoding': 'gzip;q=0.5, identity;q=1' },
    })
    expect(identity.headers.get('content-encoding')).toBeNull()
    expect(identity.headers.get('vary')).toBe('Accept-Encoding')
    expect((await request(server.port, '/events', { headers: { 'accept-encoding': 'gzip' } }))
      .headers.get('content-encoding')).toBeNull()
    expect((await request(server.port, '/archive', { headers: { 'accept-encoding': 'gzip' } }))
      .headers.get('content-encoding')).toBeNull()
    expect((await request(server.port, '/range', { headers: { 'accept-encoding': 'gzip' } }))
      .headers.get('content-encoding')).toBeNull()

    // A resource response passes through the same gzip decision as a handler's.
    server.register({
      auth: 'anonymous',
      kind: 'exact',
      path: '/resource-text',
      resource: () => Promise.resolve(new Response(body, { headers: { 'content-type': 'text/plain; charset=utf-8' } })),
    })
    const resourceCompressed = await request(server.port, '/resource-text', { headers: { 'accept-encoding': 'gzip' } })
    expect(resourceCompressed).toMatchObject({ status: 200, body: body.slice(0, 80) })
    expect(resourceCompressed.headers.get('content-encoding')).toBe('gzip')
    const resourceHead = await request(server.port, '/resource-text', { method: 'HEAD', headers: { 'accept-encoding': 'gzip' } })
    expect(resourceHead).toMatchObject({ status: 200, body: '' })
    expect(resourceHead.headers.get('content-type')).toBe('text/plain; charset=utf-8')

    // Many backpressure waits on one gzip response leave no listeners behind:
    // the middleware forwards drain listeners to its zlib stream.
    const warnings: Error[] = []
    const onWarning = (warning: Error): void => { warnings.push(warning) }
    process.on('warning', onWarning)
    try {
      const chunk = new TextEncoder().encode('compressible chunk '.repeat(64 * 1024 / 16))
      server.register({
        auth: 'anonymous',
        kind: 'exact',
        path: '/resource-large',
        resource: () => Promise.resolve(new Response(new ReadableStream<Uint8Array>({
          start(controller) {
            for (let index = 0; index < 64; index += 1) controller.enqueue(chunk)
            controller.close()
          },
        }), { headers: { 'content-type': 'text/plain; charset=utf-8' } })),
      })
      const large = await fetch(`http://127.0.0.1:${String(server.port)}/resource-large`, { headers: { 'accept-encoding': 'gzip' } })
      expect(large.headers.get('content-encoding')).toBe('gzip')
      expect((await large.arrayBuffer()).byteLength).toBe(64 * chunk.byteLength)
      await new Promise(resolve => setImmediate(resolve))
      expect(warnings.filter(warning => warning.name === 'MaxListenersExceededWarning')).toEqual([])
    } finally {
      process.off('warning', onWarning)
    }
  })

  it('serves registered routes, index taps, fallback-seat semantics, and force-closes open connections on dispose', async () => {
    const ctx = await startServer()
    const server = ctx.webServer
    expect(server).toBeInstanceOf(WebServer)
    const port = server.port
    expect(port).toBeGreaterThan(0)
    expect(server.protocol).toBe('http:')
    expect(server.getOrigin()).toBe(`http://127.0.0.1:${String(port)}`)

    // Routing precedence: exact beats prefix, longest prefix wins, a prefix
    // route answers its own path, and routes own their method handling.
    server.register({ kind: 'exact', path: '/probe', handler: (_req, res) => { res.writeHead(200); res.end('EXACT') } })
    server.register({ kind: 'prefix', path: '/api', handler: (_req, res) => { res.writeHead(200); res.end('API') } })
    server.register({ kind: 'prefix', path: '/api/deep', handler: (_req, res) => { res.writeHead(200); res.end('DEEP') } })
    expect(await request(port, '/probe')).toMatchObject({ status: 200, body: 'EXACT' })
    expect(await request(port, '/api/anything')).toMatchObject({ status: 200, body: 'API' })
    expect(await request(port, '/api/deep/leaf')).toMatchObject({ status: 200, body: 'DEEP' })
    expect(await request(port, '/api')).toMatchObject({ status: 200, body: 'API' })
    expect(await request(port, '/api/anything', { method: 'POST' })).toMatchObject({ status: 200, body: 'API' })

    // Fallback seat: 404 while unclaimed; the owner answers everything no
    // named route matches; index taps are the owner's to apply; the seat
    // admits exactly one owner and the disposer releases it.
    expect((await request(port, '/no/such/route')).status).toBe(404)
    const untap = server.tapIndex(html => html.replace('<head>', '<head><script>window.__T__=1</script>'))
    expect(server.applyIndexTaps('<head></head>')).toContain('__T__')
    const releaseFallback = server.registerFallback({ handler: (req, res) => {
      decodeURIComponent(new URL(req.url ?? '/', 'http://x').pathname)
      res.writeHead(200, { 'content-type': 'text/html' })
      res.end(server.applyIndexTaps('<head></head><body>shell</body>'))
    } })
    expect(() => server.registerFallback(() => {})).toThrow(/fallback already registered/)
    expect((await request(port, '/no/such/route')).body).toContain('__T__')
    untap()
    expect((await request(port, '/no/such/route')).body).not.toContain('__T__')
    expect((await request(port, '/no/such/route')).body).toContain('shell')

    // Per-request error containment: a throwing handler answers 400 and the
    // server keeps serving afterwards (no process-level failure path).
    expect((await request(port, '/%zz')).status).toBe(400)
    server.register({ kind: 'exact', path: '/boom', handler: () => { throw new Error('handler failure') } })
    expect((await request(port, '/boom')).status).toBe(400)
    expect(await request(port, '/probe')).toMatchObject({ status: 200, body: 'EXACT' })

    // Duplicate (kind, path) is a misconfiguration and throws; the disposer
    // restores registrability (register/disposer symmetry) and returns 404 when
    // no fallback holds the path.
    expect(() => server.register({ kind: 'exact', path: '/probe', handler: () => {} }))
      .toThrow(/duplicate exact route/)
    const disposeOnce = server.register({ kind: 'exact', path: '/once', handler: (_req, res) => { res.writeHead(200); res.end('ONCE') } })
    expect(await request(port, '/once')).toMatchObject({ status: 200, body: 'ONCE' })
    disposeOnce()
    expect((await request(port, '/once')).body).toContain('shell')
    expect(() => server.register({ kind: 'exact', path: '/once', handler: () => {} })).not.toThrow()

    // Releasing the seat restores the unclaimed 404 and registrability.
    releaseFallback()
    expect((await request(port, '/no/such/route')).status).toBe(404)
    // Removed route with no fallback returns 404.
    const disposeTemp = server.register({ kind: 'exact', path: '/temp', handler: (_req, res) => { res.end('TEMP') } })
    expect((await request(port, '/temp')).status).toBe(200)
    disposeTemp()
    expect((await request(port, '/temp')).status).toBe(404)

    expect(() => server.registerFallback(() => {})).not.toThrow()

    // Upgrade routes match exact pathnames, reject duplicate ownership, and
    // become registrable again after disposal.
    let upgradedServerClosed = false
    const disposeUpgrade = server.registerUpgrade({
      path: '/events',
      handler: (_req, socket) => {
        socket.once('close', () => { upgradedServerClosed = true })
        socket.write('HTTP/1.1 101 Switching Protocols\r\nConnection: Upgrade\r\nUpgrade: dsh-test\r\n\r\n')
      },
    })
    expect(() => server.registerUpgrade({ path: '/events', handler: () => {} }))
      .toThrow(/duplicate upgrade route/)
    const upgraded = await upgrade(port, '/events?stream=mux')
    disposeUpgrade()
    expect(() => server.registerUpgrade({ path: '/events', handler: () => {} })).not.toThrow()

    // The webserver contains raw-socket errors even before an upgrade handler
    // has installed its protocol implementation.
    server.registerUpgrade({
      path: '/upgrade-error',
      handler: async (_req, socket) => {
        await Promise.resolve()
        socket.destroy(new Error('test upgrade transport failure'))
      },
    })
    const failedUpgrade = connect(boundPort(port), '127.0.0.1')
    failedUpgrade.on('error', () => { /* The server-side reset is the fixture outcome. */ })
    await once(failedUpgrade, 'connect')
    const failedUpgradeClosed = once(failedUpgrade, 'close')
    failedUpgrade.write([
      'GET /upgrade-error HTTP/1.1',
      `Host: 127.0.0.1:${String(port)}`,
      'Connection: Upgrade',
      'Upgrade: dsh-test',
      '',
      '',
    ].join('\r\n'))
    await failedUpgradeClosed
    expect(await request(port, '/probe')).toMatchObject({ status: 200, body: 'EXACT' })

    // Teardown closes ordinary and upgraded sockets before it resolves.
    await ctx.fiber.dispose()
    expect(upgradedServerClosed).toBe(true)
    upgraded.destroy()
    await expect(request(port, '/probe')).rejects.toThrow()
  })

  it('force-closes an open SSE response on dispose', async () => {
    const ctx = await startServer()
    const server = ctx.webServer
    const port = boundPort(server.port)
    let sseSocket: Duplex | undefined
    const sseClosed = Promise.withResolvers<void>()
    server.register({
      kind: 'exact',
      path: '/sse',
      handler: (req, res) => {
        sseSocket = req.socket
        res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache' })
        res.write('data: hello\n\n')
        req.socket.once('close', () => { sseClosed.resolve() })
      },
    })

    const sseResponse = await fetch(`http://127.0.0.1:${String(port)}/sse`)
    const sseReader = sseResponse.body!.getReader()
    const firstEvent = await sseReader.read()
    expect(new TextDecoder().decode(firstEvent.value)).toBe('data: hello\n\n')

    await ctx.fiber.dispose()
    expect(sseSocket?.destroyed).toBe(true)
    await sseClosed.promise
    await expect(sseReader.read()).rejects.toThrow()
  })

  it('answers resource routes over HTTP with the Fetch response, streamed and cancelled with the client', async () => {
    const ctx = await startServer()
    const server = ctx.webServer
    const port = boundPort(server.port)
    const encoder = new TextEncoder()

    let seen: {
      url: string
      method: string
      probe: string | null
      host: string | null
      cookie: string | null
      peer: PeerScope | undefined
    } | undefined
    server.register({
      auth: 'anonymous',
      kind: 'exact',
      path: '/resource',
      resource: (req, peer) => {
        seen = {
          url: req.url,
          method: req.method,
          probe: req.headers.get('x-probe'),
          host: req.headers.get('host'),
          cookie: req.headers.get('cookie'),
          peer,
        }
        const headers = new Headers({ 'content-type': 'text/plain; charset=utf-8', 'x-answer': 'yes' })
        headers.append('set-cookie', 'a=1; Path=/')
        headers.append('set-cookie', 'b=2; Path=/')
        return Promise.resolve(new Response('RESOURCE', { status: 201, headers }))
      },
    })
    const created = await fetch(`http://127.0.0.1:${String(port)}/resource?q=1`, { headers: { 'x-probe': 'probe', cookie: 'a=b' } })
    expect(created.status).toBe(201)
    expect(created.headers.get('x-answer')).toBe('yes')
    expect(created.headers.getSetCookie()).toEqual(['a=1; Path=/', 'b=2; Path=/'])
    expect(await created.text()).toBe('RESOURCE')
    expect(seen).toEqual({
      url: 'http://x/resource?q=1',
      method: 'GET',
      probe: 'probe',
      host: `127.0.0.1:${String(port)}`,
      cookie: 'a=b',
      peer: undefined,
    })

    // The status and headers arrive before the first body chunk exists.
    const firstChunk = Promise.withResolvers<undefined>()
    server.register({
      auth: 'anonymous',
      kind: 'exact',
      path: '/held',
      resource: () => Promise.resolve(new Response(new ReadableStream<Uint8Array>({
        async start(controller) {
          await firstChunk.promise
          controller.enqueue(encoder.encode('late'))
          controller.close()
        },
      }), { status: 202 })),
    })
    const held = await fetch(`http://127.0.0.1:${String(port)}/held`)
    expect(held.status).toBe(202)
    firstChunk.resolve(undefined)
    expect(await held.text()).toBe('late')

    // A streamed body reaches the client chunk by chunk.
    const second = Promise.withResolvers<undefined>()
    server.register({
      auth: 'anonymous',
      kind: 'exact',
      path: '/stream',
      resource: () => Promise.resolve(new Response(new ReadableStream<Uint8Array>({
        async start(controller) {
          controller.enqueue(encoder.encode('first;'))
          await second.promise
          controller.enqueue(encoder.encode('second'))
          controller.close()
        },
      }))),
    })
    const streamed = await fetch(`http://127.0.0.1:${String(port)}/stream`)
    const reader = streamed.body!.getReader()
    expect(new TextDecoder().decode((await reader.read()).value)).toBe('first;')
    second.resolve(undefined)
    let rest = ''
    for (let chunk = await reader.read(); !chunk.done; chunk = await reader.read()) rest += new TextDecoder().decode(chunk.value)
    expect(rest).toBe('second')

    // HEAD writes the status and headers, sends no body, and cancels the body.
    const headCancelled = Promise.withResolvers<undefined>()
    server.register({
      auth: 'anonymous',
      kind: 'exact',
      path: '/head',
      resource: () => Promise.resolve(new Response(new ReadableStream<Uint8Array>({
        cancel() { headCancelled.resolve(undefined) },
      }), { headers: { 'content-type': 'text/plain' } })),
    })
    expect(await request(port, '/head', { method: 'HEAD' })).toMatchObject({ status: 200, body: '' })
    await headCancelled.promise

    // A client leaving mid-body aborts the request signal and cancels the body.
    const cancelled = Promise.withResolvers<undefined>()
    let endlessSignal: AbortSignal | undefined
    server.register({
      auth: 'anonymous',
      kind: 'exact',
      path: '/endless',
      resource: (req) => {
        endlessSignal = req.signal
        return Promise.resolve(new Response(new ReadableStream<Uint8Array>({
          pull(controller) { controller.enqueue(new Uint8Array(64 * 1024)) },
          cancel() { cancelled.resolve(undefined) },
        })))
      },
    })
    const leaving = new AbortController()
    const endless = await fetch(`http://127.0.0.1:${String(port)}/endless`, { signal: leaving.signal })
    await endless.body!.getReader().read()
    leaving.abort()
    await cancelled.promise
    expect(endlessSignal?.aborted).toBe(true)

    // Only GET and HEAD reach a resource; another method is 405 and its body is never read.
    let posted = false
    server.register({ auth: 'anonymous', kind: 'exact', path: '/posted', resource: () => { posted = true; return Promise.resolve(new Response('POSTED')) } })
    const refused = await request(port, '/posted', { method: 'POST', body: 'payload' })
    expect(refused).toMatchObject({ status: 405, body: '' })
    expect(refused.headers.get('allow')).toBe('GET, HEAD')
    expect(posted).toBe(false)

    expect(await rawExchange(port, 'GET /resource?q=2 HTTP/1.0\r\n\r\n')).toMatch(/^HTTP\/1\.1 201/)
    expect(seen?.url).toBe('http://x/resource?q=2')
    expect(await rawExchange(port, 'GET /resource?q=3 HTTP/1.1\r\nHost: bad host\r\nConnection: close\r\n\r\n')).toMatch(/^HTTP\/1\.1 201/)
    expect([seen?.url, seen?.host]).toEqual(['http://x/resource?q=3', 'bad host'])
    server.register({ auth: 'anonymous', kind: 'exact', path: '/throws', resource: () => Promise.reject(new Error('resource failure')) })
    expect((await request(port, '/throws')).status).toBe(400)
    expect((await request(port, '/resource')).status).toBe(201)
  })

  it('cancels a resource body when a socketless carrier aborts mid-response', async () => {
    const ctx = await startServer()
    const server = ctx.webServer
    const cancelled = Promise.withResolvers<undefined>()
    const firstChunk = Promise.withResolvers<undefined>()
    server.register({
      auth: 'anonymous',
      kind: 'exact',
      path: '/tunnel',
      resource: () => Promise.resolve(new Response(new ReadableStream<Uint8Array>({
        async pull(controller) {
          await firstChunk.promise
          controller.enqueue(new TextEncoder().encode('chunk'))
        },
        cancel() { cancelled.resolve(undefined) },
      }))),
    })
    const listeners = new Map<string, Set<() => void>>()
    let finished = false
    const res = {
      get writableEnded() { return finished },
      get headersSent() { return false },
      writeHead: () => res,
      write: () => !finished,
      end: () => { finished = true },
      destroy: () => { finished = true },
      on: (event: string, listener: () => void) => { listeners.set(event, (listeners.get(event) ?? new Set()).add(listener)); return res },
      once: (event: string, listener: () => void) => res.on(event, listener),
      off: (event: string, listener: () => void) => { listeners.get(event)?.delete(listener); return res },
    }
    const httpServer = Reflect.get(server, 'server') as { emit(event: 'request', req: object, res: object): boolean }
    httpServer.emit('request', { url: '/tunnel', method: 'GET', headers: { host: 'tunnel.invalid' } }, res)
    await vi.waitFor(() => { expect(listeners.get('close')?.size ?? 0).toBeGreaterThan(0) })
    finished = true
    for (const listener of [...(listeners.get('close') ?? [])]) listener()
    firstChunk.resolve(undefined)
    await cancelled.promise
  })

  it('reads resources in process by the HTTP match order, for the given or undefined Peer', async () => {
    const ctx = await startServer()
    const server = ctx.webServer
    const port = boundPort(server.port)
    const peer: PeerScope = { id: 'reader', signal: new AbortController().signal }
    const read = (path: string, init?: RequestInit, who: PeerScope | undefined = peer) =>
      server.readResource(new Request(`http://reader.invalid${path}`, init), who)
    const readersOf: (PeerScope | undefined)[] = []
    const resource = (label: string): WebResource => (req, reader) => {
      readersOf.push(reader)
      return Promise.resolve(new Response(`${label}:${new URL(req.url).pathname}`))
    }
    const handler = (label: string): WebRoute['handler'] => (_req, res) => {
      res.writeHead(200)
      res.end(label)
    }
    server.register({ auth: 'anonymous', kind: 'prefix', path: '/assets', resource: resource('assets') })
    server.register({ auth: 'anonymous', kind: 'prefix', path: '/assets/deep', resource: resource('deep') })
    server.register({ auth: 'anonymous', kind: 'exact', path: '/assets/special', handler: handler('SPECIAL') })
    server.register({ auth: 'anonymous', kind: 'prefix', path: '/api', handler: handler('API') })

    for (const path of ['/assets', '/assets/x', '/assets/deep/leaf']) {
      const response = await read(path)
      expect(response.status).toBe(200)
      expect(await response.text()).toBe((await request(port, path)).body)
    }
    expect(readersOf).toEqual([peer, undefined, peer, undefined, peer, undefined])
    // Anonymous in-process read passes undefined to the resource.
    expect(await (await server.readResource(new Request('http://reader.invalid/assets/x'))).text()).toBe('assets:/assets/x')
    expect(readersOf.at(-1)).toBeUndefined()

    const headRead = await read('/assets/deep/leaf', { method: 'HEAD' })
    expect(headRead.status).toBe(200)
    expect(headRead.headers.get('content-type')).toBe('text/plain;charset=UTF-8')
    expect(await headRead.text()).toBe('')

    expect((await read('/assets/special')).status).toBe(404)
    expect((await read('/api/session')).status).toBe(404)
    expect((await request(port, '/assets/special')).body).toBe('SPECIAL')

    expect((await read('/elsewhere')).status).toBe(404)
    const releaseHandler = server.registerFallback({ auth: 'anonymous', handler: handler('FALLBACK') })
    expect((await read('/elsewhere')).status).toBe(404)
    expect((await request(port, '/elsewhere')).body).toBe('FALLBACK')
    releaseHandler()
    server.registerFallback({ auth: 'anonymous', resource: resource('fallback') })
    const fallback = await read('/elsewhere')
    expect(await fallback.text()).toBe('fallback:/elsewhere')
    expect(readersOf.at(-1)).toBe(peer)

    const calls = readersOf.length
    const posted = await read('/assets/x', { method: 'POST', body: 'x' })
    expect(posted.status).toBe(405)
    expect(posted.headers.get('allow')).toBe('GET, HEAD')
    expect(readersOf).toHaveLength(calls)

    server.register({ auth: 'anonymous', kind: 'exact', path: '/throws', resource: () => Promise.reject(new Error('resource failure')) })
    await expect(read('/throws')).rejects.toThrow('resource failure')
    expect((await request(port, '/throws')).status).toBe(400)
  })

  it('collects injection rows fresh per render for the rendered or undefined Peer and layers taps over the rendered rows', async () => {
    const ctx = await startServer()
    const server = ctx.webServer
    let flag = 'dark'
    const peer: PeerScope = { id: 'injector', signal: new AbortController().signal }
    const renderedFor: (PeerScope | undefined)[] = []
    ctx.on('webserver/index-inject', (table, renderingFor) => {
      renderedFor.push(renderingFor)
      table.push(
        { kind: 'script', placement: 'head', text: 'window.__Q__=1' },
        { kind: 'script-src', placement: 'head', src: '/plugins/a.js?rev="1"&x=<y>' },
        { kind: 'script-preload', src: '/plugins/b.js?rev="2"&x=<z>' },
        { kind: 'global', name: '__DSH_BOOT__', value: { rev: '</script><b>' } },
        { kind: 'style', text: 'body{margin:0}' },
        { kind: 'html', placement: 'head', html: '<meta name="probe">' },
        { kind: 'script', placement: 'body', text: `window.__P__=${JSON.stringify(flag)}` },
      )
    })

    const html = server.renderIndex('<html><head></head><body>shell</body></html>', peer)
    const order = [
      '<head>',
      '<script>window.__Q__=1</script>',
      '<script src="/plugins/a.js?rev=&quot;1&quot;&amp;x=&lt;y&gt;"></script>',
      '<link rel="preload" as="script" href="/plugins/b.js?rev=&quot;2&quot;&amp;x=&lt;z&gt;">',
      'globalThis["__DSH_BOOT__"] = {"rev":"\\u003c/script>\\u003cb>"}',
      '<style>body{margin:0}</style>',
      '<meta name="probe">',
      '<body>',
      '<script>window.__P__="dark"</script>',
      'shell',
    ].map(part => html.indexOf(part))
    expect(order).toEqual([...order].sort((a, b) => a - b))
    expect(order.every(at => at !== -1)).toBe(true)

    flag = 'light'
    expect(server.renderIndex('<head></head><body></body>', peer)).toContain('window.__P__="light"')

    const untap = server.tapIndex(h => h.replace('window.__Q__=1', 'window.__Q__=2'))
    expect(server.renderIndex('<head></head><body></body>', undefined)).toContain('window.__Q__=2')
    untap()
    expect(renderedFor).toEqual([peer, peer, undefined])

    expect(renderIndexInjections('<main>x</main>', [
      { kind: 'script', placement: 'head', text: 'H' },
      { kind: 'script', placement: 'body', text: 'B' },
    ])).toBe('<script>H</script><main>x</main><script>B</script>'
      + '<script>(globalThis.__DSH_BOOT_READY__ ??= Promise.withResolvers()).resolve()</script>')
  })

  it('fails the fiber when the port is already taken (fail-loud at activation)', async () => {
    const holder = createTcpServer()
    holder.listen(0, '127.0.0.1')
    await once(holder, 'listening')
    const takenPort = (holder.address() as AddressInfo).port
    try {
      const ctx = new Context()
      contexts.push(ctx)
      const fiber = ctx.plugin(WebServer, { host: '127.0.0.1', port: takenPort })
      await expect(fiber).rejects.toThrow('EADDRINUSE')
      expect(fiber.state).toBe(FAILED)
    } finally {
      const closed = once(holder, 'close')
      holder.close()
      await closed
    }
  })
})
