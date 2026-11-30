// Donor: agency-agency/agency@0c1631b (nov-spike) packages/agency/commands/src/types.ts, itself a concept taken from deepseek-ai/deepseek-harness@841f76d3 packages/interaction/commands (no code).
// Changed: Caller and every role removed (a caller on the 0600 socket is its owner); CommandCall keeps `signal` and `notify`; `close`, `stream`, `hint`, `uncertain`, `rpcCode` and `data` dropped (the wire carries only a message); CommandError extends DSH's HarnessError from @agency-agency/error and its `code` is the kind.
import { HarnessError } from '@agency-agency/error'

/** Dotted lowercase command names, e.g. `'tree'` or `'commands.ls'`. */
export const COMMAND_NAME = /^[a-z][a-z0-9_-]*(\.[a-z][a-z0-9_-]*)*$/

export interface ParamSpec {
  type: 'string' | 'number' | 'boolean' | 'json'
  description: string
  required?: boolean
  positional?: boolean
  many?: boolean
  /** A client may send `null` for "none"; the handler reads it as absent. */
  nullable?: boolean
  short?: string
}

export interface CommandCall {
  /** Aborted when the connection that made the call ends: a handler that waits stops on it. */
  signal: AbortSignal
  /** Send a notification with `params` to the caller while the call is pending. False once the caller is gone. */
  notify(params: object): boolean
}

export interface CommandSpec {
  name: string
  summary: string
  params?: Record<string, ParamSpec>
  handler(params: Record<string, unknown>, call: CommandCall): unknown
}

/** Deep-frozen descriptor exposed to consumers — no `handler` property. */
export interface CommandDescriptor {
  readonly name: string
  readonly summary: string
  readonly params: Readonly<Record<string, ParamSpec>>
}

export interface TableResult {
  columns: string[]
  rows: unknown[][]
}

export type CommandErrorCode = 'not_found' | 'invalid_params' | 'conflict' | (string & {})

/** A refusal the command table or a handler makes. Route on `code`, never on the message. */
export class CommandError extends HarnessError {
  constructor(code: CommandErrorCode, message: string, options?: ErrorOptions) {
    super(message, code, options)
  }
}
