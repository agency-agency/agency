import type { WorkflowMeta } from '@factory-floor/workflow'
import type { WfcAgentOpts, WfcInvocation, WfcJournalSink } from '@factory-floor/wfc-harness'
import type { WfcV4 } from './service.ts'

/** Arguments passed to the backend handler via the `wfc/agent` Cordis event. */
export interface WfcStepCall {
  readonly prompt: string
  readonly opts: WfcAgentOpts
  readonly phase?: string | undefined
  readonly key: string
  readonly attempt: number
}

/** Response returned by the `wfc/agent` handler. */
export interface WfcStepOutcome {
  readonly text?: string
  readonly object?: unknown
  readonly error?: string
  readonly agentId?: string
  readonly usage?: { readonly inputTokens: number; readonly outputTokens: number }
}

/** Payload emitted when an agent call starts (never emitted on resume cache hits). */
export interface WfcStartedEvent {
  readonly key: string
  readonly agentId: string
  readonly label?: string
  readonly phase?: string
}

/** Payload emitted when an agent call succeeds. */
export interface WfcResultEvent {
  readonly key: string
  readonly agentId: string
  readonly result: unknown
}

/** Payload emitted when an agent call fails. */
export interface WfcFailedEvent {
  readonly key: string
  readonly agentId: string
  readonly error: string
}

/** Payload emitted when a script changes its active phase. */
export interface WfcPhaseEvent {
  readonly title: string
  readonly depth: number
}

/** Payload emitted when a script or failure logs a message. */
export interface WfcLogEvent {
  readonly message: string
  readonly depth: number
}

/** Payload emitted when a workflow run completes or fails. */
export interface WfcDoneEvent {
  readonly status: 'completed' | 'failed'
  readonly result: unknown
  readonly error?: string | undefined
}

/** Options accepted by `ctx.wfc.run(...)`. */
export interface WfcRunOptions {
  readonly args?: unknown
  readonly resumeFrom?: string | undefined
  readonly resolveWorkflow?: (ref: string) => { readonly source: string; readonly path: string }
  readonly newAgentId?: () => string
}

/** Result returned by `ctx.wfc.run(...)`. */
export interface WfcRunResult {
  readonly status: 'completed' | 'failed'
  readonly result: unknown
  readonly error?: string | undefined
  readonly logs: readonly string[]
  readonly invocations: readonly WfcInvocation[]
}

/** Configuration for the `wfc-journal` Cordis plugin. */
export interface JournalPluginConfig {
  readonly journal: WfcJournalSink
}

/**
 * Empty step catalogue augmented by workflow authors via TypeScript declaration merging:
 *
 * ```ts
 * declare module '@factory-floor/wfc-v4' {
 *   interface WfcSteps {
 *     'review-parser': { schema: typeof VERDICT }
 *   }
 * }
 * ```
 */
export interface WfcSteps {}

type Simplify<T> = { [K in keyof T]: T[K] } & {}

type RequiredKeys<S> = S extends { readonly required: readonly (infer R extends string)[] } ? R : never

type ObjectFromProperties<P, Req extends PropertyKey> = Simplify<
  { [K in Extract<keyof P, Req>]: FromSchema<P[K]> } &
  { [K in Exclude<keyof P, Req>]?: FromSchema<P[K]> }
>

type FromTypeName<T> =
  T extends 'string' ? string :
  T extends 'integer' | 'number' ? number :
  T extends 'boolean' ? boolean :
  T extends 'null' ? null :
  T extends 'array' ? unknown[] :
  T extends 'object' ? Record<string, unknown> :
  unknown

/** Maps a JSON-Schema literal declared `as const` to its TypeScript type. */
export type FromSchema<S> =
  S extends { readonly const: infer C } ? C :
  S extends { readonly enum: readonly (infer E)[] } ? E :
  S extends { readonly anyOf: readonly (infer B)[] } ? FromSchema<B> :
  S extends { readonly oneOf: readonly (infer B)[] } ? FromSchema<B> :
  S extends { readonly type: 'array'; readonly items: infer I } ? FromSchema<I>[] :
  S extends { readonly type: 'array' } ? unknown[] :
  S extends { readonly properties: infer P } ? ObjectFromProperties<P, RequiredKeys<S>> :
  S extends { readonly type: 'object' } ? Record<string, unknown> :
  S extends { readonly type: 'string' } ? string :
  S extends { readonly type: 'integer' | 'number' } ? number :
  S extends { readonly type: 'boolean' } ? boolean :
  S extends { readonly type: 'null' } ? null :
  S extends { readonly type: readonly (infer T)[] } ? FromTypeName<T> :
  unknown

/** Resolves the non-null result type of a declared workflow step label `L`. */
export type StepResult<L extends keyof WfcSteps> =
  WfcSteps[L] extends { readonly schema: infer S }
    ? [Exclude<S, undefined>] extends [never]
      ? string
      : FromSchema<Exclude<S, undefined>>
    : string

/** Options accepted by the typed `step(label, prompt, opts?)` helper. */
export interface WfcStepOpts {
  readonly phase?: string
  readonly schema?: Record<string, unknown>
  readonly model?: string
  readonly [k: string]: unknown
}

/**
 * The options of a typed step. A step declared with a schema must pass that same schema, so the schema the backend
 * checks at runtime and the type the author sees cannot drift apart. A step declared without one takes optional opts.
 */
export type StepArgs<L extends keyof WfcSteps> = WfcSteps[L] extends { readonly schema: infer S }
  ? [opts: WfcStepOpts & { readonly schema: S }]
  : [opts?: WfcStepOpts]

/** Workflow DSL exposed to TypeScript workflows authored with `defineWorkflow`. */
export interface WorkflowDsl<TArgs = unknown> {
  readonly args: TArgs
  step<L extends keyof WfcSteps>(label: L, prompt: string, ...opts: StepArgs<L>): Promise<StepResult<L> | null>
  agent(prompt: string, opts?: WfcAgentOpts): Promise<unknown>
  parallel<T extends readonly (() => Promise<unknown>)[]>(
    thunks: T,
  ): Promise<{ -readonly [K in keyof T]: Awaited<ReturnType<T[K]>> | null }>
  pipeline<TItem, TOut = unknown>(
    items: readonly TItem[],
    ...stages: readonly ((prev: any, item: TItem, index: number) => Promise<any>)[]
  ): Promise<(TOut | null)[]>
  phase(title: string): void
  log(message: unknown): void
  workflow(ref: string, args?: unknown): Promise<unknown>
}

/** A TypeScript-authored workflow packaged with its validated metadata. */
export interface TypedWorkflow<TArgs = unknown, TResult = unknown> {
  readonly meta: WorkflowMeta
  readonly run: (dsl: WorkflowDsl<TArgs>) => Promise<TResult>
}

declare module '@deepseek-ai/cordis' {
  interface Context {
    wfc: WfcV4
  }

  interface Events {
    'wfc/agent'(call: WfcStepCall): Promise<WfcStepOutcome> | WfcStepOutcome
    'wfc/launched'(): void
    'wfc/resumed'(): void
    'wfc/started'(ev: WfcStartedEvent): void
    'wfc/result'(ev: WfcResultEvent): void
    'wfc/failed'(ev: WfcFailedEvent): void
    'wfc/phase'(ev: WfcPhaseEvent): void
    'wfc/log'(ev: WfcLogEvent): void
    'wfc/done'(ev: WfcDoneEvent): void
  }
}
