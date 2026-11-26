// Support for the /chat contract specs (Y28). What the shared test/helpers.ts does not offer:
// - a server built with `requireHostHeader: false`, so the chat guard (not node:http) answers a request without Host;
// - a forged peer address, so a non-loopback peer can be tried on a loopback socket;
// - a raw request that sends exactly the headers given (no Host unless asked);
// - an SSE reader that splits frames into id, event, data and comments and knows when the response ended;
// - an api whose chosen method throws a chosen value.
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { createServer, request } from 'node:http'
import type { IncomingHttpHeaders, OutgoingHttpHeaders } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { ChatApi } from '@factory-floor/chat-model/api'
import { createChatHandler } from '../../src/index.ts'
import type { ChatHandlerOptions } from '../../src/index.ts'
import { FixtureChatApi } from '../../src/dev/fixture-api.ts'
import type { Reply, Running } from '../helpers.ts'

export const EXACT_CSP =
  "default-src 'self'; script-src 'self' 'wasm-unsafe-eval'; style-src 'self'; connect-src 'self'; img-src 'self' data:; frame-ancestors 'none'"

/** The four POST routes of plan P3 §3.3, on workers the fixture has. */
export const POST_ROUTES = ['/chat/api/demo/send', '/chat/api/demo/interrupt', '/chat/api/demo/seen', '/chat/api/busy/approvals/ap-1'] as const

/** A body every POST route accepts. */
export const GOOD_BODY = JSON.stringify({ text: 'contract', clientId: 'c-contract', decision: 'allow' })

export interface Served extends Running {
  logs: string[]
}

