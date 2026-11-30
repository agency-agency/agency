// Donor: agency-agency/agency@0c1631b (nov-spike) packages/agency/commands/src/types.ts, itself a concept taken from deepseek-ai/deepseek-harness@841f76d3 packages/interaction/commands (no code).
// Changed: Caller and every role removed (a caller on the 0600 socket is its owner); CommandCall keeps `signal` and `notify`; `close`, `stream`, `hint`, `uncertain`, `rpcCode`, `data` and the `kind` field dropped (the wire carries only a message); CommandError extends DSH's HarnessError from @agency-agency/error, whose `code` is the kind; `notify` takes an object, as the transport's `notify` does.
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

export type CommandErrorKind = 'not_found' | 'invalid_params' | 'forbidden' | 'conflict' | 'unavailable' | 'internal' | (string & {})

/** A refusal the command table or a handler makes, with a stable kind as its `code`: route on it, never on the message. */
export class CommandError extends HarnessError {
  constructor(kind: CommandErrorKind, message: string, options?: ErrorOptions) {
    super(message, kind, options)
  }
}
