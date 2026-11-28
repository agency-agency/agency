// Derived from deepseek-ai/deepseek-harness@4b399c3 (MIT), packages/workflow/workflow/src/index.ts
// Changed: the abstract WorkflowEngine made concrete over a pluggable WorkflowProvider (one per context); emitWorkflowEvent and the listener-error rendering kept; a caller-supplied run id, and a repeated start of an open run returns that run (WK); a run's dispose cancels it when it has not settled, as the donor's contract says (X3).
import { randomUUID } from 'node:crypto'
import { Context, Service } from '@deepseek-ai/cordis'
import type {
  WorkflowAgentEndInfo,
  WorkflowAgentInfo,
  WorkflowEmit,
  WorkflowErrorCode,
  WorkflowEventMap,
  WorkflowEventName,
  WorkflowProvider,
  WorkflowResult,
  WorkflowResultInfo,
  WorkflowRun,
  WorkflowRunInfo,
  WorkflowStartRequest,
  WorkflowStopReason,
} from './types.ts'

declare module '@deepseek-ai/cordis' {
  interface Context {
    workflowEngine: WorkflowEngine
  }

  interface Events {
    'workflow/start'(info: WorkflowRunInfo): void
    'workflow/phase'(info: WorkflowRunInfo, title: string): void
    'workflow/log'(info: WorkflowRunInfo, message: string): void
    'workflow/agent-start'(info: WorkflowRunInfo, agent: WorkflowAgentInfo): void
    'workflow/agent-end'(info: WorkflowRunInfo, agentEnd: WorkflowAgentEndInfo): void
    'workflow/end'(info: WorkflowRunInfo, resultInfo: WorkflowResultInfo): void
  }
}

type ProviderResult = {
  value: unknown
  stopReason: WorkflowStopReason
  error?: string
  errorCode?: WorkflowErrorCode
}

function renderError(error: unknown): string {
  if (error instanceof Error) return error.message
  try {
    return String(error)
  } catch {
    return '[unrenderable thrown value]'
  }
}

function toResultInfo(result: WorkflowResult): WorkflowResultInfo {
  return {
    stopReason: result.stopReason,
    ...(result.error !== undefined && { error: result.error }),
    ...(result.errorCode !== undefined && { errorCode: result.errorCode }),
    agentsStarted: result.agentsStarted,
  }
}

class WorkflowEngine extends Service {
  private provider: WorkflowProvider | undefined = undefined
  private readonly openRuns = new Map<string, WorkflowRun>()
  /** The open runs whose result has settled: a start naming one of them starts a new run under its id. */
  private readonly settledRuns = new WeakSet<WorkflowRun>()

  constructor(ctx: Context) {
    super(ctx, 'workflowEngine')
    ctx.effect(
      () => () => {
        for (const run of [...this.openRuns.values()]) {
          run.cancel('workflowEngine disposed')
        }
      },
      'workflowEngine open runs',
    )
  }

  registerProvider(provider: WorkflowProvider, ownerCtx?: Context): () => void {
    if (this.provider !== undefined) {
      throw new Error(`workflowEngine: provider "${this.provider.name}" is already registered`)
    }
    const unregister = (): void => {
      if (this.provider === provider) {
        this.provider = undefined
      }
    }
    if (ownerCtx) {
      const disposeEffect = ownerCtx.effect(() => {
        this.provider = provider
        return unregister
      }, 'workflowEngine.registerProvider')
      return () => {
        void disposeEffect()
      }
    }
    this.provider = provider
    return unregister
  }

  runs(): WorkflowRun[] {
    return [...this.openRuns.values()]
  }

