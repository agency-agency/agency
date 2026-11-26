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
  [key: string]: unknown
}

export interface CommandCall {
  caller: Caller
  signal: AbortSignal
  notify(params: unknown): boolean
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

  constructor(kind: CommandErrorKind, message: string, options?: { hint?: string; cause?: unknown }) {
    super(message, options)
    this.kind = kind
    this.hint = options?.hint
    this.name = 'CommandError'
  }
}
