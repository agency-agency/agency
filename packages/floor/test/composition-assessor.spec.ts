// Derived from mecattaf/dsh-superagent-prototype@27e244b (MIT), tests/assessment.spec.ts
// Changed: on the composition with a `probe` Source kind whose thread context the test serves, instead of in-memory repositories and the GitHub kind; repository-file reads dropped.
/** The assessor's per-Eval state and bounded context reads (`orchestrator_eval`, `orchestrator_eval_read`, `orchestrator_eval_decide`). */
import { afterEach, describe, expect, it } from 'vitest'
import { z } from 'zod'
import type { Trigger } from '@factory-floor/core'
import { mainAdmissionPolicy } from '../src/app/context.ts'
import { AssessmentSchema, EvalReadSchema } from '../src/app/tools/main.ts'
import type { ContextMessage, ContextPart, SourceKind } from '../src/sources/kind.ts'
import { testFloor } from './composition-fixture.ts'

type Floor = Awaited<ReturnType<typeof testFloor>>
const signal = new AbortController().signal
const message = (i: number, text: string): ContextMessage => ({ id: `m${i}`, from: 'bob', at: new Date(Date.UTC(2026, 8, 9, 0, 0, i)).toISOString(), text })

/** A Source kind that observes everything it hears, whose Thread context is `pages` (one per cursor) served after `gate`. */
function probeKind(pages: (cursor?: string) => ContextPart, gate: { wait?: Promise<void> }): SourceKind {
  return { kind: 'probe', title: { en: 'Probe', zh: 'Probe' }, description: { en: 'test', zh: 'test' }, schema: z.object({}), fields: [], health: [],
    scope: () => ({ listened: true, observed: true }),
    threadContext: { messageId: trigger => String(trigger.meta.message ?? 'm0'), read: async (_commands, _trigger, _part, cursor) => { await gate.wait; return pages(cursor) } } }
}
/** A message from Bob, whom the Policy lists, not addressed to the floor: an inferred candidate on the probe Source. */
const heard = (id: string, text: string, extra: Partial<Trigger> = {}): Trigger => ({ id, source: 'probe', threads: [{ source: 'probe', id: 'thread-1' }],
  actor: { source: 'probe', id: 'bob' }, human: true, at: new Date().toISOString(), text, meta: { message: 'm0' }, ...extra })
const SETTINGS = { policy: { sources: { probe: { allowed: [{ id: 'bob' }] }, quiet: { allowed: [{ id: 'bob' }] } } } }

async function setup(pages: (cursor?: string) => ContextPart = () => ({ messages: [message(0, 'issue'), ...[0, 1, 2, 3, 4].map(i => message(i + 1, `comment ${i}`))],
  body: { messages: [message(1, 'comment 0')] } })) {
  const floor = await testFloor({ settings: SETTINGS })
  const gate: { wait?: Promise<void> } = {}
  floor.floor.sources.register(probeKind(pages, gate))
  // `quiet` hears as `probe` does but gives no Thread context.
  const { threadContext: _none, ...quiet } = probeKind(pages, gate)
  floor.floor.sources.register({ ...quiet, kind: 'quiet' })
  const assessor = floor.floor.assessor
  const read = (args: unknown) => assessor.read(EvalReadSchema.parse(args), signal)
  const size = () => (assessor as unknown as { evals: Map<string, unknown> }).evals.size
  const hear = async (...triggers: Trigger[]) => { for (const trigger of triggers) floor.floor.receive(trigger); await floor.floor.idle() }
  return { floor, assessor, read, size, gate, hear }
}

