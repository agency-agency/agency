import { randomBytes } from 'node:crypto'
import { type Context, Service } from '@deepseek-ai/cordis'
import { chainKey, extractMeta } from '@factory-floor/workflow'
import { indexJournal, readJournal, type JournalIndex, type WfcAgentOpts, type WfcInvocation } from '@factory-floor/wfc-harness'
import { activeDslStorage, createDsl } from './dsl.ts'
import type { TypedWorkflow, WfcRunOptions, WfcRunResult, WorkflowDsl } from './types.ts'

const MAX_NESTING = 1

/** A compiled script body: `(agent, parallel, pipeline, phase, log, workflow, args) => Promise<result>`. */
type AsyncScriptFn = (...builtins: unknown[]) => Promise<unknown>

const AsyncFunction = Object.getPrototypeOf(async function () {}).constructor as new (
  ...args: string[]
) => AsyncScriptFn

interface MutableInvocation {
  readonly key: string
  readonly label: string | undefined
  state: string
}

interface SharedRunState {
  lastKey: string
  prefixBroken: boolean
  readonly resumeIndex: JournalIndex | undefined
  readonly logs: string[]
  readonly invocations: MutableInvocation[]
  readonly resolveWorkflow: ((ref: string) => { readonly source: string; readonly path: string }) | undefined
  readonly newAgentId: () => string
}

function cloneJson(value: unknown): unknown {
  const serialized = JSON.stringify(value === undefined ? null : value)
  return serialized === undefined ? null : (JSON.parse(serialized) as unknown)
}

function defaultAgentId(): string {
  return `a${randomBytes(8).toString('hex')}`
}

function resolveWorkflowRef(ref: unknown): string | null {
  if (typeof ref === 'string') return ref
  if (ref && typeof ref === 'object') {
    const rec = ref as Record<string, unknown>
    if (typeof rec.scriptPath === 'string') return rec.scriptPath
    if (typeof rec.name === 'string') return rec.name
  }
  return null
}

/**
 * Cordis service providing `ctx.wfc`: executes plain-JS Claude Code Workflow
 * scripts or typed TS workflows by dispatching agent calls and lifecycle
 * notifications over typed Cordis events.
 */
export class WfcV4 extends Service {
  constructor(ctx: Context) {
    super(ctx, 'wfc')
  }

  /** Execute a plain-JS workflow script (`export const meta = {...}` + top-level await body). */
  async run(source: string, options: WfcRunOptions = {}): Promise<WfcRunResult> {
    return this.executeTop(options, (shared) =>
      this.runScript(shared, source, options.args === undefined ? undefined : cloneJson(options.args), 0),
    )
  }

  /** Execute a TypeScript workflow defined via `defineWorkflow(...)`. */
  async runTyped<TArgs = unknown, TResult = unknown>(
    wf: TypedWorkflow<TArgs, TResult>,
    options: WfcRunOptions = {},
  ): Promise<WfcRunResult> {
    return this.executeTop(options, async (shared) => {
      const clonedArgs = (options.args === undefined ? undefined : cloneJson(options.args)) as TArgs
      const dsl = this.buildDsl(shared, clonedArgs, 0)
      return activeDslStorage.run(dsl, () => wf.run(dsl))
    })
  }

  private async executeTop(
    options: WfcRunOptions,
    body: (shared: SharedRunState) => Promise<unknown>,
  ): Promise<WfcRunResult> {
    const resumeIndex =
      options.resumeFrom !== undefined ? indexJournal(readJournal(options.resumeFrom).lines) : undefined
    this.ctx.emit(options.resumeFrom === undefined ? 'wfc/launched' : 'wfc/resumed')

    const shared: SharedRunState = {
      lastKey: '',
      prefixBroken: false,
      resumeIndex,
      logs: [],
      invocations: [],
      resolveWorkflow: options.resolveWorkflow,
      newAgentId: options.newAgentId ?? defaultAgentId,
    }

    try {
      const raw = await body(shared)
      const result = cloneJson(raw === undefined ? null : raw)
      this.ctx.emit('wfc/done', { status: 'completed', result })
      return {
        status: 'completed',
        result,
        logs: [...shared.logs],
        invocations: shared.invocations.map<WfcInvocation>((i) => ({ key: i.key, label: i.label, state: i.state })),
      }
    } catch (err) {
      const error = err instanceof Error ? err.message : String(err)
      this.ctx.emit('wfc/done', { status: 'failed', result: null, error })
      return {
        status: 'failed',
        result: null,
        error,
        logs: [...shared.logs],
        invocations: shared.invocations.map<WfcInvocation>((i) => ({ key: i.key, label: i.label, state: i.state })),
      }
    }
  }

  private async runScript(shared: SharedRunState, source: string, args: unknown, depth: number): Promise<unknown> {
    const { body } = extractMeta(source)
    const fn = new AsyncFunction('agent', 'parallel', 'pipeline', 'phase', 'log', 'workflow', 'args', `"use strict";\n${body}`)
    const dsl = this.buildDsl(shared, args, depth)
    return activeDslStorage.run(dsl, () =>
      fn(dsl.agent, dsl.parallel, dsl.pipeline, dsl.phase, dsl.log, dsl.workflow, args),
    )
  }

