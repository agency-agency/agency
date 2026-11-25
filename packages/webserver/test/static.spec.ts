// Derived from deepseek-ai/deepseek-harness@4b399c3 (MIT), packages/host/frontend-static/tests/frontend-static.spec.ts
// Changed: direct Context plugin loading with WebServer and webserver-static without Loader or DSH auth packages.
/**
 * Static fallback coverage: boots WebServer and webserver-static via Cordis
 * Context on 127.0.0.1 port 0 and exercises asset serving, ETag / 304
 * revalidation, explicit index rendering with injections and taps, 404 misses,
 * 403 traversal rejection, 405 on POST/non-GET/HEAD, cancellation, seat
 * release on fiber disposal, and optional/admitted Peer handling.
 */

import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import WebServer, { type Config as WebServerConfig, type PeerScope } from '../src/index.ts'
import * as WebServerStatic from '../src/static.ts'

const heldIndex = vi.hoisted(() => ({
  path: undefined as string | undefined,
  entered: undefined as (() => void) | undefined,
  release: undefined as Promise<undefined> | undefined,
}))

vi.mock('node:fs/promises', async (importOriginal) => {
  const original = await importOriginal<typeof import('node:fs/promises')>()
  return {
    ...original,
    readFile: async (...args: Parameters<typeof original.readFile>) => {
      if (args[0] === heldIndex.path) {
        heldIndex.entered?.()
        await heldIndex.release
      }
      return original.readFile(...args)
    },
  }
})

let root: string | undefined
let context: Context | undefined
let staticFiber: ReturnType<Context['plugin']> | undefined

afterEach(async () => {
  heldIndex.path = undefined
  heldIndex.entered = undefined
  heldIndex.release = undefined
  staticFiber = undefined
  await context?.fiber.dispose()
  context = undefined
  if (root !== undefined) await rm(root, { recursive: true, force: true })
  root = undefined
})

async function setupStatic(serverConfig: Partial<WebServerConfig> = {}): Promise<Context> {
  root = await mkdtemp(join(tmpdir(), 'ff-webserver-static-'))
  const dist = join(root, 'dist')
  await mkdir(dist)
  const distIndex = join(dist, 'index.html')
  await writeFile(distIndex, '<head></head><body>shell</body>')
  await writeFile(join(dist, 'app.js'), 'export {}')
  await writeFile(join(dist, 'preview.html'), '<body>preview</body>')
  await writeFile(join(dist, 'blob.bin'), 'BLOB')
  await writeFile(join(dist, 'manifest.webmanifest'), '{}')
  await writeFile(join(dist, 'icon-192.png'), 'PNG')
  await mkdir(join(dist, 'empty'))

  context = new Context()
  await context.plugin(WebServer, { host: '127.0.0.1', port: 0, ...serverConfig })
  staticFiber = context.plugin(WebServerStatic, { distIndex })
  await staticFiber
  return context
}

/** GET (by default) one path against the running server; returns status, content-type, and the body. */
async function request(
  port: number | undefined,
  path: string,
  init?: RequestInit,
): Promise<{ status: number; type: string | null; body: string }> {
  if (port === undefined) throw new Error('webserver-static test: the listener has not bound a port')
  const response = await fetch(`http://127.0.0.1:${String(port)}${path}`, init)
  return {
    status: response.status,
    type: response.headers.get('content-type'),
    body: await response.text(),
  }
}

