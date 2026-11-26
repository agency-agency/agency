/**
 * The plain-JS side of a run: compile a Claude Code Workflow script (meta cut out by `extractMeta`) into an async
 * function and hand it the dialect's builtins. `parallel` and `pipeline` are plain combinators here; every
 * `agent()` call goes to the host synchronously, so the host can key it in invocation order.
 */
import { extractMeta } from '@factory-floor/workflow'
import type { WfcAgentOpts } from '@factory-floor/wfc-harness'

/** What a script's builtins need from the run. */
export interface ScriptHost {
  /** Called synchronously at invocation; `phase` is opts.phase, else the calling script's last phase(). */
  agent(prompt: string, opts: WfcAgentOpts, phase: string | undefined, script: string): Promise<unknown>
  /** A nested `workflow(ref, args)`: runs the child on the same run (same key chain, journal and tree). */
  workflow(ref: string, args: unknown, depth: number): Promise<unknown>
  log(message: string): void
}

type Thunk = () => unknown
type Stage = (prev: unknown, item: unknown, index: number) => unknown
type ScriptFn = (...builtins: unknown[]) => Promise<unknown>

const AsyncFunction = Object.getPrototypeOf(async function () {}).constructor as new (...params: string[]) => ScriptFn

/** JSON in, JSON out: what crosses between the script and the run (undefined becomes null). */
export function cloneJson(value: unknown): unknown {
  const text = JSON.stringify(value === undefined ? null : value)
  return text === undefined ? null : (JSON.parse(text) as unknown)
}

export async function parallel(thunks: unknown): Promise<unknown[]> {
  if (!Array.isArray(thunks)) throw new TypeError('parallel(thunks): thunks must be an array')
  return Promise.all(
    thunks.map((t: unknown) =>
      Promise.resolve()
        .then(() => (typeof t === 'function' ? (t as Thunk)() : t))
        .catch(() => null),
    ),
  )
}

export async function pipeline(items: unknown, ...stages: unknown[]): Promise<unknown[]> {
  if (!Array.isArray(items)) throw new TypeError('pipeline(items, ...stages): items must be an array')
  for (const s of stages) if (typeof s !== 'function') throw new TypeError('pipeline: every stage must be a function')
  return Promise.all(
    items.map(async (item: unknown, index: number) => {
      let prev = item
      for (const stage of stages as Stage[]) {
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

/** Run one script (the top level at depth 0, a `workflow()` child at depth 1) and resolve to its return value. */
export async function runScript(source: string, script: string, args: unknown, host: ScriptHost, depth: number): Promise<unknown> {
  const { body } = extractMeta(source)
  let current: string | undefined
  const agent = (prompt: unknown, opts?: unknown): Promise<unknown> => {
    try {
      if (typeof prompt !== 'string') throw new TypeError('agent(prompt, opts): prompt must be a string')
      if (opts !== undefined && opts !== null && (typeof opts !== 'object' || Array.isArray(opts))) {
        throw new TypeError('agent(prompt, opts): opts must be an object')
      }
      const o = (opts ?? {}) as WfcAgentOpts
      return host.agent(prompt, o, typeof o.phase === 'string' ? o.phase : current, script)
    } catch (e) {
      return Promise.reject(e)
    }
  }
  const phase = (title: unknown): void => {
    current = String(title)
  }
  const log = (message: unknown): void => host.log(typeof message === 'string' ? message : String(message))
  const workflow = async (ref: unknown, childArgs?: unknown): Promise<unknown> => {
    if (typeof ref !== 'string') throw new TypeError('workflow(ref, args): ref must be a string')
    if (depth >= 1) throw new Error('workflow(): nesting is limited to one level')
    return cloneJson(await host.workflow(ref, childArgs === undefined ? undefined : cloneJson(childArgs), depth + 1))
  }
  const fn = new AsyncFunction('agent', 'parallel', 'pipeline', 'phase', 'log', 'workflow', 'args', `"use strict";\n${body}`)
  return fn(agent, parallel, pipeline, phase, log, workflow, args)
}
