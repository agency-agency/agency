// Derived from deepseek-ai/deepseek-harness@4b399c3 (MIT), packages/workflow/workflow/src/index.ts
// Changed: the donor's `HarnessError` base is plain `Error` here (the floor has no such taxonomy); its `fatal` flag and `isFatalWorkflowError` dropped, as the combinators that read them are the vendored interpreter's, which cannot see this class.
import type { WorkflowErrorCode } from './types.ts'

/**
 * Typed error for workflow failures, machine-routable by `code`. The engine throws one for a request it cannot start, and a
 * provider that throws one from `start` settles its run with that `code`, in place of `RUN_FAILED`.
 */
export class WorkflowError extends Error {
  readonly code: WorkflowErrorCode

  constructor(message: string, code: WorkflowErrorCode, options?: ErrorOptions) {
    super(message, options)
    this.name = 'WorkflowError'
    this.code = code
  }
}
