// The control server: the floor's end of the control socket. It owns the transport rules (plan P2 §2.7, F6):
// the socket sits in a 0700 directory with mode 0600, its path fits 107 bytes, a leftover socket is removed only
// after a connect to it failed, each connection has its own identity (set by `hello`), and streams are
// notifications on the caller's connection. What each method does, and who may call it, is `dispatch`'s (F12).

import { createConnection, createServer } from 'node:net'
import type { Server, Socket } from 'node:net'
import { chmod, lstat, unlink } from 'node:fs/promises'
import { dirname } from 'node:path'

import { checkSocketPath, privateDir } from './env.ts'
import { ControlError, ERROR_CODES, JSONRPC, LineReader, MAX_LINE_BYTES, encodeLine, isObject, lineBytes, parseLine } from './wire.ts'
import type { JsonRpcId, JsonRpcMessage } from './wire.ts'

/** A connection's view for handlers. */
export interface ControlConnection<I> {
  readonly id: number
  /** Set once `hello` (or the implicit hello before the first other call) succeeded. */
  readonly identity: I | undefined
  /** What `hello` answered, for `whoami`. */
  readonly hello: unknown
  /** Aborted when the connection ends: stream handlers stop on it. */
  readonly signal: AbortSignal
  /** Send a notification on this connection. False once it is closed. A stream names it after its method. */
  notify(method: string, params?: unknown): boolean
  close(): void
}

export interface ControlCall<I> {
  method: string
  /** Undefined for a notification (no reply is sent). */
  id: JsonRpcId | undefined
  identity: I
  connection: ControlConnection<I>
}

export interface HelloOutcome<I> {
  identity: I
  /** The `hello` reply. */
  result: unknown
}

export interface ControlServerOptions<I> {
  path: string
  /**
   * Resolve a connection's identity from its `hello` params. A connection whose first call is not `hello` gets
   * `onHello({})`. Throw a `ControlError` to refuse: the connection then answers every call with that error.
   */
  onHello(params: Record<string, unknown>, connection: { id: number }): HelloOutcome<I> | Promise<HelloOutcome<I>>
  /** Answer one call. Throw a `ControlError` for an error with a kind; anything else is `internal`. */
  dispatch(method: string, params: unknown, call: ControlCall<I>): unknown
  maxLineBytes?: number
  /** A connection whose unread output passes this is cut (a stream nobody reads). Default 8 MiB. */
  maxPendingBytes?: number
  /** Unexpected failures: internal errors from `dispatch`, a stream line too long to send. */
  onError?(error: unknown, context: { method?: string; connection: number }): void
}

export interface ControlServer {
  readonly path: string
  readonly connections: number
  close(): Promise<void>
}

const STALE_PROBE_MS = 1000

export async function createControlServer<I>(options: ControlServerOptions<I>): Promise<ControlServer> {
  const path = checkSocketPath(options.path)
  const maxLineBytes = options.maxLineBytes ?? MAX_LINE_BYTES
  const maxPendingBytes = options.maxPendingBytes ?? 8 * 1024 * 1024
  await privateDir(dirname(path))
  await clearStaleSocket(path)

  const live = new Set<Connection<I>>()
  let nextId = 1
  const server = createServer((socket) => {
    const connection = new Connection<I>(nextId++, socket, options, maxLineBytes, maxPendingBytes)
    live.add(connection)
    socket.once('close', () => live.delete(connection))
  })
  await listen(server, path)
  await chmod(path, 0o600)
  const inode = (await lstat(path)).ino

  let closing: Promise<void> | undefined
  return {
    path,
    get connections() {
      return live.size
    },
    close() {
      closing ??= (async () => {
        const closed = new Promise<void>((resolve) => server.close(() => resolve()))
        for (const connection of live) connection.close()
        await closed
        try {
          if ((await lstat(path)).ino === inode) await unlink(path)
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
        }
      })()
      return closing
    },
  }
}

class Connection<I> implements ControlConnection<I> {
  readonly id: number
  identity: I | undefined
  hello: unknown
  private readonly abort = new AbortController()
  private greeting: Promise<I> | undefined
  private readonly reader: LineReader

  constructor(
    id: number,
    private readonly socket: Socket,
    private readonly options: ControlServerOptions<I>,
    private readonly maxLineBytes: number,
    private readonly maxPendingBytes: number,
  ) {
    this.id = id
    this.reader = new LineReader({
      maxBytes: maxLineBytes,
      onLine: (line) => this.onLine(line),
      onOverflow: () => this.refuseOversize(),
    })
    socket.on('data', (chunk: Buffer) => this.reader.push(chunk))
    socket.on('error', () => socket.destroy())
    socket.once('close', () => this.abort.abort())
  }

  get signal(): AbortSignal {
    return this.abort.signal
  }

  notify(method: string, params?: unknown): boolean {
    return this.write({ jsonrpc: JSONRPC, method, ...(params === undefined ? {} : { params }) }, method)
  }

  close(): void {
    this.socket.destroy()
  }

  private onLine(line: string): void {
    const parsed = parseLine(line)
    if (parsed.type === 'invalid') {
      this.write({ jsonrpc: JSONRPC, id: parsed.id, error: parsed.error.toJSON() })
      return
    }
    if (parsed.type === 'response') return
    const message = parsed.message
    const id = parsed.type === 'request' ? parsed.message.id : undefined
    void this.handle(message.method, message.params, id)
  }

