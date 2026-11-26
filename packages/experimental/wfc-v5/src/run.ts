/**
 * `ctx.wfcRun`: one workflow run as a Cordis Loader entry tree.
 *
 * Every agent() invocation is keyed at once (the v2 chain, in invocation order), decided against the resume
 * journal, and inserted as a Loader row `s<n>` named `cordis:wfc-step`. The row's fiber is the step: its apply
 * dispatches the backend, its disposal abandons the attempt. A settled step is written back into its row (a
 * `loader.update` to state done or failed, which re-applies it as an answered row) and into `workflow.yml`.
 * `reload()` diffs that file into the Loader: an edited pending row is superseded and runs again with its edited
 * config, unchanged rows keep their fibers, settled rows never run again.
 */
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { Context, Service } from '@deepseek-ai/cordis'
import Loader, { type EntryOptions } from '@deepseek-ai/cordis-plugin-loader'
import { chainKey, extractMeta } from '@factory-floor/workflow'
import type { WfcAgentOpts, WfcBackend, WfcInvocation, WfcJournalSink, WfcOutcome, WfcRunOutcome } from '@factory-floor/wfc-harness'
import { cloneJson, runScript, type ScriptHost } from './script.ts'
import * as StepPlugin from './step.ts'
import { canonical, dumpTree, loadTree, STEP_BUILTIN, STEP_ROW_NAME, type StepConfig, type StepRow, type StepState } from './tree.ts'

declare module '@deepseek-ai/cordis' {
  interface Context {
    wfcRun: WfcRun
  }
}

/** Fiber states (cordis FiberState is a const enum, absent at runtime). */
const FIBER_FAILED = 3

export interface WfcRunOptions {
  readonly backend: WfcBackend
  readonly journal: WfcJournalSink
  /** The run's directory: `workflow.yml` lives here, and it is the Loader's baseUrl. */
  readonly runDir: string
  /** The journal text of an earlier run to resume from. */
  readonly resumeFrom?: string | undefined
  readonly newAgentId: () => string
  /** Resolves a `workflow(ref)` child to its source. */
  readonly resolveWorkflow?: ((ref: string) => { readonly source: string; readonly path: string }) | undefined
}

export interface ReloadReport {
  /** Pending rows whose edited config was mounted again. */
  readonly reapplied: readonly string[]
  /** Rows whose edit was refused: settled rows, or ids this run never made. */
  readonly ignored: readonly string[]
}

interface Step {
  readonly id: string
  config: StepConfig
  /** How many times the step's fiber has been applied (mount, settle write-back, reload). */
  applies: number
  attempt: number
  agentId: string | undefined
  settled: boolean
  readonly invocation: number
  readonly resolve: (value: unknown) => void
  readonly reject: (reason: unknown) => void
}

interface ResumeIndex {
  readonly results: Map<string, unknown>
  readonly started: Set<string>
  readonly failed: Set<string>
}

/** The journal lines a resume reads: the last result per key, and which keys started or failed. */
function indexResume(text: string): ResumeIndex {
  const index: ResumeIndex = { results: new Map(), started: new Set(), failed: new Set() }
  for (const raw of text.split('\n')) {
    if (!raw.trim()) continue
    let line: { type?: unknown; key?: unknown; result?: unknown }
    try {
      line = JSON.parse(raw) as typeof line
    } catch {
      continue
    }
    if (typeof line.key !== 'string') continue
    if (line.type === 'result') index.results.set(line.key, line.result)
    else if (line.type === 'started') index.started.add(line.key)
    else if (line.type === 'failed') index.failed.add(line.key)
  }
  return index
}

const errorText = (e: unknown) => (e instanceof Error ? e.message : String(e))

export class WfcRun extends Service {
  static inject = ['loader']

  readonly file: string
  readonly logs: string[] = []
  private readonly options: WfcRunOptions
  private readonly steps = new Map<string, Step>()
  private readonly order: string[] = []
  private readonly invocations: { key: string; label: string | undefined; state: string }[] = []
  private readonly resume: ResumeIndex | undefined
  private lastKey = ''
  private broken = false
  private closed = false

  constructor(ctx: Context, options: WfcRunOptions) {
    super(ctx, 'wfcRun')
    this.options = options
    this.file = join(options.runDir, 'workflow.yml')
    this.resume = options.resumeFrom === undefined ? undefined : indexResume(options.resumeFrom)
    ctx.effect(() => () => {
      this.closed = true
    })
  }

