// Derived from devswha/ovis@741a7f1d (MIT), server/herdr-core/connection.ts
// Changed: HcError moved to its own file and given `uncertain`, `hint` and `code`, so a caller tells a refusal from an unknown outcome.

/**
 * Kinds this side gives an HcError itself (hc's own kinds come from the reply's `data.kind`):
 * - `closed`: the line ended (the core went, or `close()` was called);
 * - `timeout`: no answer in time (a call), or hello not answered (the line);
 * - `bad_frame`, `bad_hello`: the core spoke something this client cannot read;
 * - `no_core`: nothing listens at the socket (ENOENT, ECONNREFUSED); nothing was started;
 * - `live_core_refused`: a test process would have reached the user's own core;
 * - `aborted`: the caller's AbortSignal fired;
 * - `incompatible`: the core's hello fails the floor's compatibility gate (compat.ts).
 */
export type LocalHcErrorKind = 'closed' | 'timeout' | 'bad_frame' | 'bad_hello' | 'no_core' | 'live_core_refused' | 'aborted' | 'incompatible'

export interface HcErrorOptions {
  /** the call was written and no answer came: it may have taken effect, so read before any retry */
  uncertain?: boolean
  hint?: string
  /** the JSON-RPC error code of a reply */
  code?: number
}

export class HcError extends Error {
  /** hc's stable `data.kind` (`not_found`, `blocked`, `unavailable`, …), or this side's own (LocalHcErrorKind) */
  readonly kind: string
  /**
   * True when the request had been written and its answer never came (a timeout, the line ending, an
   * abort): hc may have done it. False for a reply (hc said no) and for a call that was never sent.
   * Never blind-retry an uncertain `terminal.send` or `terminal.run`: read first.
   */
  readonly uncertain: boolean
  readonly hint: string | undefined
  readonly code: number | undefined

  constructor(kind: string, message: string, options: HcErrorOptions = {}) {
    super(message)
    this.name = 'HcError'
    this.kind = kind
    this.uncertain = options.uncertain ?? false
    this.hint = options.hint
    this.code = options.code
  }
}

/** An error answer from the core, rather than a local failure to receive the answer. Never uncertain. */
export class HcReplyError extends HcError {
  constructor(kind: string, message: string, options: Omit<HcErrorOptions, 'uncertain'> = {}) {
    super(kind, message, { ...options, uncertain: false })
    this.name = 'HcReplyError'
  }
}

export const isHcError = (error: unknown): error is HcError => error instanceof HcError