describe('assessor', () => {
  let floor: Floor | undefined
  afterEach(async () => { await floor?.remove(); floor = undefined })

  it('keeps nothing for an Eval once it is decided', async () => {
    const s = await setup(); floor = s.floor
    await s.hear(heard('p-1', 'the label reads oddly'))
    expect(s.assessor.pending()[0]?.strength).toBe('inferred')
    await s.assessor.context('p-1', signal)
    await s.read({ trigger_id: 'p-1', resource: 'thread', offset: 0 })
    expect(s.size()).toBeGreaterThan(0)
    floor.floor.engine.decide('p-1', { kind: 'ignore', reason: 'not a request' })
    expect(s.size()).toBe(0)
  })

  it('keeps nothing from a context read that finishes after its Eval was decided', async () => {
    const s = await setup(); floor = s.floor
    let open!: () => void
    s.gate.wait = new Promise(resolve => { open = resolve })
    await s.hear(heard('p-2', 'please look'))
    const details = s.assessor.context('p-2', signal)
    floor.floor.engine.decide('p-2', { kind: 'ignore', reason: 'not a request' })
    open()
    await expect(details).rejects.toThrow('This assessment has finished')
    expect(s.size()).toBe(0)
  })

  it('reads the context of a Trigger through its Source, and none for a Source that gives none', async () => {
    const s = await setup(); floor = s.floor
    await s.hear(heard('p-3', 'issue'))
    const context = await s.assessor.context('p-3', signal)
    expect(context.thread).toMatchObject({ complete: true, loaded_messages: 6, source_found: true })
    const page = await s.read({ trigger_id: 'p-3', resource: 'thread', offset: 0 }) as { text: string }
    expect(JSON.parse(page.text)).toMatchObject({ next_read: null, messages: [expect.objectContaining({ text: 'comment 0' })] })
    await s.hear(heard('o-1', 'other', { source: 'quiet', threads: [{ source: 'quiet', id: 'o' }], actor: { source: 'quiet', id: 'bob' } }))
    expect((await s.assessor.context('o-1', signal)).thread).toMatchObject({ error: expect.stringContaining('gives no Thread context') })
    await expect(s.read({ trigger_id: 'o-1', resource: 'thread', offset: 0 })).rejects.toThrow('gives no Thread context')
    // The Trigger's own text is still readable when its Source gives no Thread context.
    expect(await s.read({ trigger_id: 'o-1', resource: 'message', offset: 0 })).toMatchObject({ text: 'other' })
  })

  it('routes an explicit candidate instead of assessing it: each eval tool names the routing tools', async () => {
    const s = await setup(); floor = s.floor
    await s.hear(heard('p-4', 'fix it', { addressed: 'mention' }))
    expect(s.assessor.pending()[0]?.strength).toBe('explicit')
    const routed = 'orchestrator_route with its trigger_id and kind accept, attach, stop or ignore'
    await expect(s.assessor.context('p-4', signal)).rejects.toThrow(routed)
    await expect(s.read({ trigger_id: 'p-4', resource: 'message', offset: 0 })).rejects.toThrow(routed)
    const direction = { implementation_requested: false, target_basis: 'undetermined', requires_design_decision: false, evidence: 'chatter' }
    await expect(s.assessor.decide('p-4', AssessmentSchema.parse({ decision: 'ignore', rule_assessments: [], direction, title: 't', scope: 's',
      reason: 'r' }), signal)).rejects.toThrow(routed)
  })

  it('asks the assessment only for decisions its tool accepts, which do not include reopen or stop', () => {
    expect(mainAdmissionPolicy).not.toMatch(/reopen|decision=stop/)
    const direction = { implementation_requested: true, target_basis: 'specified', requires_design_decision: false, evidence: 'e' }
    const result = (decision: string, extra = {}) =>
      AssessmentSchema.safeParse({ decision, rule_assessments: [], direction, title: 't', scope: 's', reason: 'r', ...extra }).success
    expect([result('ignore'), result('unavailable'), result('reopen'), result('stop')]).toEqual([true, true, false, false])
    expect(result('ignore', { ticket_id: 't' })).toBe(false)
  })

  it('loads a window: the trigger once, cut messages with their length, and stubs for the rest', async () => {
    const bodies = Array.from({ length: 30 }, (_, i) => `comment ${i}: ${'the label reads oddly on the settings page. '.repeat(i % 4 === 0 ? 40 : 3)}`)
    const s = await setup(() => ({ messages: bodies.map((text, i) => message(i, text)), body: {} })); floor = s.floor
    await s.hear(heard('c15', bodies[15]!, { meta: { message: 'm15' } }))
    const result = await s.assessor.context('c15', signal) as Record<string, unknown> & { thread: { messages: Record<string, unknown>[] } }
    expect(result).not.toHaveProperty('instructions')
    expect(result.text).toBe(bodies[15])
    const messages = new Map(result.thread.messages.map(item => [item.id as string, item]))
    const at = (i: number) => messages.get(`m${i}`)!
    // The trigger's own text is given once at top level; its two nearest neighbours keep more text than the rest of the window.
    expect(at(15)).toEqual({ id: 'm15', from: 'bob', at: expect.any(String), trigger: true })
    expect(at(16)).toMatchObject({ chars: bodies[16]!.length, text: `${bodies[16]!.slice(0, 1200)}…` })
    expect(at(12)).toMatchObject({ chars: bodies[12]!.length, text: `${bodies[12]!.slice(0, 400)}…` })
    expect(at(14)).toMatchObject({ text: bodies[14] })
    expect(at(14)).not.toHaveProperty('chars')
    // Messages outside the window are stubs that orchestrator_eval_read reads in full.
    expect(at(8)).toEqual({ id: 'm8', from: 'bob', preview: bodies[8]!.slice(0, 50) })
    const whole = await s.read({ trigger_id: 'c15', resource: 'message', message_id: 'm8' })
    expect(JSON.stringify(whole)).toContain(bodies[8]!.slice(-40))
    expect(JSON.stringify(result).length).toBeLessThan(9000)
  })

  it('reads on from the cursor its loaded window ends with, and points a cut batch message at its whole text', async () => {
    // Every page returns a next cursor, so the window bounded by the Machine's admissionContextMaxPages ends with a continuation cursor.
    const page = (cursor?: string): ContextPart => {
      const n = Number(cursor ?? 0)
      return { messages: [message(n, `message ${n}`)], next: String(n + 1), body: { messages: [message(n, `message ${n}`)] } }
    }
    const s = await setup(page); floor = s.floor
    const long = heard('long', 'a long follow-up. '.repeat(40))
    // Both reach the Engine before a pass, so one Eval takes them together.
    floor.floor.engine.receive(heard('p-5', 'first')); floor.floor.engine.receive(long)
    await floor.floor.pump(); await floor.floor.idle()
    const evaluating = s.assessor.pending()[0]!
    const triggerId = evaluating.triggers.at(-1)!.id
    const result = await s.assessor.context(triggerId, signal) as { thread: { next_cursor?: string }; batch?: Record<string, unknown>[] }
    const pages = floor.floor.machine.admissionContextMaxPages
    expect(result.thread.next_cursor).toBe(String(pages))
    const more = await s.read({ trigger_id: triggerId, resource: 'thread', cursor: String(pages) })
    expect(JSON.stringify(more)).toContain(`message ${pages}`)
    const others = evaluating.triggers.filter(item => item.id !== triggerId).map(item => item.id)
    expect(others).toHaveLength(1)
    expect((result.batch ?? []).map(item => item.trigger_id)).toEqual(others)
    for (const item of result.batch ?? []) if (item.trigger_id === 'long') expect(item).toMatchObject({ chars: long.text.length, read: 'trigger/long' })
  })
})
