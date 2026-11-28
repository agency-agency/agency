// Errors a ChatApi may throw, and how the HTTP surface maps them to a status (moved from chat-web in T7b). ChatService (C7) can throw these classes
// or any Error that carries the same `code` (or an hc error's `kind`): the mapping reads the code, not the class.

/** The paging cursor names a history the transcript no longer has (a rewrite, a clear, a rotation): 409. */
export class HistoryChangedError extends Error {
  readonly code = 'history_changed'
  override readonly name = 'HistoryChangedError'
  constructor(message = 'the conversation history changed') {
    super(message)
  }
}

/** No worker by that name or address: 404. */
export class UnknownWorkerError extends Error {
  readonly code = 'unknown_worker'
  override readonly name = 'UnknownWorkerError'
  constructor(worker: string) {
    super(`no worker named ${JSON.stringify(worker)}`)
  }
}

/** An error with an HTTP-facing code the handler maps (`unknown_approval`, `unavailable`, `bad_request`, ...). */
export class ChatError extends Error {
  readonly code: string
  constructor(code: string, message?: string) {
    super(message ?? code)
    this.code = code
  }
}

const STATUS: Record<string, number> = {
  history_changed: 409,
  conflict: 409,
  unknown_worker: 404,
  unknown_approval: 404,
  not_found: 404,
  bad_request: 400,
  unavailable: 503,
}

/**
 * The status and the public error word for anything a ChatApi threw. Anything unknown is a 500 'internal'.
 * An error marked `uncertain: true` (hc may have typed the text before it failed) is a 500 whatever its code or kind:
 * the page shows a 4xx send answer as refused, with the text still in the box to send again, and that would be a
 * second send of text that may already be in the terminal (YT contract gap 1, fixed in C14).
 */
export function errorStatus(err: unknown): { status: number; error: string } {
  const e = (typeof err === 'object' && err !== null ? err : {}) as { code?: unknown; kind?: unknown; name?: unknown; uncertain?: unknown }
  if (e.uncertain === true) return { status: 500, error: 'internal' }
  const named = e.name === 'HistoryChangedError' ? 'history_changed' : e.name === 'UnknownWorkerError' ? 'unknown_worker' : undefined
  for (const word of [e.code, e.kind, named]) {
    if (typeof word === 'string' && word in STATUS) return { status: STATUS[word]!, error: word }
  }
  return { status: 500, error: 'internal' }
}
