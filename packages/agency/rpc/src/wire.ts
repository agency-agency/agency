// The control wire: line-delimited JSON-RPC 2.0 on the floor's local socket (plan P2 §2.7). One message per line,
// UTF-8, at most MAX_LINE_BYTES per line in either direction; a peer that sends a longer line is cut off. Errors
// carry a stable `data.kind`. A stream (such as `events.watch`) is a call whose reply is followed by notifications
// on the same connection, each named after the method that opened it.

import { AgencyError } from '@agency/error'

export const JSONRPC = '2.0'

/** 1 MiB, newline excluded. */
export const MAX_LINE_BYTES = 1024 * 1024

export const ERROR_KINDS = [
  'not_found',
  'invalid_params',
  'forbidden',
  'unavailable',
  'blocked',
  'conflict',
  'later',
  'internal',
] as const

export type ErrorKind = (typeof ERROR_KINDS)[number]

/** JSON-RPC error codes: the standard ones, and -32000 for every domain kind. */
export const ERROR_CODES = {
  parse: -32700,
  invalidRequest: -32600,
  methodNotFound: -32601,
  invalidParams: -32602,
  internal: -32603,
  domain: -32000,
} as const

/** CLI exit codes, as hc's: usage 2, not_found 3, unavailable 5, invalid_params 6, blocked 9, conflict 10, forbidden 13. */
export const EXIT_CODES = {
  usage: 2,
  not_found: 3,
  unavailable: 5,
  invalid_params: 6,
  blocked: 9,
  conflict: 10,
  forbidden: 13,
} as const

export function exitCode(kind: string | undefined): number {
  if (kind !== undefined && Object.hasOwn(EXIT_CODES, kind)) return EXIT_CODES[kind as keyof typeof EXIT_CODES]
  return 1
}

export type JsonRpcId = number | string

export interface JsonRpcRequest {
  jsonrpc: typeof JSONRPC
  id: JsonRpcId
  method: string
  params?: unknown
}

export interface JsonRpcNotification {
  jsonrpc: typeof JSONRPC
  method: string
  params?: unknown
}

export interface JsonRpcErrorObject {
  code: number
  message: string
  data: { kind: ErrorKind | (string & {}); hint?: string; [key: string]: unknown }
}

export type JsonRpcResponse =
  | { jsonrpc: typeof JSONRPC; id: JsonRpcId | null; result: unknown }
  | { jsonrpc: typeof JSONRPC; id: JsonRpcId | null; error: JsonRpcErrorObject }

export type JsonRpcMessage = JsonRpcRequest | JsonRpcNotification | JsonRpcResponse

export interface ControlErrorOptions {
  hint?: string
  /** The JSON-RPC code of the reply; default by kind. */
  rpcCode?: number
  /** Extra `data` fields (never `kind` or `hint`). */
  data?: Record<string, unknown>
  /** The outcome is unknown: no answer came after the request was written. Never retried. */
  uncertain?: boolean
  cause?: unknown
}

/** An error with a stable kind, on either side of the wire. Its `code` is the kind, as on every `AgencyError`; the JSON-RPC number is `rpcCode`. */
export class ControlError extends AgencyError {
  readonly kind: ErrorKind | (string & {})
  readonly hint: string | undefined
  readonly rpcCode: number
  readonly data: Record<string, unknown>
  readonly uncertain: boolean

  constructor(kind: ErrorKind | (string & {}), message: string, options: ControlErrorOptions = {}) {
    super(message, kind, options.cause === undefined ? undefined : { cause: options.cause })
    this.kind = kind
    this.hint = options.hint
    this.rpcCode = options.rpcCode ?? defaultCode(kind)
    this.data = options.data ?? {}
    this.uncertain = options.uncertain ?? false
  }

  toJSON(): JsonRpcErrorObject {
    const data: JsonRpcErrorObject['data'] = { ...this.data, kind: this.kind }
    if (this.hint !== undefined) data.hint = this.hint
    // The outcome is unknown (an hc call that got no answer): the caller reads it back as `uncertain`.
    if (this.uncertain) data.uncertain = true
    return { code: this.rpcCode, message: this.message, data }
  }

  /** The error a client raises for an error reply. */
  static fromWire(error: unknown): ControlError {
    if (!isObject(error)) return new ControlError('internal', 'malformed error reply')
    const data = isObject(error.data) ? { ...error.data } : {}
    const kind = typeof data.kind === 'string' ? data.kind : kindOfCode(error.code)
    const hint = typeof data.hint === 'string' ? data.hint : undefined
    const uncertain = data.uncertain === true
    delete data.kind
    delete data.hint
    delete data.uncertain
    const message = typeof error.message === 'string' ? error.message : kind
    const rpcCode = typeof error.code === 'number' ? error.code : defaultCode(kind)
    return new ControlError(kind, message, { rpcCode, data, ...(hint === undefined ? {} : { hint }), ...(uncertain ? { uncertain } : {}) })
  }
}

