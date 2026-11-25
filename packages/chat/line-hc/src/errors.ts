// The error every LineHc call rejects with: chat-model's HcCallError shape as a class.
import type { HcCallError } from '@factory-floor/chat-model/hc-port'

export interface LineHcErrorInit {
  /** hc's stable `data.kind`, or LineHc's own: no_core, refused, timeout, closed, bad_reply, too_long, io */
  kind?: string
  hint?: string
  /** the JSON-RPC error code, when hc answered with an error */
  code?: number
  /** true when the outcome is unknown: the request was written and no answer came */
  uncertain: boolean
}

export class LineHcError extends Error implements HcCallError {
  kind?: string
  hint?: string
  code?: number
  uncertain: boolean

  constructor(message: string, init: LineHcErrorInit) {
    super(message)
    this.name = 'HcCallError'
    if (init.kind !== undefined) this.kind = init.kind
    if (init.hint !== undefined) this.hint = init.hint
    if (init.code !== undefined) this.code = init.code
    this.uncertain = init.uncertain
  }
}

/** An hc JSON-RPC error object as the error it is: never uncertain, because hc answered. */
export function replyError(method: string, error: unknown): LineHcError {
  const e = typeof error === 'object' && error !== null ? (error as Record<string, unknown>) : {}
  const data = typeof e['data'] === 'object' && e['data'] !== null ? (e['data'] as Record<string, unknown>) : {}
  const kind = typeof data['kind'] === 'string' ? data['kind'] : undefined
  const message = typeof e['message'] === 'string' ? e['message'] : 'hc error'
  return new LineHcError(`${method}: ${kind ?? e['code'] ?? 'error'}: ${message}`, {
    ...(kind !== undefined ? { kind } : {}),
    ...(typeof data['hint'] === 'string' ? { hint: data['hint'] } : {}),
    ...(typeof e['code'] === 'number' ? { code: e['code'] } : {}),
    uncertain: false,
  })
}