  /**
   * Starts a run on the registered provider, or settles it at once with `NO_PROVIDER`. The run is named `request.id` when the
   * caller mints its ids, else a fresh UUID. A start naming a run that is still open and has not settled is already started:
   * it returns that run, and neither starts the provider again nor emits anything. One that names a settled open run starts a
   * new run under that id, which replaces the settled one in `runs()`.
   * @throws TypeError when `request.id` is the empty string.
   */
  start(request: WorkflowStartRequest): WorkflowRun {
    if (request.id === '') throw new TypeError('workflowEngine: a run id must not be empty')
    const already = request.id === undefined ? undefined : this.openRuns.get(request.id)
    if (already && !this.settledRuns.has(already)) return already
    const id = request.id ?? randomUUID()
    const info: WorkflowRunInfo = { id, meta: request.meta }
    let agentsStarted = 0
    const activeAgents = new Map<number, WorkflowAgentInfo>()
    let cancelRequested = false
    let cancelReason: string | undefined
    let settled = false
    let providerHandle: ReturnType<WorkflowProvider['start']> | undefined

    const removeAbortListener = (): void => {
      if (request.signal) {
        request.signal.removeEventListener('abort', onAbort)
      }
    }

    const cancel = (reason?: string): void => {
      if (settled || cancelRequested) return
      cancelRequested = true
      if (reason !== undefined) cancelReason = reason
      providerHandle?.cancel(reason)
    }

    const onAbort = (): void => {
      const reason = request.signal?.reason
      cancel(reason === undefined ? 'aborted' : renderError(reason))
    }

    const finalize = (raw: ProviderResult): WorkflowResult => {
      if (settled) {
        return {
          value: null,
          stopReason: cancelRequested ? 'cancelled' : raw.stopReason,
          agentsStarted,
        }
      }
      settled = true
      this.settledRuns.add(run)
      removeAbortListener()

      const finalResult: WorkflowResult = cancelRequested
        ? {
            value: null,
            stopReason: 'cancelled',
            error: raw.error ?? cancelReason ?? 'Workflow cancelled',
            errorCode: raw.errorCode ?? 'CANCELLED',
            agentsStarted,
          }
        : {
            value: raw.value,
            stopReason: raw.stopReason,
            ...(raw.error !== undefined && { error: raw.error }),
            ...(raw.errorCode !== undefined && { errorCode: raw.errorCode }),
            agentsStarted,
          }

      if (finalResult.stopReason !== 'completed') {
        for (const agent of activeAgents.values()) {
          const agentEnd: WorkflowAgentEndInfo = { ...agent, outcome: 'cancelled' }
          this.emitWorkflowEvent('workflow/agent-end', info, agentEnd)
        }
        activeAgents.clear()
      }

      this.emitWorkflowEvent('workflow/end', info, toResultInfo(finalResult))
      return finalResult
    }

    const dispose = (): void => {
      // A run detached while it still runs would be out of reach of the engine's own disposal: cancel it first.
      cancel('workflow run disposed')
      // A later run under the same id may have replaced this one; detach only this run.
      if (this.openRuns.get(id) === run) this.openRuns.delete(id)
    }

    this.emitWorkflowEvent('workflow/start', info)

    let result: Promise<WorkflowResult>
    const provider = this.provider
    if (provider === undefined) {
      result = Promise.resolve().then(() =>
        finalize({
          value: null,
          stopReason: 'error',
          error: 'No workflow provider registered',
          errorCode: 'NO_PROVIDER',
        }),
      )
    } else {
      const emit: WorkflowEmit = (name, ...args) => {
        if (settled) return
        if (name === 'workflow/start' || name === 'workflow/end') return
        if (name === 'workflow/agent-start') {
          const [, agent] = args as Parameters<WorkflowEventMap['workflow/agent-start']>
          agentsStarted++
          activeAgents.set(agent.seq, agent)
        } else if (name === 'workflow/agent-end') {
          const [, agentEnd] = args as Parameters<WorkflowEventMap['workflow/agent-end']>
          activeAgents.delete(agentEnd.seq)
        }
        this.emitWorkflowEvent(name, ...args)
      }

      if (request.signal && !request.signal.aborted) {
        request.signal.addEventListener('abort', onAbort, { once: true })
      }

      try {
        providerHandle = provider.start({ ...request, id }, emit)
        if (request.signal?.aborted) {
          onAbort()
        }
        result = providerHandle.result.then(
          (raw) => finalize(raw),
          (error: unknown) =>
            finalize({
              value: null,
              stopReason: cancelRequested ? 'cancelled' : 'error',
              error: renderError(error),
              errorCode: cancelRequested ? 'CANCELLED' : 'RUN_FAILED',
            }),
        )
      } catch (error: unknown) {
        result = Promise.resolve().then(() =>
          finalize({
            value: null,
            stopReason: cancelRequested ? 'cancelled' : 'error',
            error: renderError(error),
            errorCode: cancelRequested ? 'CANCELLED' : 'RUN_FAILED',
          }),
        )
      }
    }

    const run: WorkflowRun = {
      id,
      meta: request.meta,
      result,
      cancel,
      dispose,
    }
    this.openRuns.set(id, run)
    return run
  }

  private emitWorkflowEvent<K extends WorkflowEventName>(
    name: K,
    ...args: Parameters<WorkflowEventMap[K]>
  ): void {
    for (const callback of this.ctx.events.dispatch('emit', [name, ...args])) {
      try {
        const returned: unknown = (callback as (...payload: unknown[]) => unknown)(...args)
        void Promise.resolve(returned).catch((error: unknown) => {
          this.ctx.logger.warn(`workflow: ${name} listener rejected: ${renderError(error)}`)
        })
      } catch (error: unknown) {
        this.ctx.logger.warn(`workflow: ${name} listener threw: ${renderError(error)}`)
      }
    }
  }
}

export default WorkflowEngine
