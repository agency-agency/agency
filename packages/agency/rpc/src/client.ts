// The control client: the CLI's, the MCP bridge's and the specs' end of the control socket. Calls are matched by
// id and may run side by side on one connection. A call that gets no answer in time, or whose connection closes
// before the answer, fails `uncertain`: the floor may have carried it out, so it is never retried here.

import { createConnection } from 'node:net'
import type { Socket } from 'node:net'

import { ControlError, JSONRPC, LineReader, MAX_LINE_BYTES, encodeLine, parseLine } from './wire.ts'
import type { JsonRpcMessage } from './wire.ts'

export interface ConnectOptions {
  /** Default per-call timeout (ms). Default 30 s. */
  timeoutMs?: number
  /** Default 5 s. */
  connectTimeoutMs?: number
  maxLineBytes?: number
}

export interface CallOptions {
  timeoutMs?: number
  signal?: AbortSignal
}

export interface ControlStream<T> {
  /** The reply to the call that opened the stream. */
  result: T
  close(): void
}

interface Pending {
  method: string
  resolve(value: unknown): void
  reject(error: ControlError): void
  timer: NodeJS.Timeout
  cleanup(): void
}

export class ControlClient {
  readonly path: string
  /** Settles with the reason once the connection is closed. */
  readonly closed: Promise<string>

  private readonly socket: Socket
  private readonly timeoutMs: number
  private readonly pending = new Map<number, Pending>()
  private readonly listeners = new Map<string, Set<(params: unknown) => void>>()
  private nextId = 1
  private why: string | undefined
  private lastServerError: string | undefined
  private settleClosed!: (why: string) => void

  private constructor(path: string, socket: Socket, options: ConnectOptions) {
    this.path = path
    this.socket = socket
    this.timeoutMs = options.timeoutMs ?? 30_000
    this.closed = new Promise((resolve) => {
      this.settleClosed = resolve
    })
    const reader = new LineReader({
      maxBytes: options.maxLineBytes ?? MAX_LINE_BYTES,
      onLine: (line) => this.onLine(line),
      onOverflow: (bytes) => this.shut(`the floor sent a line over the limit (${bytes} bytes)`),
    })
    socket.on('data', (chunk: Buffer) => reader.push(chunk))
    socket.on('error', (error) => this.shut(`connection error: ${error.message}`))
    socket.once('close', () => this.shut('the connection closed'))
  }

  /** Connect to a floor. Nothing listening is `unavailable`; a socket we may not open is `forbidden`. */
  static connect(path: string, options: ConnectOptions = {}): Promise<ControlClient> {
    return new Promise((resolve, reject) => {
      const socket = createConnection(path)
      const timer = setTimeout(() => {
        socket.destroy()
        reject(new ControlError('unavailable', `no answer from ${path} in ${options.connectTimeoutMs ?? 5000} ms`))
      }, options.connectTimeoutMs ?? 5000)
      const onError = (error: NodeJS.ErrnoException) => {
        clearTimeout(timer)
        reject(connectError(path, error))
      }
      socket.once('error', onError)
      socket.once('connect', () => {
        clearTimeout(timer)
        socket.off('error', onError)
        resolve(new ControlClient(path, socket, options))
      })
    })
  }

  call<T = unknown>(method: string, params?: unknown, options: CallOptions = {}): Promise<T> {
    return new Promise<T>((resolve, reject) => {
      if (this.why !== undefined) {
        reject(new ControlError('unavailable', `not connected: ${this.why}`))
        return
      }
      if (options.signal?.aborted) {
        reject(new ControlError('unavailable', `${method} was cancelled before it was sent`))
        return
      }
      const id = this.nextId++
      const timeoutMs = options.timeoutMs ?? this.timeoutMs
      const onAbort = () => this.fail(id, new ControlError('unavailable', `${method} was cancelled`, { uncertain: true }))
      const entry: Pending = {
        method,
        resolve: (value) => resolve(value as T),
        reject,
        timer: setTimeout(() => {
          this.fail(id, new ControlError('unavailable', `no answer to ${method} in ${timeoutMs} ms`, { uncertain: true }))
        }, timeoutMs),
        cleanup: () => options.signal?.removeEventListener('abort', onAbort),
      }
      this.pending.set(id, entry)
      options.signal?.addEventListener('abort', onAbort, { once: true })
      this.write({ jsonrpc: JSONRPC, id, method, ...(params === undefined ? {} : { params }) })
    })
  }

