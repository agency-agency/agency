// LineHc: chat-model's HcLike over hc's plain transport (line-delimited JSON-RPC 2.0, `hello {generation: 1}` with no
// framing). The connect and call code follows tools/hc-probe.mjs's plain phase (hc-sandbox spike, 25 Nov 2026); the
// timeout and resync rules are the ones S1 §3 records from Ovis's connection.ts and event-stream.ts.
//
// Rules (plan P3 C4):
// - It connects only to the explicit socket path it is given. It never spawns, resolves or autostarts a core, and it
//   refuses to start at all unless HC_SANDBOX_ROOT is set or FF_CHAT_ALLOW_LIVE=1 (guard.ts).
// - A plain connection serves one call at a time (hc reads a line, runs it, answers, then reads the next), so each call
//   takes a connection of its own from a small pool: a slow `terminal.send` never holds up a `terminal.get`, and a
//   call's timeout starts only when its request is written.
// - Timeouts: `terminal.send` 75 s, everything else 10 s; a call that carries hc's own `timeout` (seconds: wait, a send
//   or run with wait) gets that plus a 5 s margin when it is longer.
// - A timeout, or a connection that closes after the request was written, rejects with `uncertain: true` and is never
//   retried: the caller decides (C6 shows it as uncertain). An hc error reply rejects with its `data.kind` and
//   `uncertain: false`. Anything that fails before the request is written (no core, the hello) is `uncertain: false`.
// - subscribe() runs `events.subscribe` on a connection of its own: the snapshot, then the events in seq order. A
//   `missed` is a new snapshot. A close, a bad line or 45 s without a line (hc sends a heartbeat every 15 s) reconnects
//   with backoff and delivers a fresh snapshot (hc's seq restarts with each core process). Never patched across a gap.
import net from 'node:net'
import type { HcEventLike, HcLike, HcTerminalLike } from '@factory-floor/chat-model/hc-port'
import { LineHcError, replyError } from './errors.ts'
import { refusal } from './guard.ts'
import { lineSplitter } from './lines.ts'

export const HC_GENERATION = 1
export const DEFAULT_TIMEOUT_MS = 10_000
export const SEND_TIMEOUT_MS = 75_000
export const HELLO_TIMEOUT_MS = 10_000
/** The longest line LineHc reads (a terminal.read of a big history is a few MiB). */
export const LINE_MAX_BYTES = 16 * 1024 * 1024
/** A subscription that hears nothing this long (no event, no heartbeat) is taken for lost. */
export const WATCHDOG_MS = 45_000
export const MAX_CONNECTIONS = 4

export interface SubscribeOptions {
  /** `events.subscribe` params: `labels`, `terminal`, `children_of`, `docs`. */
  params?: Record<string, unknown>
}

export interface LineHcOptions {
  /** The core's socket, e.g. `$HC_SOCKET` inside tools/hc-sandbox.sh. Never resolved, never started. */
  socket: string
  /** The environment the guard reads (HC_SANDBOX_ROOT, FF_CHAT_ALLOW_LIVE); default process.env. */
  env?: Readonly<Record<string, string | undefined>>
  /** Default call timeout, ms. */
  timeoutMs?: number
  /** Per-method call timeouts, ms; merged over `{ 'terminal.send': 75_000 }`. */
  methodTimeouts?: Record<string, number>
  helloTimeoutMs?: number
  /** At most this many call connections at once; more calls wait for one (unwritten, so never uncertain). */
  maxConnections?: number
  /** Subscription reconnect backoff, ms: the first wait, doubled per failure up to the second. */
  backoffMs?: readonly [number, number]
  watchdogMs?: number
  lineMaxBytes?: number
  /** Told of what a subscription handler threw, and of each reconnect; default: nothing. */
  onLog?: (message: string, error?: unknown) => void
}

/** The timeout a call gets: the method's own, or hc's `timeout` param (seconds) plus a margin when that is longer. */
export function timeoutFor(method: string, params: Record<string, unknown> | undefined, defaults: { timeoutMs: number; methodTimeouts: Record<string, number> }): number {
  const base = defaults.methodTimeouts[method] ?? defaults.timeoutMs
  const asked = params?.['timeout']
  const waits = method === 'terminal.wait' || params?.['wait'] === true
  if (waits && typeof asked === 'number' && Number.isFinite(asked) && asked > 0) return Math.max(base, asked * 1000 + 5_000)
  return base
}

