import { AsyncLocalStorage } from 'node:async_hooks'
import type { WorkflowMeta } from '@factory-floor/workflow'
import type { WfcAgentOpts } from '@factory-floor/wfc-harness'
import type {
  StepArgs,
  StepResult,
  TypedWorkflow,
  WfcStepOpts,
  WfcSteps,
  WorkflowDsl,
} from './types.ts'

export const activeDslStorage = new AsyncLocalStorage<WorkflowDsl<any>>()

/**
 * Invoke a catalogued workflow step whose label, schema, and return type are
 * resolved via declaration merging on `WfcSteps`.
 */
export function step<L extends keyof WfcSteps>(label: L, prompt: string, ...opts: StepArgs<L>): Promise<StepResult<L> | null> {
  const dsl = activeDslStorage.getStore()
  if (!dsl) {
    return Promise.reject(new Error('step() must be called inside an active WfcV4 workflow run'))
  }
  return dsl.step(label, prompt, ...opts)
}

/** Create a typed helper bound to an underlying untyped `agent` function. */
export function createDsl<TArgs>(
  args: TArgs,
  runtime: {
    agent: (prompt: unknown, opts?: WfcAgentOpts) => Promise<unknown>
    parallel: (thunks: readonly (() => Promise<unknown>)[]) => Promise<unknown[]>
    pipeline: (items: readonly unknown[], ...stages: readonly ((prev: any, item: any, index: number) => Promise<any>)[]) => Promise<unknown[]>
    phase: (title: unknown) => void
    log: (message: unknown) => void
    workflow: (ref: unknown, childArgs?: unknown) => Promise<unknown>
  },
): WorkflowDsl<TArgs> {
  return {
    args,
    step<L extends keyof WfcSteps>(label: L, prompt: string, ...opts: StepArgs<L>): Promise<StepResult<L> | null> {
      const given = opts[0] as WfcStepOpts | undefined
      return runtime.agent(prompt, { ...given, label: String(label) }) as Promise<StepResult<L> | null>
    },
    agent: runtime.agent,
    parallel: runtime.parallel as WorkflowDsl<TArgs>['parallel'],
    pipeline: runtime.pipeline as WorkflowDsl<TArgs>['pipeline'],
    phase: runtime.phase,
    log: runtime.log,
    workflow: runtime.workflow,
  }
}

/** Define a TypeScript-authored workflow backed by the Cordis `WfcV4` runtime. */
export function defineWorkflow<TArgs = unknown, TResult = unknown>(
  meta: WorkflowMeta,
  run: (dsl: WorkflowDsl<TArgs>) => Promise<TResult>,
): TypedWorkflow<TArgs, TResult> {
  return { meta, run }
}
