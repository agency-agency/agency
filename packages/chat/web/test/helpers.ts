// Spec helpers: a node:http server on 127.0.0.1 port 0 around createChatHandler, and raw requests (node:http, so a
// spec can set Host, Origin and Sec-Fetch-Site freely).
import { mkdtempSync, writeFileSync } from 'node:fs'
import { createServer, request } from 'node:http'
import type { IncomingHttpHeaders, Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { ChatApi } from '@factory-floor/chat-model/api'
import { createChatHandler } from '../src/index.ts'
import type { ChatHandlerOptions } from '../src/index.ts'

export interface Running {
  port: number
  server: Server
  close(): Promise<void>
}

/** A fake dist/client with a manifest and two hashed files. */
export function fakeAssets(): string {
  const dir = mkdtempSync(join(tmpdir(), 'chat-web-assets-'))
  writeFileSync(join(dir, 'main-ABCDEFGH.js'), 'console.log("chat")\n')
  writeFileSync(join(dir, 'chat-ABCDEFGH.css'), 'body{margin:0}\n')
  writeFileSync(join(dir, 'secret.txt'), 'not an asset\n')
  writeFileSync(join(dir, 'manifest.json'), JSON.stringify({ js: 'main-ABCDEFGH.js', css: 'chat-ABCDEFGH.css' }))
  return dir
}

export async function serve(api: ChatApi, opts: ChatHandlerOptions = {}): Promise<Running> {
  const handler = createChatHandler(api, { log: () => {}, ...opts })
  const server = createServer((req, res) => {
    handler(req, res).catch(() => {
      res.statusCode = 500
      res.end()
    })
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const port = (server.address() as AddressInfo).port
  return {
    port,
    server,
    close: () =>
      new Promise<void>((resolve) => {
        server.closeAllConnections()
        server.close(() => resolve())
      }),
  }
}

export interface Reply {
  status: number
  headers: IncomingHttpHeaders
  body: string
  json(): any
}

export function call(
  port: number,
  opts: { method?: string; path: string; headers?: Record<string, string>; body?: string | Buffer },
): Promise<Reply> {
  return new Promise((resolve, reject) => {
    const req = request(
      { host: '127.0.0.1', port, method: opts.method ?? 'GET', path: opts.path, headers: { host: `127.0.0.1:${port}`, ...opts.headers } },
      (res) => {
        const chunks: Buffer[] = []
        res.on('data', (c: Buffer) => chunks.push(c))
        res.on('end', () => {
          const body = Buffer.concat(chunks).toString('utf8')
          resolve({ status: res.statusCode ?? 0, headers: res.headers, body, json: () => JSON.parse(body) })
        })
      },
    )
    req.on('error', reject)
    if (opts.body !== undefined) req.write(opts.body)
    req.end()
  })
}

/** A guarded JSON POST, the way the page sends one. */
export function postJson(port: number, path: string, body: unknown, headers: Record<string, string> = {}): Promise<Reply> {
  return call(port, {
    method: 'POST',
    path,
    headers: { 'content-type': 'application/json', 'x-ff-chat': '1', ...headers },
    body: JSON.stringify(body),
  })
}

/** An open SSE stream: everything received so far, and a wait for a condition on it. */
export interface Stream {
  status: number
  headers: IncomingHttpHeaders
  text(): string
  /** Parsed `data:` payloads of default (unnamed) messages, with their ids. */
  messages(): { id: string | null; data: any }[]
  until(pred: (s: Stream) => boolean, ms?: number): Promise<void>
  close(): void
}

export function openStream(port: number, path: string, headers: Record<string, string> = {}): Promise<Stream> {
  return new Promise((resolve, reject) => {
    let buf = ''
    const req = request({ host: '127.0.0.1', port, path, headers: { host: `127.0.0.1:${port}`, accept: 'text/event-stream', ...headers } }, (res) => {
      res.setEncoding('utf8')
      res.on('data', (c: string) => {
        buf += c
      })
      res.on('error', () => {})
      const stream: Stream = {
        status: res.statusCode ?? 0,
        headers: res.headers,
        text: () => buf,
        messages: () =>
          buf.split('\n\n').filter((block) => block.includes('data: ') && !block.includes('event: ')).map((block) => {
            const id = /^id: (.*)$/m.exec(block)?.[1] ?? null
            const data = /^data: (.*)$/m.exec(block)?.[1] ?? 'null'
            return { id, data: JSON.parse(data) }
          }),
        until: async (pred, ms = 2000) => {
          const end = Date.now() + ms
          while (!pred(stream)) {
            if (Date.now() > end) throw new Error(`stream condition not met; received:\n${buf}`)
            await new Promise((r) => setTimeout(r, 10))
          }
        },
        close: () => req.destroy(),
      }
      resolve(stream)
    })
    req.on('error', (err) => {
      if ((err as NodeJS.ErrnoException).code !== 'ECONNRESET') reject(err)
    })
    req.end()
  })
}

export async function waitFor(pred: () => boolean, ms = 2000): Promise<void> {
  const end = Date.now() + ms
  while (!pred()) {
    if (Date.now() > end) throw new Error('condition not met')
    await new Promise((r) => setTimeout(r, 10))
  }
}

/** Deep-freezes a value, so a spec can prove a reducer never mutates its input. */
export function deepFreeze<T>(v: T): T {
  if (typeof v === 'object' && v !== null && !Object.isFrozen(v)) {
    Object.freeze(v)
    for (const k of Object.keys(v)) deepFreeze((v as Record<string, unknown>)[k])
  }
  return v
}
