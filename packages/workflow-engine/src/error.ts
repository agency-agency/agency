// Derived from deepseek-ai/deepseek-harness@4b399c3 (MIT), packages/workflow/workflow/src/index.ts
// Changed: the donor's `HarnessError` base is plain `Error` here (the floor has no such taxonomy); `isFatalWorkflowError` kept.
import type { WorkflowErrorCode } from './types.ts'

/**
 * Typed error for workflow failures, machine-routable by `code`. `fatal` says whether a combinator must propagate it instead of
 * mapping its item to `null`; every code is fatal unless the thrower says otherwise. A provider that throws one from `start`
 * settles its run with that `code`, in place of `RUN_FAILED`.
 */
export class WorkflowError extends Error {
  readonly code: WorkflowErrorCode
  readonly fatal: boolean

  constructor(message: string, code: WorkflowErrorCode, options?: ErrorOptions & { fatal?: boolean }) {
    super(message, options)
    this.name = 'WorkflowError'
    this.code = code
    this.fatal = options?.fatal ?? true
  }
}

/** Whether `error` is a `WorkflowError` whose `fatal` flag is set. */
export function isFatalWorkflowError(error: unknown): boolean {
  return error instanceof WorkflowError && error.fatal
}