type Pending = { id: number; method: string; resolve: (value: unknown) => void; reject: (error: LineHcError) => void; timer?: ReturnType<typeof setTimeout> }

/** One plain connection, said hello on, serving one call at a time. */
class Line {
  readonly socket: net.Socket
  pending: Pending | null = null
  closed = false
  #onClose: (line: Line) => void

  constructor(socket: net.Socket, lineMax: number, onClose: (line: Line) => void) {
    this.socket = socket
    this.#onClose = onClose
    socket.on(
      'data',
      lineSplitter(lineMax, (text) => this.#onLine(text), (bytes) => this.#fail(new LineHcError(`reply line over ${lineMax} bytes (${bytes})`, { kind: 'too_long', uncertain: true }))),
    )
    socket.on('error', () => {})
    socket.on('close', () => {
      this.closed = true
      const pending = this.pending
      this.pending = null
      if (pending) {
        clearTimeout(pending.timer)
        pending.reject(new LineHcError(`${pending.method}: the hc connection closed before an answer`, { kind: 'closed', uncertain: true }))
      }
      this.#onClose(this)
    })
  }

  send(pending: Pending, params: Record<string, unknown> | undefined, timeoutMs: number): void {
    this.pending = pending
    this.socket.ref()
    pending.timer = setTimeout(() => {
      if (this.pending !== pending) return
      this.pending = null
      // nothing else runs on this connection, so nothing was heard since the request: the line is dead to us
      this.socket.destroy()
      pending.reject(new LineHcError(`${pending.method}: no answer from hc in ${timeoutMs} ms`, { kind: 'timeout', uncertain: true }))
    }, timeoutMs)
    this.socket.write(`${JSON.stringify({ jsonrpc: '2.0', id: pending.id, method: pending.method, params: params ?? {} })}\n`)
  }

  #onLine(text: string): void {
    let message: Record<string, unknown>
    try {
      const parsed: unknown = JSON.parse(text)
      if (typeof parsed !== 'object' || parsed === null) throw new Error('not an object')
      message = parsed as Record<string, unknown>
    } catch {
      this.#fail(new LineHcError('hc sent a line that is not JSON-RPC', { kind: 'bad_reply', uncertain: true }))
      return
    }
    const pending = this.pending
    if (!pending || message['id'] !== pending.id) return // a notification, or an answer nobody waits for
    this.pending = null
    clearTimeout(pending.timer)
    this.socket.unref()
    if (message['error'] !== undefined) pending.reject(replyError(pending.method, message['error']))
    else pending.resolve(message['result'])
  }

  #fail(error: LineHcError): void {
    const pending = this.pending
    this.pending = null
    if (pending) {
      clearTimeout(pending.timer)
      pending.reject(new LineHcError(`${pending.method}: ${error.message}`, { kind: error.kind ?? 'bad_reply', uncertain: true }))
    }
    this.socket.destroy()
  }
}

/** Connect to a unix socket; ENOENT and ECONNREFUSED are `no_core` (nothing was written). */
function connectSocket(path: string): Promise<net.Socket> {
  return new Promise((resolve, reject) => {
    const socket = net.createConnection({ path })
    const onError = (error: NodeJS.ErrnoException) => {
      socket.destroy()
      const none = error.code === 'ENOENT' || error.code === 'ECONNREFUSED'
      reject(new LineHcError(`cannot connect to hc at ${path}: ${error.code ?? error.message}`, { kind: none ? 'no_core' : 'io', uncertain: false }))
    }
    socket.once('error', onError)
    socket.once('connect', () => {
      socket.off('error', onError)
      resolve(socket)
    })
  })
}

let nextId = 1

/**
 * Say hello on a fresh plain connection: `{generation: 1}` and no framing. Resolves with the hello result once the
 * answer line is in; the socket is then ready for one call. Any failure here is before a call's request: not uncertain.
 */