  /** Run the script to its end and report it the way the harness reads a run. */
  async execute(source: string, args: unknown): Promise<WfcRunOutcome> {
    this.options.journal.append(this.resume === undefined ? { type: 'launched' } : { type: 'resumed' })
    this.save()
    try {
      const value = await runScript(source, extractMeta(source).meta.name, args === undefined ? undefined : cloneJson(args), this.host(), 0)
      await this.ctx.loader.await()
      return { status: 'completed', result: cloneJson(value), logs: [...this.logs], invocations: this.report() }
    } catch (e) {
      return { status: 'failed', result: null, error: errorText(e), logs: [...this.logs], invocations: this.report() }
    }
  }

  /** The rows of the tree, in invocation order, as `workflow.yml` holds them. */
  rows(): StepRow[] {
    return this.order.map((id) => ({ id, name: STEP_ROW_NAME, config: this.steps.get(id)!.config }))
  }

  /** How many times each row's fiber has been applied. */
  applies(): Record<string, number> {
    return Object.fromEntries(this.order.map((id) => [id, this.steps.get(id)!.applies]))
  }

  /** Re-read `workflow.yml` and mount every edited pending row again; see the module comment. */
  async reload(): Promise<ReloadReport> {
    const reapplied: string[] = []
    const ignored: string[] = []
    for (const row of loadTree(readFileSync(this.file, 'utf8'))) {
      const step = this.steps.get(row.id)
      if (step === undefined) {
        ignored.push(row.id)
        continue
      }
      if (canonical(row.config) === canonical(step.config)) continue
      if (step.settled || step.config.state !== 'pending') {
        ignored.push(row.id)
        continue
      }
      // The in-flight attempt is superseded: close its started line, then mount the edited row (same key and slot).
      if (step.agentId !== undefined) {
        this.line({ type: 'failed', key: step.config.key, agentId: step.agentId, error: 'superseded by a reload of workflow.yml' })
      }
      step.agentId = undefined
      step.config = { ...row.config, step: step.id, key: step.config.key, state: 'pending' }
      reapplied.push(row.id)
      await this.ctx.loader.update(step.id, { config: step.config })
    }
    this.save()
    return { reapplied, ignored }
  }

  /** The step plugin's apply (src/step.ts): a settled row answers at once, a pending row dispatches. */
  applyStep(ctx: Context, config: StepConfig): void {
    const step = this.steps.get(config.step)
    if (step === undefined) throw new Error(`wfc-step ${config.step}: not a step of this run`)
    step.applies++
    if (config.state !== 'pending') {
      this.settle(step, config.result ?? null)
      return
    }
    const attempt = ++step.attempt
    const agentId = this.options.newAgentId()
    step.agentId = agentId
    this.line({
      type: 'started',
      key: config.key,
      agentId,
      ...(config.label !== undefined && { label: config.label }),
      ...(config.phase !== undefined && { phase: config.phase }),
    })
    let live = true
    ctx.effect(() => () => {
      live = false
    })
    const current = () => live && !this.closed && step.attempt === attempt
    this.options.backend
      .run({ prompt: config.prompt, opts: config.opts, phase: config.phase, key: config.key, attempt })
      .then(
        (outcome) => current() && this.finish(step, agentId, outcome),
        (e: unknown) => current() && this.finish(step, agentId, { error: errorText(e) }),
      )
  }

  private host(): ScriptHost {
    return {
      agent: (prompt, opts, phase, script) => this.invoke(prompt, opts, phase, script),
      workflow: async (ref, args, depth) => {
        if (this.options.resolveWorkflow === undefined) throw new Error(`workflow(${ref}): this run resolves no child workflows`)
        return runScript(this.options.resolveWorkflow(ref).source, ref, args, this.host(), depth)
      },
      log: (message) => void this.logs.push(message),
    }
  }

