import type { Context, Events } from '@deepseek-ai/cordis'
import { describe, expectTypeOf, it } from 'vitest'
import type { FromSchema, StepResult, WfcStartedEvent, WfcStepCall, WfcStepOutcome, WorkflowDsl } from '../src/index.ts'
import type { VERDICT } from './steps.ts'

type Verdict = { area: string; verdict: 'approve' | 'revise'; score: number; notes: string }

describe('wfc-v4 types (checked by the typecheck; vitest runs them trivially)', () => {
  it('maps a JSON-schema literal to its TS type', () => {
    expectTypeOf<FromSchema<typeof VERDICT>>().toEqualTypeOf<Verdict>()
    expectTypeOf<FromSchema<{ readonly type: 'array'; readonly items: { readonly type: 'string' } }>>().toEqualTypeOf<string[]>()
    expectTypeOf<FromSchema<{ readonly type: 'object'; readonly properties: { readonly n: { readonly type: 'number' } } }>>()
      .toEqualTypeOf<{ n?: number }>()
    expectTypeOf<FromSchema<{ readonly type: 'boolean' }>>().toEqualTypeOf<boolean>()
  })

  it('types a declared step by its schema, and a text step as a string', () => {
    expectTypeOf<StepResult<'review-parser'>>().toEqualTypeOf<Verdict>()
    expectTypeOf<StepResult<'outline-tides'>>().toEqualTypeOf<string>()
    const typed = (dsl: WorkflowDsl, schema: typeof VERDICT) => {
      expectTypeOf(dsl.step('review-cli', 'p', { schema })).toEqualTypeOf<Promise<Verdict | null>>()
      expectTypeOf(dsl.step('outline-tides', 'p')).toEqualTypeOf<Promise<string | null>>()
    }
    expectTypeOf(typed).toBeFunction()
  })

  it('refuses an undeclared label and a schema step without its schema', () => {
    const refused = (dsl: WorkflowDsl) => {
      // @ts-expect-error 'review-docs' is not in the WfcSteps catalogue
      void dsl.step('review-docs', 'p')
      // @ts-expect-error a step declared with a schema must pass it
      void dsl.step('review-parser', 'p')
      // @ts-expect-error the schema passed must be the declared one
      void dsl.step('review-parser', 'p', { schema: { type: 'string' } })
    }
    expectTypeOf(refused).toBeFunction()
  })

  it('types the Cordis events by declaration merging', () => {
    expectTypeOf<Parameters<Events['wfc/agent']>[0]>().toEqualTypeOf<WfcStepCall>()
    expectTypeOf<Awaited<ReturnType<Events['wfc/agent']>>>().toEqualTypeOf<WfcStepOutcome>()
    expectTypeOf<Parameters<Events['wfc/started']>[0]>().toEqualTypeOf<WfcStartedEvent>()
    const wrong = (ctx: Context) => {
      // @ts-expect-error a started event needs a string key and an agentId
      ctx.emit('wfc/started', { key: 1 })
      // @ts-expect-error the agent event takes a call, not a prompt string
      void ctx.serial('wfc/agent', 'a prompt')
    }
    expectTypeOf(wrong).toBeFunction()
  })
})
