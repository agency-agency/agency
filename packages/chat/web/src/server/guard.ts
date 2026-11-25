// Loopback, same-origin and POST guards of the /chat surface (plan P3 §3.3). The page is a debug page on a loopback
// port: every request must come from loopback with a loopback Host (DNS rebinding), API reads must be same-origin
// (Origin and Sec-Fetch-Site), and every POST must carry JSON, `x-ff-chat: 1` and a body of 64 KiB or less.
import type { IncomingMessage } from 'node:http'

export const POST_BODY_MAX = 64 * 1024
export const CHAT_HEADER = 'x-ff-chat'

/** The page's Content-Security-Policy, exactly as plan P3 §3.3 writes it. */
export const CHAT_CSP =
  "default-src 'self'; script-src 'self' 'wasm-unsafe-eval'; style-src 'self'; connect-src 'self'; img-src 'self' data:; frame-ancestors 'none'"

export type Refusal = { status: number; error: string }

export interface GuardOptions {
  /** Extra Host header values (`name` or `name:port`) to accept besides the loopback names. */
  allowedHosts?: readonly string[]
}

function isLoopbackAddress(addr: string | undefined): boolean {
  if (addr === undefined) return false
  const v4 = addr.startsWith('::ffff:') ? addr.slice(7) : addr
  return v4 === '::1' || /^127\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(v4)
}

/** The hostname of a Host header value: `[::1]:3182` → `[::1]`, `localhost:3182` → `localhost`. */
export function hostName(host: string): string {
  if (host.startsWith('[')) {
    const end = host.indexOf(']')
    return end === -1 ? host : host.slice(0, end + 1)
  }
  const colon = host.indexOf(':')
  return (colon === -1 ? host : host.slice(0, colon)).toLowerCase()
}

function isLoopbackHost(host: string, opts: GuardOptions): boolean {
  const name = hostName(host)
  if (name === 'localhost' || name === '[::1]' || /^127\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(name)) return true
  return (opts.allowedHosts ?? []).some((h) => h.toLowerCase() === host.toLowerCase() || h.toLowerCase() === name)
}

function header(req: IncomingMessage, name: string): string | undefined {
  const v = req.headers[name]
  return Array.isArray(v) ? v[0] : v
}

/** Every request: a loopback peer and a loopback (or allowed) Host. */
export function checkLoopback(req: IncomingMessage, opts: GuardOptions = {}): Refusal | null {
  if (!isLoopbackAddress(req.socket.remoteAddress)) return { status: 403, error: 'not_loopback' }
  const host = header(req, 'host')
  if (host === undefined || host === '' || !isLoopbackHost(host, opts)) return { status: 403, error: 'bad_host' }
  return null
}

/**
 * API reads and every POST: an absent or same-origin `Origin`, and an absent, `same-origin` or `none`
 * `Sec-Fetch-Site`. The page itself is a navigation and skips this (its CSP holds `frame-ancestors 'none'`).
 */
export function checkSameOrigin(req: IncomingMessage): Refusal | null {
  const origin = header(req, 'origin')
  if (origin !== undefined) {
    const host = header(req, 'host') ?? ''
    if (origin !== `http://${host}` && origin !== `https://${host}`) return { status: 403, error: 'cross_origin' }
  }
  const site = header(req, 'sec-fetch-site')
  if (site !== undefined && site !== 'same-origin' && site !== 'none') return { status: 403, error: 'cross_site' }
  return null
}

/** The POST guard before the body is read: `x-ff-chat: 1` (403), JSON (415), a declared length ≤ 64 KiB (413). */
export function checkPost(req: IncomingMessage): Refusal | null {
  const same = checkSameOrigin(req)
  if (same) return same
  if (header(req, CHAT_HEADER) !== '1') return { status: 403, error: 'missing_header' }
  const type = (header(req, 'content-type') ?? '').split(';')[0]!.trim().toLowerCase()
  if (type !== 'application/json') return { status: 415, error: 'unsupported_media_type' }
  const length = header(req, 'content-length')
  if (length !== undefined && !(Number(length) <= POST_BODY_MAX)) return { status: 413, error: 'payload_too_large' }
  return null
}

/** Bytes of a refused body that are read and dropped (so the refusal reaches the browser) before the socket is cut. */
const DRAIN_MAX = 1024 * 1024

/** Reads and drops what is left of a refused request body, at most DRAIN_MAX bytes. */
export function drain(req: IncomingMessage): void {
  let seen = 0
  req.on('data', (chunk: Buffer) => {
    seen += chunk.length
    if (seen > DRAIN_MAX) req.destroy()
  })
  req.resume()
}

/** Reads a guarded POST body: at most POST_BODY_MAX bytes (413 beyond), then JSON (400 when it is not an object). */
export function readJsonBody(req: IncomingMessage): Promise<{ ok: true; body: Record<string, unknown> } | { ok: false; refusal: Refusal }> {
  return new Promise((resolve) => {
    const chunks: Buffer[] = []
    let size = 0
    let over = false
    req.on('data', (chunk: Buffer) => {
      size += chunk.length
      if (over) {
        if (size > POST_BODY_MAX + DRAIN_MAX) req.destroy()
        return
      }
      if (size > POST_BODY_MAX) {
        over = true
        chunks.length = 0
        resolve({ ok: false, refusal: { status: 413, error: 'payload_too_large' } })
        return
      }
      chunks.push(chunk)
    })
    req.on('error', () => resolve({ ok: false, refusal: { status: 400, error: 'bad_body' } }))
    req.on('end', () => {
      if (over) return
      const text = Buffer.concat(chunks).toString('utf8')
      if (text.trim() === '') return resolve({ ok: true, body: {} })
      try {
        const body: unknown = JSON.parse(text)
        if (typeof body !== 'object' || body === null || Array.isArray(body)) {
          return resolve({ ok: false, refusal: { status: 400, error: 'bad_json' } })
        }
        resolve({ ok: true, body: body as Record<string, unknown> })
      } catch {
        resolve({ ok: false, refusal: { status: 400, error: 'bad_json' } })
      }
    })
  })
}