  private buildDsl<TArgs>(shared: SharedRunState, args: TArgs, depth: number): WorkflowDsl<TArgs> {
    let currentPhase: string | undefined

    const appendLog = (message: unknown): void => {
      const text = typeof message === 'string' ? message : String(message)
      shared.logs.push(text)
      this.ctx.emit('wfc/log', { message: text, depth })
    }

    const phase = (title: unknown): void => {
      currentPhase = String(title)
      this.ctx.emit('wfc/phase', { title: currentPhase, depth })
    }

    const agent = async (prompt: unknown, rawOpts?: WfcAgentOpts): Promise<unknown> => {
      if (typeof prompt !== 'string') {
        throw new TypeError('agent(prompt, opts): prompt must be a string')
      }
      if (rawOpts !== undefined && rawOpts !== null && (typeof rawOpts !== 'object' || Array.isArray(rawOpts))) {
        throw new TypeError('agent(prompt, opts): opts must be an object')
      }
      const opts: WfcAgentOpts = rawOpts ?? {}
      const callPhase = opts.phase !== undefined ? String(opts.phase) : currentPhase
      const label = opts.label === undefined || opts.label === null ? undefined : String(opts.label)

      // Key and resume decision are computed synchronously before any await so
      // invocation order defines the hash chain regardless of completion order.
      const key = chainKey(shared.lastKey, prompt, opts)
      shared.lastKey = key

      let hit = false
      if (shared.resumeIndex !== undefined && !shared.prefixBroken) {
        if (shared.resumeIndex.results.has(key)) {
          hit = true
        } else {
          const inFlight = shared.resumeIndex.started.has(key) && !shared.resumeIndex.failed.has(key)
          if (!inFlight) shared.prefixBroken = true
        }
      }

      const invocation: MutableInvocation = { key, label, state: hit ? 'cached' : 'pending' }
      shared.invocations.push(invocation)

      if (hit) {
        return cloneJson(shared.resumeIndex!.results.get(key) ?? null)
      }

      const agentId = shared.newAgentId()
      this.ctx.emit('wfc/started', {
        key,
        agentId,
        ...(label !== undefined && { label }),
        ...(callPhase !== undefined && { phase: callPhase }),
      })

      const outcome = await this.ctx.serial('wfc/agent', {
        prompt,
        opts,
        phase: callPhase,
        key,
        attempt: 1,
      })

      if (!outcome || outcome.error !== undefined || (outcome.object === undefined && outcome.text === undefined)) {
        const error = outcome?.error ?? 'no backend handler registered for wfc/agent'
        invocation.state = 'null'
        this.ctx.emit('wfc/failed', { key, agentId, error })
        appendLog(`[${label ?? key.slice(0, 12)}] failed: ${error}`)
        return null
      }

      const value = cloneJson((outcome.object !== undefined ? outcome.object : outcome.text) ?? null)
      invocation.state = 'done'
      this.ctx.emit('wfc/result', { key, agentId, result: value })
      return value
    }

    const parallel = async (thunks: readonly (() => Promise<unknown>)[]): Promise<unknown[]> => {
      if (!Array.isArray(thunks)) {
        throw new TypeError('parallel(thunks): thunks must be an array')
      }
      return Promise.all(
        thunks.map((t) =>
          Promise.resolve()
            .then(() => (typeof t === 'function' ? t() : t))
            .catch(() => null),
        ),
      )
    }

    const pipeline = async (
      items: readonly unknown[],
      ...stages: readonly ((prev: any, item: any, index: number) => Promise<any>)[]
    ): Promise<unknown[]> => {
      if (!Array.isArray(items)) {
        throw new TypeError('pipeline(items, ...stages): items must be an array')
      }
      for (const s of stages) {
        if (typeof s !== 'function') {
          throw new TypeError('pipeline: every stage must be a function')
        }
      }
      return Promise.all(
        items.map(async (item, index) => {
          let prev = item
          for (const stage of stages) {
            try {
              prev = await stage(prev, item, index)
            } catch {
              return null
            }
          }
          return prev
        }),
      )
    }

    const workflow = async (ref: unknown, childArgs?: unknown): Promise<unknown> => {
      if (depth >= MAX_NESTING) {
        throw new Error(`workflow(): nesting is limited to ${MAX_NESTING} level`)
      }
      const refName = resolveWorkflowRef(ref)
      if (refName === null) {
        throw new TypeError('workflow(ref, args): ref must be a string or { scriptPath } / { name }')
      }
      if (!shared.resolveWorkflow) {
        throw new Error(`workflow(${refName}): no resolveWorkflow function provided`)
      }
      const child = shared.resolveWorkflow(refName)
      const clonedChildArgs = childArgs === undefined ? undefined : cloneJson(childArgs)
      const childResult = await this.runScript(shared, child.source, clonedChildArgs, depth + 1)
      return cloneJson(childResult === undefined ? null : childResult)
    }

    return createDsl(args, { agent, parallel, pipeline, phase, log: appendLog, workflow })
  }
}