function defaultCode(kind: string): number {
  if (kind === 'invalid_params') return ERROR_CODES.invalidParams
  if (kind === 'internal') return ERROR_CODES.internal
  return ERROR_CODES.domain
}

function kindOfCode(code: unknown): ErrorKind {
  if (code === ERROR_CODES.methodNotFound) return 'not_found'
  if (code === ERROR_CODES.invalidParams || code === ERROR_CODES.invalidRequest || code === ERROR_CODES.parse) {
    return 'invalid_params'
  }
  return 'internal'
}

export function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/** One message as a wire line (newline included). */
export function encodeLine(message: JsonRpcMessage): string {
  return `${JSON.stringify(message)}\n`
}

/** The byte length of a line without its newline. */
export function lineBytes(line: string): number {
  return Buffer.byteLength(line, 'utf8') - (line.endsWith('\n') ? 1 : 0)
}

export type Parsed =
  | { type: 'request'; message: JsonRpcRequest }
  | { type: 'notification'; message: JsonRpcNotification }
  | { type: 'response'; message: JsonRpcResponse }
  | { type: 'invalid'; id: JsonRpcId | null; error: ControlError }

/** Parse one line into a request, a notification, a response, or the error to answer it with. */
export function parseLine(line: string): Parsed {
  let value: unknown
  try {
    value = JSON.parse(line)
  } catch {
    return { type: 'invalid', id: null, error: new ControlError('invalid_params', 'parse error: not JSON', { rpcCode: ERROR_CODES.parse }) }
  }
  if (!isObject(value) || value.jsonrpc !== JSONRPC) {
    return { type: 'invalid', id: idOf(value), error: invalidRequest('not a JSON-RPC 2.0 message') }
  }
  const id = idOf(value)
  if (typeof value.method === 'string') {
    if (value.params !== undefined && value.params !== null && typeof value.params !== 'object') {
      return { type: 'invalid', id, error: invalidRequest('params must be an object or an array') }
    }
    const params = value.params === null ? undefined : value.params
    if (!Object.hasOwn(value, 'id')) {
      return { type: 'notification', message: { jsonrpc: JSONRPC, method: value.method, ...(params === undefined ? {} : { params }) } }
    }
    if (id === null) return { type: 'invalid', id: null, error: invalidRequest('id must be a number or a string') }
    return { type: 'request', message: { jsonrpc: JSONRPC, id, method: value.method, ...(params === undefined ? {} : { params }) } }
  }
  if (Object.hasOwn(value, 'result') || Object.hasOwn(value, 'error')) {
    if (Object.hasOwn(value, 'error')) {
      return { type: 'response', message: { jsonrpc: JSONRPC, id, error: value.error as JsonRpcErrorObject } }
    }
    return { type: 'response', message: { jsonrpc: JSONRPC, id, result: value.result } }
  }
  return { type: 'invalid', id, error: invalidRequest('neither a request nor a response') }
}

function idOf(value: unknown): JsonRpcId | null {
  if (!isObject(value)) return null
  return typeof value.id === 'number' || typeof value.id === 'string' ? value.id : null
}

function invalidRequest(message: string): ControlError {
  return new ControlError('invalid_params', `invalid request: ${message}`, { rpcCode: ERROR_CODES.invalidRequest })
}

/**
 * Splits a byte stream into lines, counting bytes. A line longer than `maxBytes` calls `onOverflow` once, and
 * the reader takes nothing more: the connection is to be closed.
 */
export class LineReader {
  private readonly maxBytes: number
  private readonly onLine: (line: string) => void
  private readonly onOverflow: (bytes: number) => void
  private parts: Buffer[] = []
  private size = 0
  private dead = false

  constructor(options: { maxBytes?: number; onLine: (line: string) => void; onOverflow: (bytes: number) => void }) {
    this.maxBytes = options.maxBytes ?? MAX_LINE_BYTES
    this.onLine = options.onLine
    this.onOverflow = options.onOverflow
  }

  push(chunk: Buffer): void {
    let rest = chunk
    while (!this.dead && rest.length > 0) {
      const newline = rest.indexOf(0x0a)
      const piece = newline < 0 ? rest : rest.subarray(0, newline)
      this.size += piece.length
      if (this.size > this.maxBytes) {
        this.dead = true
        this.parts = []
        this.onOverflow(this.size)
        return
      }
      if (newline < 0) {
        this.parts.push(Buffer.from(piece))
        return
      }
      this.parts.push(piece)
      const line = Buffer.concat(this.parts).toString('utf8')
      this.parts = []
      this.size = 0
      rest = rest.subarray(newline + 1)
      const text = line.endsWith('\r') ? line.slice(0, -1) : line
      if (text.trim() !== '') this.onLine(text)
    }
  }
}