  /** A notification to the floor (no answer). */
  notify(method: string, params?: unknown): void {
    if (this.why !== undefined) throw new ControlError('unavailable', `not connected: ${this.why}`)
    this.write({ jsonrpc: JSONRPC, method, ...(params === undefined ? {} : { params }) })
  }

  /** Handle the floor's notifications named `method`. Returns the disposer. */
  onNotification(method: string, handler: (params: unknown) => void): () => void {
    let set = this.listeners.get(method)
    if (!set) {
      set = new Set()
      this.listeners.set(method, set)
    }
    set.add(handler)
    return () => {
      set.delete(handler)
      if (set.size === 0) this.listeners.delete(method)
    }
  }

  /**
   * Open a stream: call `method`, then hand each notification named `method` to `onItem`. The handler is in place
   * before the call is written, so nothing sent right after the reply is lost.
   */
  async subscribe<T = unknown>(
    method: string,
    params: unknown,
    onItem: (params: unknown) => void,
    options?: CallOptions,
  ): Promise<ControlStream<T>> {
    const dispose = this.onNotification(method, onItem)
    try {
      const result = await this.call<T>(method, params, options)
      return { result, close: dispose }
    } catch (error) {
      dispose()
      throw error
    }
  }

  close(): void {
    this.socket.end()
    this.shut('closed by the client')
  }

  private write(message: JsonRpcMessage): void {
    this.socket.write(encodeLine(message))
  }

  private onLine(line: string): void {
    const parsed = parseLine(line)
    if (parsed.type === 'notification') {
      for (const handler of this.listeners.get(parsed.message.method) ?? []) handler(parsed.message.params)
      return
    }
    if (parsed.type !== 'response') return
    const message = parsed.message
    if (message.id === null) {
      // An error addressed to no call (a line of ours the floor refused): it ends the connection next, and its
      // words become the reason.
      if ('error' in message) this.lastServerError = message.error.message
      return
    }
    if (typeof message.id !== 'number') return
    const entry = this.pending.get(message.id)
    if (!entry) return
    this.pending.delete(message.id)
    clearTimeout(entry.timer)
    entry.cleanup()
    if ('error' in message) entry.reject(ControlError.fromWire(message.error))
    else entry.resolve(message.result)
  }


  private fail(id: number, error: ControlError): void {
    const entry = this.pending.get(id)
    if (!entry) return
    this.pending.delete(id)
    clearTimeout(entry.timer)
    entry.cleanup()
    entry.reject(error)
  }

  private shut(why: string): void {
    if (this.why !== undefined) return
    this.why = this.lastServerError === undefined ? why : `${why}: ${this.lastServerError}`
    this.socket.destroy()
    for (const [id, entry] of [...this.pending]) {
      this.fail(id, new ControlError('unavailable', `${this.why} before ${entry.method} was answered`, { uncertain: true }))
    }
    this.listeners.clear()
    this.settleClosed(this.why)
  }
}

function connectError(path: string, error: NodeJS.ErrnoException): ControlError {
  if (error.code === 'ENOENT' || error.code === 'ECONNREFUSED') {
    return new ControlError('unavailable', `no floor listens at ${path}`, {
      hint: 'start it with agency serve, or set AGENCY_FLOOR_SOCKET',
      cause: error,
    })
  }
  if (error.code === 'EACCES' || error.code === 'EPERM') {
    return new ControlError('forbidden', `may not open ${path}`, { cause: error })
  }
  return new ControlError('unavailable', `cannot connect to ${path}: ${error.message}`, { cause: error })
}
