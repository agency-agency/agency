// The page run's HTTP side (plan P3 C11): plain node:http requests with exactly the headers a test names (fetch would
// add its own Sec-Fetch-* and Origin rules), and a Server-Sent Events reader that keeps every message with its id.
import { request, type IncomingHttpHeaders } from 'node:http'

export interface HttpReply {
  status: number
  headers: IncomingHttpHeaders
  text: string
  json: unknown
}

export interface HttpOptions {
  headers?: Record<string, string>
  /** A JSON body (stringified) or raw text. */
  body?: unknown
  timeoutMs?: number
}

/** One request to 127.0.0.1:<port>. Only the given headers (plus host and content-length) are sent. */
export function http(port: number, method: string, path: string, opts: HttpOptions = {}): Promise<HttpReply> {
  const body = opts.body === undefined ? undefined : typeof opts.body === 'string' ? opts.body : JSON.stringify(opts.body)
  return new Promise((resolve, reject) => {
    const req = request({
      host: '127.0.0.1', port, method, path,
      headers: { ...(body !== undefined ? { 'content-length': String(Buffer.byteLength(body)) } : {}), ...opts.headers },
      timeout: opts.timeoutMs ?? 10_000,
    }, (res) => {
      const chunks: Buffer[] = []
      res.on('data', (c: Buffer) => chunks.push(c))
      res.on('end', () => {
        const text = Buffer.concat(chunks).toString('utf8')
        let json: unknown = undefined
        try { json = JSON.parse(text) } catch { /* not JSON */ }
        resolve({ status: res.statusCode ?? 0, headers: res.headers, text, json })
      })
      res.on('error', reject)
    })
    req.on('timeout', () => req.destroy(new Error(`${method} ${path}: no answer in ${opts.timeoutMs ?? 10_000} ms`)))
    req.on('error', reject)
    if (body !== undefined) req.write(body)
    req.end()
  })
}

/** The headers the page itself sends with a POST (chat-web's guard wants all three). */
export const POST_HEADERS = { 'content-type': 'application/json', 'x-ff-chat': '1' } as const

export interface SseMessage {
  at: number
  event: string
  id: string | null
  data: string
}

/** Parses an SSE byte stream into messages (event, id, data); comments (": hb") are counted, not kept. */
export class SseParser {
  readonly messages: SseMessage[] = []
  comments = 0
  #buffer = ''
  #event = ''
  #id: string | null = null
  #data: string[] = []
  readonly #now: () => number
  readonly #onMessage: ((m: SseMessage) => void) | undefined

  constructor(onMessage?: (m: SseMessage) => void, now: () => number = Date.now) {
    this.#onMessage = onMessage
    this.#now = now
  }

  feed(chunk: string): void {
    this.#buffer += chunk
    for (;;) {
      const nl = this.#buffer.indexOf('\n')
      if (nl < 0) return
      let line = this.#buffer.slice(0, nl)
      this.#buffer = this.#buffer.slice(nl + 1)
      if (line.endsWith('\r')) line = line.slice(0, -1)
      this.#line(line)
    }
  }

  #line(line: string): void {
    if (line === '') {
      if (this.#data.length > 0 || this.#event !== '') {
        const m: SseMessage = { at: this.#now(), event: this.#event || 'message', id: this.#id, data: this.#data.join('\n') }
        this.messages.push(m)
        this.#onMessage?.(m)
      }
      this.#event = ''
      this.#id = null
      this.#data = []
      return
    }
    if (line.startsWith(':')) {
      this.comments++
      return
    }
    const colon = line.indexOf(':')
    const field = colon < 0 ? line : line.slice(0, colon)
    let value = colon < 0 ? '' : line.slice(colon + 1)
    if (value.startsWith(' ')) value = value.slice(1)
    if (field === 'event') this.#event = value
    else if (field === 'id') this.#id = value
    else if (field === 'data') this.#data.push(value)
    // `retry` and unknown fields are ignored
  }
}

export interface SseStream {
  status: number
  headers: IncomingHttpHeaders
  parser: SseParser
  close(): void
  /** Resolves when the server ended the stream. */
  ended: Promise<void>
}

/** Opens GET <path> as an event stream (no Origin, no Last-Event-ID) and parses it until close(). */
export function openSse(port: number, path: string, onMessage?: (m: SseMessage) => void): Promise<SseStream> {
  return new Promise((resolve, reject) => {
    const req = request({ host: '127.0.0.1', port, method: 'GET', path, headers: { accept: 'text/event-stream' } }, (res) => {
      const parser = new SseParser(onMessage)
      res.setEncoding('utf8')
      let markEnded: () => void = () => {}
      const ended = new Promise<void>((r) => { markEnded = r })
      res.on('data', (c: string) => parser.feed(c))
      res.on('end', () => markEnded())
      res.on('close', () => markEnded())
      res.on('error', () => markEnded())
      resolve({ status: res.statusCode ?? 0, headers: res.headers, parser, close: () => req.destroy(), ended })
    })
    req.on('error', (error) => {
      // a destroy() after the response came is the caller's own close
      if ((error as NodeJS.ErrnoException).code !== 'ECONNRESET') reject(error)
    })
    req.end()
  })
}