  private async handle(method: string, params: unknown, id: JsonRpcId | undefined): Promise<void> {
    try {
      const result = method === 'hello' ? await this.sayHello(params) : await this.call(method, params, id)
      if (id !== undefined) this.reply(id, method, result)
    } catch (error) {
      if (id !== undefined) this.write({ jsonrpc: JSONRPC, id, error: this.errorOf(error, method).toJSON() })
      else if (!(error instanceof ControlError)) this.options.onError?.(error, { method, connection: this.id })
    }
  }

  private async sayHello(params: unknown): Promise<unknown> {
    if (this.greeting) throw new ControlError('conflict', 'this connection already said hello', { hint: 'open a new connection' })
    if (params !== undefined && !isObject(params)) throw new ControlError('invalid_params', 'hello takes an object')
    const outcome = this.greet(params ?? {})
    this.greeting = outcome.then((o) => o.identity)
    // A refused hello poisons the connection: later calls await this and fail with the same error.
    this.greeting.catch(() => {})
    const { identity, result } = await outcome
    this.identity = identity
    this.hello = result
    return result
  }

  /** `onHello` as a promise, so that a synchronous throw refuses the connection like a rejection does. */
  private async greet(params: Record<string, unknown>): Promise<HelloOutcome<I>> {
    return this.options.onHello(params, { id: this.id })
  }

  private async call(method: string, params: unknown, id: JsonRpcId | undefined): Promise<unknown> {
    if (!this.greeting) {
      this.greeting = this.greet({}).then((o) => {
        this.identity = o.identity
        this.hello = o.result
        return o.identity
      })
      this.greeting.catch(() => {})
    }
    const identity = await this.greeting
    return this.options.dispatch(method, params, { method, id, identity, connection: this })
  }

  private reply(id: JsonRpcId, method: string, result: unknown): void {
    const message: JsonRpcMessage = { jsonrpc: JSONRPC, id, result: result === undefined ? null : result }
    if (lineBytes(encodeLine(message)) > this.maxLineBytes) {
      const error = new ControlError('internal', `the answer to ${method} is over ${this.maxLineBytes} bytes`, {
        hint: 'ask for less (a narrower view, fewer lines)',
      })
      this.write({ jsonrpc: JSONRPC, id, error: error.toJSON() })
      return
    }
    this.write(message)
  }

  private errorOf(error: unknown, method: string): ControlError {
    if (error instanceof ControlError) return error
    this.options.onError?.(error, { method, connection: this.id })
    const message = error instanceof Error ? error.message : String(error)
    return new ControlError('internal', `internal error in ${method}: ${message}`, { rpcCode: ERROR_CODES.internal })
  }

  private write(message: JsonRpcMessage, stream?: string): boolean {
    if (this.socket.destroyed || this.socket.writableEnded) return false
    const line = encodeLine(message)
    if (lineBytes(line) > this.maxLineBytes) {
      // Only a notification gets here (replies are checked first): the stream is broken, so end it.
      this.options.onError?.(new Error(`a ${stream ?? 'stream'} notification is over ${this.maxLineBytes} bytes`), {
        connection: this.id,
        ...(stream === undefined ? {} : { method: stream }),
      })
      this.socket.destroy()
      return false
    }
    this.socket.write(line)
    if (this.socket.writableLength > this.maxPendingBytes) {
      this.socket.destroy()
      return false
    }
    return true
  }

  private refuseOversize(): void {
    const error = new ControlError('invalid_params', `line over ${this.maxLineBytes} bytes; closing the connection`, {
      rpcCode: ERROR_CODES.invalidRequest,
    })
    this.socket.pause()
    this.socket.end(encodeLine({ jsonrpc: JSONRPC, id: null, error: error.toJSON() }), () => this.socket.destroy())
  }
}

function listen(server: Server, path: string): Promise<void> {
  return new Promise((resolve, reject) => {
    server.once('error', reject)
    server.listen(path, () => {
      server.off('error', reject)
      resolve()
    })
  })
}

/**
 * Remove a socket left by a floor that died, but only after a connect to it failed. A path that is not a socket,
 * or a socket something still answers on, is refused.
 */
async function clearStaleSocket(path: string): Promise<void> {
  let info
  try {
    info = await lstat(path)
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return
    throw error
  }
  if (!info.isSocket()) throw new ControlError('conflict', `${path} exists and is not a socket; refusing to remove it`)
  if (await answers(path)) {
    throw new ControlError('conflict', `a floor already listens on ${path}`, { hint: 'stop it first, or pick another profile' })
  }
  try {
    await unlink(path)
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
  }
}

function answers(path: string): Promise<boolean> {
  return new Promise((resolve, reject) => {
    const probe = createConnection(path)
    const timer = setTimeout(() => {
      probe.destroy()
      resolve(true)
    }, STALE_PROBE_MS)
    probe.once('connect', () => {
      clearTimeout(timer)
      probe.destroy()
      resolve(true)
    })
    probe.once('error', (error: NodeJS.ErrnoException) => {
      clearTimeout(timer)
      if (error.code === 'ECONNREFUSED' || error.code === 'ENOENT') resolve(false)
      else reject(error)
    })
  })
}