async function openPlain(path: string, timeoutMs: number, lineMax: number): Promise<{ socket: net.Socket; hello: Record<string, unknown> }> {
  const socket = await connectSocket(path)
  return new Promise((resolve, reject) => {
    const id = nextId++
    let done = false
    const finish = (error: LineHcError | null, hello?: Record<string, unknown>) => {
      if (done) return
      done = true
      clearTimeout(timer)
      socket.off('data', feed)
      socket.off('close', onClose)
      if (error) {
        socket.destroy()
        reject(error)
      } else resolve({ socket, hello: hello ?? {} })
    }
    const feed = lineSplitter(
      lineMax,
      (text) => {
        let message: Record<string, unknown> | null = null
        try {
          message = JSON.parse(text) as Record<string, unknown>
        } catch {}
        if (!message || message['id'] !== id) return finish(new LineHcError('hello: hc sent something else', { kind: 'bad_hello', uncertain: false }))
        if (message['error'] !== undefined) {
          const error = replyError('hello', message['error'])
          return finish(new LineHcError(error.message, { kind: error.kind ?? 'bad_hello', ...(error.hint !== undefined ? { hint: error.hint } : {}), uncertain: false }))
        }
        const result = message['result']
        if (typeof result !== 'object' || result === null || (result as Record<string, unknown>)['generation'] !== HC_GENERATION) {
          return finish(new LineHcError('hello: hc does not speak generation 1', { kind: 'unsupported_generation', uncertain: false }))
        }
        finish(null, result as Record<string, unknown>)
      },
      () => finish(new LineHcError('hello: answer line too long', { kind: 'bad_hello', uncertain: false })),
    )
    const onClose = () => finish(new LineHcError('hello: hc closed the connection', { kind: 'closed', uncertain: false }))
    const timer = setTimeout(() => finish(new LineHcError(`hello: no answer in ${timeoutMs} ms`, { kind: 'timeout', uncertain: false })), timeoutMs)
    socket.on('data', feed)
    socket.on('close', onClose)
    socket.on('error', () => {})
    socket.write(`${JSON.stringify({ jsonrpc: '2.0', id, method: 'hello', params: { generation: HC_GENERATION } })}\n`)
  })
}

export class LineHc implements HcLike {
  readonly socketPath: string
  readonly #timeouts: { timeoutMs: number; methodTimeouts: Record<string, number> }
  readonly #helloTimeoutMs: number
  readonly #maxConnections: number
  readonly #backoff: readonly [number, number]
  readonly #watchdogMs: number
  readonly #lineMax: number
  readonly #log: (message: string, error?: unknown) => void
  readonly #idle: Line[] = []
  readonly #lines = new Set<Line>()
  #opening = 0
  readonly #queue: { wake: (line: Line | null) => void; fail: (error: LineHcError) => void }[] = []
  readonly #subscriptions = new Set<Subscription>()
  #closed = false
  /** The hello result of the last connection made (methods, features, version, core). */
  hello: Record<string, unknown> | null = null

