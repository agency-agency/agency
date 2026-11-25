// An in-memory hc for unit specs: the far end of an HcTransport. It reads the client's hello line and frames,
// and the spec answers by hand (hello, replies, stream frames, close), so every ordering hc allows can be staged.

import { encodeFrame, FRAME_DATA, type Frame, type HcTransport, makeFrameReader } from '../src/connection.ts'
import type { HcError } from '../src/errors.ts'

export interface Request { id?: number; method: string; params?: Record<string, unknown> }

export const HELLO_RESULT = {
  generation: 1,
  framed: true,
  version: '0.1.22',
  core: { id: 'c0ffee', name: 'fake' },
  methods: ['hello', 'server.status', 'terminal.run', 'terminal.list', 'terminal.get', 'events.subscribe', 'terminal.attach'],
  features: ['framed', 'attach', 'events', 'status', 'automatic_input'],
}

export class FakeCore {
  /** frames the client wrote after its hello line */
  readonly frames: Frame[] = []
  /** JSON-RPC messages the client wrote on channel 0 (requests and notifications) */
  readonly requests: Request[] = []
  hello: Request | null = null
  private controller!: ReadableStreamDefaultController<Uint8Array>
  private exit!: () => void
  private waiters: { check: () => boolean; resolve: () => void }[] = []
  private plain = ''
  private framed = false
  private readonly read = makeFrameReader((frame) => {
    this.frames.push(frame)
    if (frame.channel === 0 && frame.kind === FRAME_DATA) this.requests.push(JSON.parse(new TextDecoder().decode(frame.payload)) as Request)
    this.wake()
  }, () => {})
  ended = false
  failure: HcError | undefined
  /** the hello answer every line gets once its hello arrives (set by sendHello) */
  private helloResult: Record<string, unknown> | null = null
  private answered = false

  /** A transport for `new HcConnection(() => core.transport())`; each call is a fresh line to the same fake. */
  transport(): HcTransport {
    this.plain = ''
    this.framed = false
    this.ended = false
    this.answered = false
    this.hello = null
    const readable = new ReadableStream<Uint8Array>({ start: (c) => { this.controller = c } })
    const exited = new Promise<void>((resolve) => { this.exit = resolve })
    return {
      readable,
      exited,
      write: (bytes) => this.onWrite(bytes),
      kill: () => this.end(),
      failure: () => this.failure,
    }
  }

  private onWrite(bytes: Uint8Array): void {
    if (this.ended) return
    if (this.framed) {
      this.read(bytes)
      return
    }
    const text = new TextDecoder().decode(bytes)
    const at = text.indexOf('\n')
    this.plain += at === -1 ? text : text.slice(0, at)
    if (at === -1) return
    this.hello = JSON.parse(this.plain) as Request
    this.framed = true
    if (at + 1 < bytes.length) this.read(bytes.subarray(at + 1))
    this.answerHello()
    this.wake()
  }

  /** answers hello on this line and every later one (by default as a 0.1.22 core) */
  sendHello(result: Record<string, unknown> = HELLO_RESULT): void {
    this.helloResult = result
    this.answerHello()
  }

  private answerHello(): void {
    if (!this.helloResult || !this.hello || this.answered || this.ended) return
    this.answered = true
    this.raw(new TextEncoder().encode(`${JSON.stringify({ jsonrpc: '2.0', id: 0, result: this.helloResult })}\n`))
  }

  raw(bytes: Uint8Array): void {
    if (!this.ended) this.controller.enqueue(bytes)
  }

  frame(channel: number, kind: number, payload: Uint8Array | string): void {
    this.raw(encodeFrame(channel, kind, payload))
  }

  reply(id: number, result: unknown): void {
    this.frame(0, FRAME_DATA, JSON.stringify({ jsonrpc: '2.0', id, result }))
  }

  error(id: number, kind: string, message = kind, extra: Record<string, unknown> = {}): void {
    this.frame(0, FRAME_DATA, JSON.stringify({ jsonrpc: '2.0', id, error: { code: -32000, message, data: { kind, ...extra } } }))
  }

  /** a JSON line on a stream channel (an event channel carries one notification per line) */
  line(channel: number, message: unknown): void {
    this.frame(channel, FRAME_DATA, `${JSON.stringify(message)}\n`)
  }

  end(): void {
    if (this.ended) return
    this.ended = true
    try {
      this.controller.close()
    } catch {
      // closed already
    }
    this.exit()
  }

  /** the request for `method` the client sent, once it is there */
  async request(method: string, nth = 0): Promise<Request> {
    await this.until(() => this.requests.filter((r) => r.method === method).length > nth)
    return this.requests.filter((r) => r.method === method)[nth]!
  }

  async until(check: () => boolean, ms = 2000): Promise<void> {
    if (check()) return
    await new Promise<void>((resolve, reject) => {
      // woken by the client's writes, and polled for conditions on the client's side
      const poll = setInterval(() => this.wake(), 5)
      const timer = setTimeout(() => { clearInterval(poll); reject(new Error('fake core: condition not met in time')) }, ms)
      this.waiters.push({ check, resolve: () => { clearTimeout(timer); clearInterval(poll); resolve() } })
    })
  }

  private wake(): void {
    for (const waiter of [...this.waiters]) {
      if (waiter.check()) {
        this.waiters.splice(this.waiters.indexOf(waiter), 1)
        waiter.resolve()
      }
    }
  }
}

export const tick = (ms = 0) => new Promise((resolve) => setTimeout(resolve, ms))
