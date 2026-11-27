/** Dotted lowercase command names, e.g. `'agencies.ls'`. */
export const COMMAND_NAME = /^[a-z][a-z0-9_-]*(\.[a-z][a-z0-9_-]*)*$/

export interface ParamSpec {
  type: 'string' | 'number' | 'boolean' | 'json'
  description: string
  required?: boolean
  positional?: boolean
  many?: boolean
  short?: string
}

export interface Caller {
  role: string
  /** The caller in a few words, for a refusal to name (default the role). */
  label?: string
  [key: string]: unknown
}

export interface CommandCall {
  caller: Caller
  signal: AbortSignal
  notify(params: unknown): boolean
  /** Ends the caller's connection (a stream that can no longer be fed); absent where there is no connection. */
  close?(): void
}

export interface CommandSpec {
  name: string
  summary: string
  params?: Record<string, ParamSpec>
  roles?: readonly string[]
  stream?: boolean
  handler(params: Record<string, unknown>, call: CommandCall): unknown
}

/** Deep-frozen descriptor exposed to consumers — no `handler` property. */
export interface CommandDescriptor {
  readonly name: string
  readonly summary: string
  readonly params: Readonly<Record<string, ParamSpec>>
  readonly roles: readonly string[]
  readonly stream: boolean
}

export interface TableResult {
  columns: string[]
  rows: unknown[][]
}

export type CommandErrorKind = 'not_found' | 'invalid_params' | 'forbidden' | 'conflict' | 'unavailable' | 'internal' | (string & {})

export class CommandError extends Error {
  readonly kind: CommandErrorKind
  readonly hint?: string
  /** What the caller may act on beyond the message (an error code, the fields it names); sent over the wire as is. */
  readonly data?: Record<string, unknown>
  /** The outcome is unknown: the work may have been carried out, so a caller checks before it repeats it. */
  readonly uncertain: boolean

  constructor(kind: CommandErrorKind, message: string, options?: { hint?: string; data?: Record<string, unknown>; uncertain?: boolean; cause?: unknown }) {
    super(message, options?.cause === undefined ? undefined : { cause: options.cause })
    this.kind = kind
    this.hint = options?.hint
    this.data = options?.data
    this.uncertain = options?.uncertain ?? false
    this.name = 'CommandError'
  }
}