  constructor(options: LineHcOptions) {
    const why = refusal(options.socket, options.env ?? process.env)
    if (why) throw new LineHcError(`LineHc: ${why}`, { kind: 'refused', uncertain: false })
    this.socketPath = options.socket
    this.#timeouts = {
      timeoutMs: options.timeoutMs ?? DEFAULT_TIMEOUT_MS,
      methodTimeouts: { 'terminal.send': SEND_TIMEOUT_MS, ...options.methodTimeouts },
    }
    this.#helloTimeoutMs = options.helloTimeoutMs ?? HELLO_TIMEOUT_MS
    this.#maxConnections = Math.max(1, options.maxConnections ?? MAX_CONNECTIONS)
    this.#backoff = options.backoffMs ?? [200, 10_000]
    this.#watchdogMs = options.watchdogMs ?? WATCHDOG_MS
    this.#lineMax = options.lineMaxBytes ?? LINE_MAX_BYTES
    this.#log = options.onLog ?? (() => {})
  }

  /** Call one hc method. Never retried: see the rules at the top of this file. */
  async call<T = unknown>(method: string, params?: Record<string, unknown>, opts?: { timeoutMs?: number }): Promise<T> {
    if (this.#closed) throw new LineHcError(`${method}: LineHc is closed`, { kind: 'closed', uncertain: false })
    const timeoutMs = opts?.timeoutMs ?? timeoutFor(method, params, this.#timeouts)
    const line = await this.#take(timeoutMs)
    return new Promise<T>((resolve, reject) => {
      const pending: Pending = {
        id: nextId++,
        method,
        resolve: (value) => {
          this.#give(line)
          resolve(value as T)
        },
        reject: (error) => {
          if (!error.uncertain) this.#give(line)
          reject(error)
        },
      }
      line.send(pending, params, timeoutMs)
    })
  }

  subscribe(
    h: { snapshot(terminals: HcTerminalLike[], seq: number): void; event(ev: HcEventLike): void; lost?(why: string): void },
    opts: SubscribeOptions = {},
  ): () => void {
    if (this.#closed) throw new LineHcError('subscribe: LineHc is closed', { kind: 'closed', uncertain: false })
    const sub = new Subscription(this.socketPath, h, opts.params ?? {}, {
      helloTimeoutMs: this.#helloTimeoutMs,
      backoff: this.#backoff,
      watchdogMs: this.#watchdogMs,
      lineMax: this.#lineMax,
      log: this.#log,
    })
    this.#subscriptions.add(sub)
    sub.start()
    return () => {
      this.#subscriptions.delete(sub)
      sub.stop()
    }
  }

  /** Drop every connection and subscription; calls under way reject (uncertain if their request was written). */
  close(): void {
    this.#closed = true
    for (const waiter of this.#queue.splice(0)) waiter.fail(new LineHcError('LineHc closed', { kind: 'closed', uncertain: false }))
    for (const line of this.#lines) line.socket.destroy()
    for (const sub of this.#subscriptions) sub.stop()
    this.#subscriptions.clear()
  }

  /** A connection for one call: an idle one, a new one while under the cap, else the next one given back or freed. */
  async #take(timeoutMs: number): Promise<Line> {
    const deadline = Date.now() + timeoutMs
    for (;;) {
      if (this.#closed) throw new LineHcError('LineHc closed', { kind: 'closed', uncertain: false })
      const idle = this.#idle.pop()
      if (idle) {
        if (idle.closed) continue
        return idle
      }
      if (this.#lines.size + this.#opening < this.#maxConnections) return this.#open()
      const given = await this.#wait(deadline - Date.now())
      if (given) return given
      // null: a connection closed, so there is room to open one
    }
  }

  async #open(): Promise<Line> {
    this.#opening++
    try {
      const { socket, hello } = await openPlain(this.socketPath, this.#helloTimeoutMs, this.#lineMax)
      this.hello = hello
      if (this.#closed) {
        socket.destroy()
        throw new LineHcError('LineHc closed', { kind: 'closed', uncertain: false })
      }
      const line = new Line(socket, this.#lineMax, (gone) => this.#drop(gone))
      this.#lines.add(line)
      return line
    } finally {
      this.#opening--
    }
  }

  /** Wait for a connection: resolves with one given back, or null when one closed; never written, so a timeout is definite. */
  #wait(ms: number): Promise<Line | null> {
    return new Promise<Line | null>((resolve, reject) => {
      const waiter = {
        wake: (line: Line | null) => {
          clearTimeout(timer)
          resolve(line)
        },
        fail: (error: LineHcError) => {
          clearTimeout(timer)
          reject(error)
        },
      }
      const timer = setTimeout(() => {
        const at = this.#queue.indexOf(waiter)
        if (at >= 0) this.#queue.splice(at, 1)
        reject(new LineHcError('no free hc connection in time', { kind: 'timeout', uncertain: false }))
      }, Math.max(0, ms))
      this.#queue.push(waiter)
    })
  }

  #give(line: Line): void {
    if (line.closed || this.#closed) return
    const waiter = this.#queue.shift()
    if (waiter) waiter.wake(line)
    else {
      line.socket.unref()
      this.#idle.push(line)
    }
  }

  #drop(line: Line): void {
    this.#lines.delete(line)
    const at = this.#idle.indexOf(line)
    if (at >= 0) this.#idle.splice(at, 1)
    this.#queue.shift()?.wake(null)
  }
}

type Handlers = { snapshot(terminals: HcTerminalLike[], seq: number): void; event(ev: HcEventLike): void; lost?(why: string): void }
type SubscriptionOptions = {
  helloTimeoutMs: number
  backoff: readonly [number, number]
  watchdogMs: number
  lineMax: number
  log: (message: string, error?: unknown) => void
}

/** One `events.subscribe` on its own plain connection, kept up until stopped. */
class Subscription {
  readonly #path: string
  readonly #h: Handlers
  readonly #params: Record<string, unknown>
  readonly #o: SubscriptionOptions
  #socket: net.Socket | null = null
  /** Bumped on every (re)connect: lines and closes of an older socket are ignored. */
  #generation = 0
  #seq = -1
  #failures = 0
  #retry: ReturnType<typeof setTimeout> | undefined
  #watchdog: ReturnType<typeof setTimeout> | undefined
  #stopped = false

  constructor(path: string, h: Handlers, params: Record<string, unknown>, o: SubscriptionOptions) {
    this.#path = path
    this.#h = h
    this.#params = params
    this.#o = o
  }

  start(): void {
    void this.#connect()
  }

  stop(): void {
    this.#stopped = true
    this.#generation++
    clearTimeout(this.#retry)
    clearTimeout(this.#watchdog)
    this.#socket?.destroy()
    this.#socket = null
  }

  async #connect(): Promise<void> {
    if (this.#stopped) return
    const generation = ++this.#generation
    let socket: net.Socket
    try {
      ;({ socket } = await openPlain(this.#path, this.#o.helloTimeoutMs, this.#o.lineMax))
    } catch (error) {
      if (generation === this.#generation) this.#lost(`connect: ${(error as Error).message}`)
      return
    }
    if (generation !== this.#generation || this.#stopped) {
      socket.destroy()
      return
    }
    this.#socket = socket
    const id = nextId++
    let subscribed = false
    socket.on(
      'data',
      lineSplitter(
        this.#o.lineMax,
        (text) => {
          if (generation !== this.#generation) return
          this.#heard(generation)
          let message: Record<string, unknown>
          try {
            const parsed: unknown = JSON.parse(text)
            if (typeof parsed !== 'object' || parsed === null) throw new Error('not an object')
            message = parsed as Record<string, unknown>
          } catch {
            return this.#lost('a line that is not JSON')
          }
          if (!subscribed) {
            if (message['id'] !== id) return
            if (message['error'] !== undefined) return this.#lost(`events.subscribe: ${replyError('events.subscribe', message['error']).message}`)
            const result = message['result'] as Record<string, unknown> | undefined
            if (!result || !Array.isArray(result['terminals']) || typeof result['seq'] !== 'number') return this.#lost('events.subscribe: no snapshot in the answer')
            subscribed = true
            this.#failures = 0
            this.#snapshot(result['terminals'] as HcTerminalLike[], result['seq'])
            return
          }
          this.#onMessage(message)
        },
        () => {
          if (generation === this.#generation) this.#lost('a line over the size limit')
        },
      ),
    )
    socket.on('error', () => {})
    socket.on('close', () => {
      if (generation === this.#generation) this.#lost('the hc connection closed')
    })
    this.#heard(generation)
    socket.write(`${JSON.stringify({ jsonrpc: '2.0', id, method: 'events.subscribe', params: this.#params })}\n`)
  }

  #onMessage(message: Record<string, unknown>): void {
    const method = message['method']
    const params = typeof message['params'] === 'object' && message['params'] !== null ? (message['params'] as Record<string, unknown>) : {}
    if (method === 'event') {
      if (typeof params['seq'] === 'number') {
        if (params['seq'] <= this.#seq) return
        this.#seq = params['seq']
      }
      this.#call(() => this.#h.event(params as HcEventLike))
    } else if (method === 'missed') {
      // the subscriber fell behind: the params are a fresh snapshot, unless their shape is unknown
      if (Array.isArray(params['terminals']) && typeof params['seq'] === 'number') this.#snapshot(params['terminals'] as HcTerminalLike[], params['seq'])
      else this.#lost('a missed notification without a snapshot')
    }
    // heartbeat: liveness only (#heard already ran)
  }

  #snapshot(terminals: HcTerminalLike[], seq: number): void {
    this.#seq = seq
    this.#call(() => this.#h.snapshot(terminals, seq))
  }

  #call(fn: () => void): void {
    try {
      fn()
    } catch (error) {
      this.#o.log('LineHc: a subscription handler threw', error)
    }
  }

  #heard(generation: number): void {
    clearTimeout(this.#watchdog)
    this.#watchdog = setTimeout(() => {
      if (generation === this.#generation) this.#lost(`nothing heard in ${this.#o.watchdogMs} ms`)
    }, this.#o.watchdogMs)
  }

  /** The stream is gone or untrustworthy: tell the handler, drop the socket, reconnect after a backoff. */
  #lost(why: string): void {
    if (this.#stopped) return
    this.#generation++
    clearTimeout(this.#watchdog)
    this.#socket?.destroy()
    this.#socket = null
    this.#call(() => this.#h.lost?.(why))
    const [first, max] = this.#o.backoff
    const wait = Math.min(max, first * 2 ** this.#failures)
    this.#failures++
    this.#o.log(`LineHc: subscription lost (${why}); reconnecting in ${wait} ms`)
    clearTimeout(this.#retry)
    this.#retry = setTimeout(() => void this.#connect(), wait)
  }
}