  /** agent(): key now, decide hit or run now, then mount the row. */
  private invoke(prompt: string, opts: WfcAgentOpts, phase: string | undefined, script: string): Promise<unknown> {
    const key = chainKey(this.lastKey, prompt, opts)
    this.lastKey = key
    const hit = this.decide(key)
    const id = `s${this.order.length + 1}`
    const label = typeof opts.label === 'string' ? opts.label : undefined
    const config: StepConfig = {
      step: id,
      key,
      script,
      ...(label !== undefined && { label }),
      ...(phase !== undefined && { phase }),
      prompt,
      opts: cloneJson(opts) as WfcAgentOpts,
      state: hit ? 'done' : 'pending',
      ...(hit && { result: cloneJson(this.resume!.results.get(key)), cached: true as const }),
    }
    this.invocations.push({ key, label, state: hit ? 'cached' : 'pending' })
    return new Promise((resolve, reject) => {
      const step: Step = { id, config, applies: 0, attempt: 0, agentId: undefined, settled: false, invocation: this.invocations.length - 1, resolve, reject }
      this.steps.set(id, step)
      this.order.push(id)
      this.save()
      void this.mount(step)
    })
  }

  /** The resume rule: a hit along the longest unchanged prefix; a call that was in flight does not end it. */
  private decide(key: string): boolean {
    if (this.resume === undefined) return false
    if (!this.broken && this.resume.results.has(key)) return true
    if (!(this.resume.started.has(key) && !this.resume.failed.has(key))) this.broken = true
    return false
  }

  private async mount(step: Step): Promise<void> {
    try {
      await this.ctx.loader.create({ id: step.id, name: STEP_ROW_NAME, config: step.config } as EntryOptions)
      const fiber = this.ctx.loader.resolve(step.id).fiber
      if (fiber === undefined || fiber.state === FIBER_FAILED) {
        throw new Error(`row ${step.id} did not mount: ${fiber === undefined ? 'no fiber' : errorText(await fiber.await().then(() => 'failed', (e: unknown) => e))}`)
      }
    } catch (e) {
      step.reject(e)
    }
  }

  private finish(step: Step, agentId: string, outcome: WfcOutcome): void {
    const { key } = step.config
    let state: StepState
    let value: unknown
    if (outcome.error !== undefined || (outcome.text === undefined && outcome.object === undefined)) {
      state = 'failed'
      value = null
      this.line({ type: 'failed', key, agentId, error: outcome.error ?? 'the backend gave no answer' })
    } else {
      state = 'done'
      value = cloneJson(outcome.object !== undefined ? outcome.object : outcome.text)
      this.line({ type: 'result', key, agentId, result: value })
    }
    step.config = { ...step.config, state, result: value, agentId }
    this.invocations[step.invocation]!.state = state === 'done' ? 'done' : 'null'
    this.save()
    this.settle(step, value)
    // The row now carries its answer: re-apply it as a settled row, so the Loader's tree is the run.
    this.ctx.loader.update(step.id, { config: step.config }).catch((e: unknown) => {
      if (!this.closed) this.logs.push(`row ${step.id}: write-back failed: ${errorText(e)}`)
    })
  }

  private settle(step: Step, value: unknown): void {
    if (step.settled) return
    step.settled = true
    step.resolve(cloneJson(value))
  }

  private line(line: object): void {
    if (!this.closed) this.options.journal.append(line)
  }

  private save(): void {
    if (!this.closed) writeFileSync(this.file, dumpTree(this.rows()))
  }

  private report(): WfcInvocation[] {
    return this.invocations.map((i) => ({ key: i.key, label: i.label, state: i.state }))
  }
}

export interface OpenRun {
  readonly ctx: Context
  readonly run: WfcRun
  /** Dispose the run's whole Cordis tree: every step fiber, the Loader, the run service. */
  close(): Promise<void>
}

/** Boot a root Context with the Loader, the step builtin and the run service for one run. */
export async function openRun(options: WfcRunOptions): Promise<OpenRun> {
  const ctx = new Context()
  ctx.baseUrl = `${pathToFileURL(options.runDir).href}/`
  writeFileSync(join(options.runDir, 'package.json'), '{"private":true,"type":"module"}\n')
  await ctx.plugin(Loader)
  ctx.loader.builtins[STEP_BUILTIN] = StepPlugin
  await ctx.plugin(WfcRun, options)
  const run = ctx.get('wfcRun')
  if (run === undefined) throw new Error('wfc-v5: the run service did not start')
  return { ctx, run, close: () => ctx.fiber.dispose().then(() => undefined) }
}
