// What a floor handler is called with, and the mapping of the floor's errors to the control protocol's kinds. The table
// (`ctx.commands`) holds each handler's row and gates its role; `commands.ts` makes the rows.
import { z } from 'zod'
import { UserError, type UserErrorCode } from '@factory-floor/core'
import { ClosureError } from '@factory-floor/floor/closure'
import { isHcError } from '@factory-floor/hc'
import type { CallerIdentity } from '@factory-floor/floor/runtime-types'
import { ControlError, ERROR_KINDS, type ErrorKind } from '@agency/rpc'
import type { ParamSpec } from '@agency/commands'
import type { ControlConnection } from '@agency/rpc'
import type { ControlRole, HelloResult } from '../protocol.ts'

/** A connection's caller: who `hello` resolved it to, and what `hello` answered. */
export interface ControlCaller { identity: CallerIdentity; hello: HelloResult }

/** What a handler is told about the call it answers. */
export interface HandlerCall {
  method: string
  identity: CallerIdentity
  hello: HelloResult
  /** Aborted when the connection ends: a stream handler stops on it. */
  signal: AbortSignal
  connection: HandlerConnection
}

/** The caller's connection, as a stream handler uses it. */
export interface HandlerConnection {
  /** One notification named `method`; false when the connection is gone. */
  notify(method: string, params: unknown): boolean
  /** Ends the connection. */
  close(): void
}
/** Answers one call; throws a `ControlError`, or a floor error the router maps to a kind. */
export type ControlHandler = (params: unknown, call: HandlerCall) => unknown

export interface RegisterOptions {
  /** Who may call it. */
  roles: readonly ControlRole[]
  /** What discovery says of it; default the method table's summary. */
  summary?: string
  /** What discovery says it takes; default the table of `commands.ts`, else nothing. */
  params?: Record<string, ParamSpec>
}

/** `UserError` codes that say the request itself is wrong, not the state it met. */
const INVALID: ReadonlySet<UserErrorCode> = new Set<UserErrorCode>(['questionWithResult', 'askerWithoutQuestion', 'notAsker', 'notAnswerable',
  'notReached', 'notQuestion', 'notAttention', 'workflowCwd', 'workflowScript', 'workflowMeta', 'unknownBlock', 'unknownPromptPart', 'promptTooLong',
  'promptPlaceholders', 'promptPartEmpty', 'notAdmissible', 'notExplicit'])
/** `UserError` codes that say a part of the floor is not running. */
const UNAVAILABLE: ReadonlySet<UserErrorCode> = new Set<UserErrorCode>(['sourceNotRunning', 'sourceNotInstalled', 'modelUnavailable'])
/** hc kinds as control kinds; any other hc kind is `internal`. */
const HC_KINDS: Record<string, ErrorKind> = {
  blocked: 'blocked', status_mismatch: 'conflict', finished: 'conflict', live: 'conflict', name_taken: 'conflict', not_found: 'not_found',
  no_core: 'unavailable', unavailable: 'unavailable', uncertain: 'unavailable', cancelled: 'unavailable', invalid_params: 'invalid_params',
}

const isKind = (value: unknown): value is ErrorKind => typeof value === 'string' && (ERROR_KINDS as readonly string[]).includes(value)

/** The control error for anything a handler threw; an error with no known shape comes back unchanged (the server makes it `internal`). */
export function controlErrorOf(error: unknown): unknown {
  if (error instanceof ControlError) return error
  if (error instanceof UserError) {
    const kind: ErrorKind = error.missing ? 'not_found' : INVALID.has(error.code) ? 'invalid_params' : UNAVAILABLE.has(error.code) ? 'unavailable' : 'conflict'
    return new ControlError(kind, error.message, { data: { code: error.code, ...Object.keys(error.values).length ? { values: error.values } : {} } })
  }
  if (error instanceof z.ZodError) return new ControlError('invalid_params', z.prettifyError(error))
  if (error instanceof ClosureError) return new ControlError('invalid_params', error.message, { data: { code: error.code } })
  if (isHcError(error)) {
    const kind = HC_KINDS[error.kind] ?? 'internal'
    return new ControlError(kind, `hc: ${error.message}`, { data: { hc: error.kind }, uncertain: error.uncertain,
      ...error.hint !== undefined ? { hint: error.hint } : {} })
  }
  // A floor part's own refusal with a control kind (the assessor's AssessmentRefused), with its data and hint when it has them
  // (`recipe.reload`'s RecipeReloadRefused).
  const own = error instanceof Error ? error as Error & { kind?: unknown; data?: unknown; hint?: unknown } : undefined
  if (own && isKind(own.kind)) {
    const data = own.data !== null && typeof own.data === 'object' && !Array.isArray(own.data) ? own.data as Record<string, unknown> : undefined
    return new ControlError(own.kind, own.message, { ...data ? { data } : {}, ...typeof own.hint === 'string' ? { hint: own.hint } : {} })
  }
  return error
}

/** Parses `params` with `schema`; no params is `{}`. */
export function parse<S extends z.ZodType>(schema: S, params: unknown): z.infer<S> {
  return schema.parse(params ?? {})
}

/** A caller in a few words. */
export function describe(identity: CallerIdentity): string {
  switch (identity.role) {
    case 'person': return 'the person'
    case 'brain': return `the brain (${identity.worker})`
    case 'worker': return `worker ${identity.worker} of ticket ${identity.ticket}`
  }
}