describe('webserver-static', () => {
  it('serves explicit index entries and files while preserving HTTP error semantics', async () => {
    const ctx = await setupStatic()
    const server = ctx.webServer
    const port = server.port

    // Real assets with their MIME types; a live rebuild is served on the next read.
    expect(await request(port, '/app.js')).toMatchObject({ status: 200, type: 'text/javascript; charset=utf-8', body: 'export {}' })
    expect(await request(port, '/manifest.webmanifest')).toMatchObject({
      status: 200,
      type: 'application/manifest+json',
      body: '{}',
    })
    expect(await request(port, '/icon-192.png')).toMatchObject({ status: 200, type: 'image/png', body: 'PNG' })
    expect(await request(port, '/app.js', { method: 'HEAD' })).toEqual({
      status: 200,
      type: 'text/javascript; charset=utf-8',
      body: '',
    })
    await writeFile(join(root!, 'dist', 'app.js'), 'export const rebuilt = true')
    expect(await request(port, '/app.js')).toMatchObject({ status: 200, body: 'export const rebuilt = true' })

    // Unknown extension ships as octet-stream.
    expect(await request(port, '/blob.bin')).toMatchObject({ status: 200, type: 'application/octet-stream', body: 'BLOB' })

    // Only the root and index path render index.html through registered rows and taps.
    const untap = server.tapIndex(html => html.replace('<head>', '<head><script>window.__T__=1</script>'))
    const renderedFor: (PeerScope | undefined)[] = []
    const offRows = ctx.on('webserver/index-inject', (rows, peer) => {
      renderedFor.push(peer)
      rows.push({ kind: 'script-preload', src: 'plugins/boot.js' })
    })
    for (const path of ['/', '/index.html', '/?view=test', '/index.html?token=ordinary-query']) {
      const got = await request(port, path)
      expect(got.status).toBe(200)
      expect(got.type).toBe('text/html; charset=utf-8')
      expect(got.body).toContain('__T__')
      expect(got.body).toContain('shell')
      expect(got.body.match(/<base\b/g)).toHaveLength(1)
      const base = got.body.indexOf('<base href="./">')
      expect(base).toBeLessThan(got.body.indexOf('<link rel="preload" as="script" href="plugins/boot.js">'))
      expect(base).toBeLessThan(got.body.indexOf('<script>window.__T__=1</script>'))
    }
    expect(renderedFor).toEqual([undefined, undefined, undefined, undefined])
    offRows()
    expect(await request(port, '/', { method: 'HEAD' })).toEqual({
      status: 200,
      type: 'text/html; charset=utf-8',
      body: '',
    })
    untap()
    expect((await request(port, '/')).body).not.toContain('__T__')

    // Missing index returns empty 404 for both entry paths and both methods.
    await rm(join(root!, 'dist', 'index.html'))
    for (const path of ['/', '/index.html']) {
      const get = await request(port, path)
      const head = await request(port, path, { method: 'HEAD' })
      expect(get).toEqual({ status: 404, type: null, body: '' })
      expect(head).toEqual(get)
    }

    // Ordinary unknown paths and static-resource misses are empty 404s.
    const ordinaryMisses = ['/no/such/route', '/empty', '/app.js/child']
    const assetMisses = [
      '/missing.js',
      '/missing.css',
      '/missing.mjs',
      '/missing.js.map',
      '/missing.webmanifest',
      '/missing.manifest',
    ]
    for (const path of [...ordinaryMisses, ...assetMisses]) {
      const get = await request(port, path)
      const head = await request(port, path, { method: 'HEAD' })
      expect(get).toEqual({ status: 404, type: null, body: '' })
      expect(head).toEqual(get)
    }

    // Traversal outside the dist root is 403, POST is 405, malformed target is 400.
    expect((await request(port, '/..%2f..%2fetc%2fpasswd')).status).toBe(403)
    expect((await request(port, '/app.js', { method: 'POST' })).status).toBe(405)
    expect((await request(port, '/bad%00path')).status).toBe(400)

    // Disposing the static fiber releases the fallback seat and restores 404.
    await staticFiber!.dispose()
    expect((await request(port, '/no/such/route')).status).toBe(404)
    expect(() => server.registerFallback(() => {})).not.toThrow()
  })

  it('honors WebServer authorization and forwards the admitted Peer when defaultAuth is required', async () => {
    const ctx = await setupStatic({ defaultAuth: 'required' })
    const abort = new AbortController()
    const reader: PeerScope = { id: 'reader', signal: abort.signal }
    const renderedFor: (PeerScope | undefined)[] = []
    ctx.on('webserver/index-inject', (rows, peer) => {
      renderedFor.push(peer)
      rows.push({ kind: 'global', name: '__READER__', value: peer?.id ?? null })
    })

    expect(await request(ctx.webServer.port, '/')).toMatchObject({ status: 503, body: 'authentication unavailable' })
    expect(renderedFor).toEqual([])

    ctx.on('webserver/authorize', (req) => {
      const header = req.headers instanceof Headers ? req.headers.get('x-reader') : req.headers['x-reader']
      return header === 'ok' ? { kind: 'allow', peer: reader } : { kind: 'deny', status: 401 }
    })

    expect(await request(ctx.webServer.port, '/')).toMatchObject({ status: 401, body: 'unauthorized' })
    const allowed = await request(ctx.webServer.port, '/', { headers: { 'x-reader': 'ok' } })
    expect(allowed.status).toBe(200)
    expect(allowed.body).toContain('globalThis["__READER__"] = "reader"')
    expect(renderedFor).toEqual([reader])
  })

  it.each(['request', 'peer'] as const)('does not inject an index after its %s ends during file reading', async (ended) => {
    const ctx = await setupStatic()
    const peerAbort = new AbortController()
    const reader: PeerScope = { id: 'reader', signal: peerAbort.signal }
    const controller = new AbortController()
    const entered = Promise.withResolvers<undefined>()
    const release = Promise.withResolvers<undefined>()
    heldIndex.path = join(root!, 'dist', 'index.html')
    heldIndex.entered = () => { entered.resolve(undefined) }
    heldIndex.release = release.promise
    const renderedFor: (PeerScope | undefined)[] = []
    ctx.on('webserver/index-inject', (_rows, peer) => { renderedFor.push(peer) })
    const result = ctx.webServer.readResource(new Request('http://reader.invalid/', { signal: controller.signal }), reader)
    const outcome = result.then(() => 'served', () => 'cancelled')
    try {
      await entered.promise
      if (ended === 'request') controller.abort()
      else peerAbort.abort()
      release.resolve(undefined)
      expect(await outcome).toBe('cancelled')
      expect(renderedFor).toEqual([])
    } finally {
      release.resolve(undefined)
      await outcome
    }
  })

  it('answers in-process reads for an explicit or undefined Peer', async () => {
    const ctx = await setupStatic()
    const server = ctx.webServer
    const reader: PeerScope = { id: 'reader', signal: new AbortController().signal }
    const read = (path: string, init?: RequestInit, who: PeerScope | undefined = reader) =>
      server.readResource(new Request(`http://reader.invalid${path}`, init), who)
    const renderedFor: (PeerScope | undefined)[] = []
    ctx.on('webserver/index-inject', (rows, peer) => {
      renderedFor.push(peer)
      rows.push({ kind: 'global', name: '__READER__', value: peer === reader })
    })

    for (const path of ['/', '/index.html']) {
      const index = await read(path)
      expect(index.status).toBe(200)
      expect(index.headers.get('content-type')).toBe('text/html; charset=utf-8')
      const html = await index.text()
      expect(html).toContain('globalThis["__READER__"] = true')
      expect(html.indexOf('<base href="./">')).toBeLessThan(html.indexOf('__READER__'))
      expect(html).toContain('shell')
    }
    const anon = await server.readResource(new Request('http://reader.invalid/'))
    expect(await anon.text()).toContain('globalThis["__READER__"] = false')
    expect(renderedFor).toEqual([reader, reader, undefined])

    const head = await read('/', { method: 'HEAD' })
    expect({ status: head.status, type: head.headers.get('content-type'), body: await head.text() })
      .toEqual({ status: 200, type: 'text/html; charset=utf-8', body: '' })

    const asset = await read('/app.js')
    expect({ status: asset.status, type: asset.headers.get('content-type'), body: await asset.text() })
      .toEqual({ status: 200, type: 'text/javascript; charset=utf-8', body: 'export {}' })
    expect((await read('/missing.js')).status).toBe(404)
    expect((await read('/..%2f..%2fetc%2fpasswd')).status).toBe(403)
    expect((await read('/app.js', { method: 'POST', body: 'x' })).status).toBe(405)
    await expect(read('/bad%00path')).rejects.toThrow()
    await rm(join(root!, 'dist', 'index.html'))
    expect((await read('/')).status).toBe(404)
  })

  it('lets browsers revalidate every file except the index', async () => {
    const ctx = await setupStatic()
    const base = `http://127.0.0.1:${String(ctx.webServer.port)}`
    const first = await fetch(`${base}/app.js`)
    const etag = first.headers.get('etag')
    if (etag === null) throw new Error('a dist file carried no ETag')
    expect(etag).toMatch(/^W\/"[A-Za-z0-9_-]+"$/)
    expect(first.headers.get('cache-control')).toBe('no-cache')
    expect(await first.text()).toBe('export {}')

    const revalidated = await fetch(`${base}/app.js`, { headers: { 'if-none-match': etag } })
    expect([revalidated.status, revalidated.headers.get('etag'), revalidated.headers.get('cache-control')]).toEqual([304, etag, 'no-cache'])
    expect(await revalidated.text()).toBe('')
    const reader: PeerScope = { id: 'reader', signal: new AbortController().signal }
    const read = await ctx.webServer.readResource(new Request(`${base}/app.js`, { headers: { 'if-none-match': etag } }), reader)
    expect(read.status).toBe(304)

    await writeFile(join(root!, 'dist', 'app.js'), 'export const rebuilt = true')
    const rebuilt = await fetch(`${base}/app.js`, { headers: { 'if-none-match': etag } })
    expect(rebuilt.status).toBe(200)
    expect(rebuilt.headers.get('etag')).not.toBe(etag)
    expect(await rebuilt.text()).toBe('export const rebuilt = true')

    const html = await fetch(`${base}/preview.html`)
    expect([html.status, html.headers.get('cache-control')]).toEqual([200, 'no-cache'])
    expect(html.headers.get('etag')).toMatch(/^W\//)
    expect(await html.text()).toBe('<body>preview</body>')
    const index = await ctx.webServer.readResource(new Request(`${base}/`), reader)
    expect([index.status, index.headers.get('cache-control'), index.headers.get('etag')]).toEqual([200, null, null])
  })
})