/** createChatHandler on 127.0.0.1 port 0. `peer` replaces the socket's remote address the handler reads. */
export async function serveContract(api: ChatApi, opts: ChatHandlerOptions = {}, peer?: string): Promise<Served> {
  const logs: string[] = []
  const handler = createChatHandler(api, { log: (m) => logs.push(m), ...opts })
  const server = createServer({ requireHostHeader: false }, (req, res) => {
    if (peer !== undefined) Object.defineProperty(req.socket, 'remoteAddress', { value: peer, configurable: true })
    handler(req, res).catch(() => {
      res.statusCode = 599
      res.end()
    })
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const port = (server.address() as AddressInfo).port
  return {
    port,
    server,
    logs,
    close: () =>
      new Promise<void>((resolve) => {
        server.closeAllConnections()
        server.close(() => resolve())
      }),
  }
}

/** One request with exactly these headers: no Host unless `headers.host` is given. */
export function raw(
  port: number,
  opts: { method?: string; path: string; headers?: OutgoingHttpHeaders; body?: string | Buffer },
): Promise<Reply> {
  return new Promise((resolve, reject) => {
    const req = request(
      { host: '127.0.0.1', port, method: opts.method ?? 'GET', path: opts.path, setHost: false, headers: opts.headers ?? {} },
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

/** The headers of a POST the page would send, on this port. */
export function pageHeaders(port: number, extra: OutgoingHttpHeaders = {}): OutgoingHttpHeaders {
  return { host: `127.0.0.1:${port}`, 'content-type': 'application/json', 'x-ff-chat': '1', ...extra }
}

export interface Frame {
  id: string | null
  event: string | null
  data: string | null
  comments: string[]
  retry: string | null
}

export interface EventReader {
  status: number
  headers: IncomingHttpHeaders
  text(): string
  frames(): Frame[]
  /** Frames with no `event:` field, their data parsed. */
  messages(): { id: string | null; data: any }[]
  ended(): boolean
  until(pred: (r: EventReader) => boolean, ms?: number): Promise<void>
  close(): void
}

/** Splits an SSE body into frames (blank-line separated), following the WHATWG field rules for the fields used here. */
export function parseFrames(text: string): Frame[] {
  const complete = text.slice(0, text.lastIndexOf('\n\n') + 2)
  return complete.split('\n\n').filter((b) => b !== '').map((block) => {
    const f: Frame = { id: null, event: null, data: null, comments: [], retry: null }
    for (const line of block.split('\n')) {
      if (line.startsWith(':')) {
        f.comments.push(line.slice(1).trim())
        continue
      }
      const colon = line.indexOf(':')
      const name = colon === -1 ? line : line.slice(0, colon)
      const value = colon === -1 ? '' : line.slice(colon + 1).replace(/^ /, '')
      if (name === 'id') f.id = value
      else if (name === 'event') f.event = value
      else if (name === 'retry') f.retry = value
      else if (name === 'data') f.data = f.data === null ? value : `${f.data}\n${value}`
    }
    return f
  })
}

export function openEvents(port: number, path: string, headers: OutgoingHttpHeaders = {}): Promise<EventReader> {
  return new Promise((resolve, reject) => {
    let buf = ''
    let done = false
    const req = request({ host: '127.0.0.1', port, path, headers: { host: `127.0.0.1:${port}`, accept: 'text/event-stream', ...headers } }, (res) => {
      res.setEncoding('utf8')
      res.on('data', (c: string) => {
        buf += c
      })
      res.on('end', () => {
        done = true
      })
      res.on('close', () => {
        done = true
      })
      res.on('error', () => {})
      const reader: EventReader = {
        status: res.statusCode ?? 0,
        headers: res.headers,
        text: () => buf,
        frames: () => parseFrames(buf),
        messages: () => parseFrames(buf).filter((f) => f.event === null && f.data !== null).map((f) => ({ id: f.id, data: JSON.parse(f.data!) })),
        ended: () => done,
        until: async (pred, ms = 3000) => {
          const end = Date.now() + ms
          while (!pred(reader)) {
            if (Date.now() > end) throw new Error(`stream condition not met; received:\n${buf}`)
            await new Promise((r) => setTimeout(r, 10))
          }
        },
        close: () => req.destroy(),
      }
      resolve(reader)
    })
    req.on('error', (err) => {
      if ((err as NodeJS.ErrnoException).code !== 'ECONNRESET') reject(err)
    })
    req.end()
  })
}

type Method = 'workers' | 'snapshot' | 'follow' | 'send' | 'interrupt' | 'answer' | 'markSeen'

/** The fixture with one method replaced by one that throws `thrown` (synchronously for workers and follow). */
export function throwing(method: Method, thrown: unknown): FixtureChatApi {
  const api = new FixtureChatApi()
  const fail = (): never => {
    throw thrown
  }
  const self = api as unknown as Record<Method, unknown>
  self[method] = method === 'workers' || method === 'follow' ? fail : async () => fail()
  return api
}

/** An hc-client style error: a `kind` word and whether the outcome is unknown. */
export function hcError(kind: string, uncertain: boolean, message = `hc ${kind}`): Error & { kind: string; uncertain: boolean } {
  return Object.assign(new Error(message), { kind, uncertain })
}

/**
 * A dist/client inside a parent directory that holds a decoy with a servable name, so a traversal that worked would
 * be seen serving the decoy's marker.
 */
export function nestedAssets(): { dir: string; marker: string } {
  const parent = mkdtempSync(join(tmpdir(), 'chat-web-contract-'))
  const dir = join(parent, 'client')
  mkdirSync(dir)
  const marker = 'DECOY-OUTSIDE-DIST'
  writeFileSync(join(parent, 'decoy-ABCDEFGH.js'), `console.log("${marker}")\n`)
  writeFileSync(join(parent, 'manifest.json'), JSON.stringify({ js: 'decoy-ABCDEFGH.js', css: 'decoy-ABCDEFGH.css', note: marker }))
  writeFileSync(join(dir, 'main-ABCDEFGH.js'), 'console.log("chat")\n')
  writeFileSync(join(dir, 'chat-ABCDEFGH.css'), 'body{margin:0}\n')
  writeFileSync(join(dir, 'manifest.json'), JSON.stringify({ js: 'main-ABCDEFGH.js', css: 'chat-ABCDEFGH.css' }))
  return { dir, marker }
}
