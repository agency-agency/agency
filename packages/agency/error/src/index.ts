// Derived from deepseek-ai/deepseek-harness@4b399c3 (MIT), packages/util/error/src/index.ts
// Changed: HarnessError renamed to AgencyError and @module JSDoc updated to @agency/error.
/**
 * Agency error base with a stable machine-routable code and chained cause.
 * Package errors extend it so results and replay can retain failure class.
 * @module @agency/error
 */

/**
 * Base class for all agency errors. Carries a `code` (stable, programmatic —
 * e.g. `NO_ADAPTER`, `INVALID_ARGS`) distinct from the
 * human-readable `message`, and supports `cause` chaining via the standard
 * `ErrorOptions`. `name` defaults to the subclass constructor name.
 */
export class AgencyError extends Error {
  /** Stable machine-routable failure class (e.g. `RATE_LIMIT`); route on this, never by parsing `message`. */
  readonly code: string

  constructor(message: string, code: string, options?: ErrorOptions) {
    super(message, options)
    this.code = code
    this.name = new.target.name
  }
}
