// Derived from deepseek-ai/deepseek-harness@4b399c3 (MIT), packages/workflow/workflow/src/types.ts
// Changed: merged runtime-types.ts, replaced DSH branded ids/SessionId/Agent with plain floor strings/terminal/assignment/parent, and added NO_PROVIDER, WorkflowEventMap, WorkflowEmit, and WorkflowProvider; a caller-supplied run id (WK); an optional token budget, `budgetTotal` (L2); `dispose` settles once the run has (S1).

export interface WorkflowPhase {
  title: string
  detail?: string
}

export interface WorkflowMeta {
  name: string
  description: string
  whenToUse?: string
  phases?: WorkflowPhase[]
}

export interface WorkflowStartRequest {
  /**
   * The run's id, when the caller mints its own (the floor's Workflow Source names its runs `wf-…`); the engine mints a UUID
   * otherwise. A start that names a run still open and unsettled is already started: the engine returns that run.
   */
  id?: string
  script: string
  meta: WorkflowMeta
  args?: unknown
  recipe?: string
  maxTotalAgents?: number
  /**
   * The run's token ceiling, as the vendored interpreter's `RunOptions.budgetTotal` reads it: output tokens over the whole run,
   * nested workflows included; a call admitted once it is spent is refused, and the script reads it as `budget`. Absent means
   * no ceiling. The engine hands it to the provider unchanged.
   */
  budgetTotal?: number
  parent: {
    ticket?: string
    assignment?: string
  }
  signal?: AbortSignal
}

export type WorkflowStopReason = 'completed' | 'cancelled' | 'error'

export type WorkflowErrorCode =
  | 'SCRIPT_PARSE'
  | 'META_INVALID'
  | 'INVALID_ARGUMENT'
  | 'UNSUPPORTED_OPTION'
  | 'UNSUPPORTED_SCHEMA'
  | 'AGENT_CAP'
  | 'ITEM_CAP'
  | 'AGENT_START'
  | 'AGENT_RESULT'
  | 'RESULT_UNSERIALIZABLE'
  | 'CANCELLED'
  | 'RUN_FAILED'
  | 'NO_PROVIDER'

export interface WorkflowResult {
  value: unknown
  stopReason: WorkflowStopReason
  error?: string
  errorCode?: WorkflowErrorCode
  agentsStarted: number
}

export interface WorkflowRunInfo {
  id: string
  meta: WorkflowMeta
}

export interface WorkflowAgentInfo {
  seq: number
  label: string
  phase?: string
  terminal: string
  assignment: string
}

export type WorkflowAgentOutcome = 'ok' | 'failed' | 'cancelled'

export type WorkflowAgentEndInfo = WorkflowAgentInfo & {
  outcome: WorkflowAgentOutcome
}

export type WorkflowResultInfo = Omit<WorkflowResult, 'value'>

export interface WorkflowRun {
  readonly id: string
  readonly meta: WorkflowMeta
  /** Settles once, with the run's outcome; it never rejects. */
  readonly result: Promise<WorkflowResult>
  /** Asks the provider to stop the run; the result then settles `cancelled`. A settled run ignores it. */
  cancel(reason?: string): void
  /**
   * Lets the engine forget the run, cancelling it first when it has not settled, and settles once the run has (as the donor's
   * `dispose` waits for cleanup). The holder calls it on every path; calling it again is the same wait.
   */
  dispose(): Promise<void>
}

export interface WorkflowEventMap {
  'workflow/start'(info: WorkflowRunInfo): void
  'workflow/phase'(info: WorkflowRunInfo, title: string): void
  'workflow/log'(info: WorkflowRunInfo, message: string): void
  'workflow/agent-start'(info: WorkflowRunInfo, agent: WorkflowAgentInfo): void
  'workflow/agent-end'(info: WorkflowRunInfo, agentEnd: WorkflowAgentEndInfo): void
  'workflow/end'(info: WorkflowRunInfo, resultInfo: WorkflowResultInfo): void
}

export type WorkflowEventName = keyof WorkflowEventMap

export type WorkflowEmit = <K extends keyof WorkflowEventMap>(
  name: K,
  ...args: Parameters<WorkflowEventMap[K]>
) => void

export interface WorkflowProvider {
  readonly name: string
  start(
    request: WorkflowStartRequest & { id: string },
    emit: WorkflowEmit,
  ): {
    result: Promise<{
      value: unknown
      stopReason: WorkflowStopReason
      error?: string
      errorCode?: WorkflowErrorCode
    }>
    cancel(reason?: string): void
  }
}
