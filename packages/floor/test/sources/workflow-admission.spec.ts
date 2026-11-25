// Run-node admission: the Policy admits a node of a running run and nothing else on the reserved rule; the brain or a person
// naming RUN_NODE_RULE is refused; a node Mandate holds only while its run runs; a node of a run that ended is ignored.
import { afterEach, describe, expect, it } from 'vitest'
import { UserError, type Mandate, type Policy, type Thread, type Trigger } from '@factory-floor/core'
import { KV } from '@factory-floor/store'
import { ALICE, SOURCE, message, newDirectory, floorHost, type FloorHost } from '../fixture.ts'
import { nodeTicketName, RUN_NODE_ROW, RUN_NODE_RULE, withRunNodes } from '../../src/sources/workflow-admission.ts'
import type { WorkflowRun } from '../../src/sources/workflow-store.ts'
import { rmSync } from 'node:fs'
import { z } from 'zod'

const RULES = [{ id: 'tidy', name: 'Tidy', enabled: true, instruction: 'Tidy things.' }]
/** Alice may ask; an unaddressed message of hers is an inferred candidate the brain may accept on `tidy` in auto mode. */
const SETTINGS = { eval: { mode: 'auto' }, policy: { rules: RULES, sources: { [SOURCE]: { allowed: [ALICE] } } } }

const run = (id: string, state: WorkflowRun['state'] = 'running'): WorkflowRun =>
  ({ id, name: 'w', scriptPath: '/w.js', scriptSha256: 'x', cwd: '/', state, startedAt: new Date().toISOString(), seq: 0 })
const node = (runId: string, n = 'n1'): Trigger => ({ id: `wf:${runId}:${n}-a1`, source: 'workflow', threads: [{ source: 'workflow', id: `${runId}:${n}` }],
  actor: { source: 'workflow', id: '' }, human: false, at: new Date().toISOString(), text: 'do it',
  meta: { kind: 'workflow-node', run: runId, workflow: 'w', node: n, label: n } })
const thread = (key: string): Thread => ({ key, ref: { source: 'workflow', id: key }, pending: [], subscriptions: [] } as unknown as Thread)
const refusing: Policy = { version: 'v', paused: false, evalTimeoutMs: 1000, gate: () => ({ admissible: false, reason: 'admission_ignored' }),
  revalidate: () => false, admitsInferred: () => false }

describe('withRunNodes', () => {
  const runs = new Map<string, WorkflowRun>([['wf-a', run('wf-a')], ['wf-b', run('wf-b', 'failed')]])
  let admitting = false
  const policy = withRunNodes(refusing, id => runs.get(id), { admitting: () => admitting })

  it('admits a node of a running run as an inferred candidate on the run row, and a node of an ended run as the base does', () => {
    const gate = policy.gate(node('wf-a'), thread('workflow:wf-a:n1'), [])
    expect(gate).toMatchObject({ admissible: true, strength: 'inferred', basis: { source: 'workflow', row: RUN_NODE_ROW, via: 'admission' } })
    expect(policy.gate(node('wf-b'), thread('workflow:wf-b:n1'), [])).toEqual({ admissible: false, reason: 'admission_ignored' })
    expect(policy.gate(node('wf-none'), thread('workflow:wf-none:n1'), [])).toEqual({ admissible: false, reason: 'admission_ignored' })
    // A Trigger that only claims to be a node, from another Source, is the base's to judge.
    expect(policy.gate({ ...node('wf-a'), source: 'test' }, thread('test:x'), []).admissible).toBe(false)
  })

  it('admits the reserved rule only while the node admission decides, and only alone', () => {
    expect(policy.admitsInferred([RUN_NODE_RULE])).toBe(false)
    admitting = true
    try {
      expect(policy.admitsInferred([RUN_NODE_RULE])).toBe(true)
      expect(policy.admitsInferred([RUN_NODE_RULE, 'tidy'])).toBe(false)
    } finally { admitting = false }
  })

  it('holds a node Mandate while its run runs, and only then', () => {
    const mandate = (runId: string): Mandate => ({ strength: 'inferred', policyVersion: 'v', actor: { source: 'workflow', id: '' }, scope: 's',
      basis: { source: 'workflow', scope: node(runId).meta, row: RUN_NODE_ROW, via: 'admission', cell: 'unlistedUnaddressed', rules: [RUN_NODE_RULE] } })
    expect(policy.revalidate(mandate('wf-a'))).toBe(true)
    expect(policy.revalidate(mandate('wf-b'))).toBe(false)
  })

  it('names a node Ticket with up to four kebab-case words', () => {
    expect(nodeTicketName('a1')).toBe('node-a1')
    expect(nodeTicketName('Write the Final Report now')).toBe('node-write-the-final')
    expect(nodeTicketName('日本')).toBe('node')
    expect(nodeTicketName('x'.repeat(40))).toBe('node')
  })
})

describe('RunNodeAssessor on the floor fixture', () => {
  let hosts: FloorHost[] = [], directories: string[] = []
  afterEach(async () => {
    for (const host of hosts.splice(0)) await host.stop()
    for (const directory of directories.splice(0)) rmSync(directory, { recursive: true, force: true })
  })
  const host = (settings: unknown = SETTINGS) => {
    const directory = newDirectory(); directories.push(directory)
    const h = floorHost(directory, { settings }); hosts.push(h)
    return h
  }

  it('refuses an accept that names RUN_NODE_RULE for any other candidate, from the brain or a person', () => {
    const h = host()
    // The test Source observes every message, so Alice's unaddressed one is an inferred candidate.
    h.sources.register({ kind: SOURCE, title: { zh: 't', en: 't' }, description: { zh: 't', en: 't' }, schema: z.object({}), fields: [], health: [],
      scope: () => ({ listened: true, observed: true }) })
    const trigger = message('1', 'the changelog could be tidier', { addressed: undefined })
    h.receive(trigger)
    const [candidate] = h.offered()
    expect(candidate?.strength).toBe('inferred')
    const accept = (rules: string[]) => h.engine.decide(trigger.id, { kind: 'accept', evalId: candidate!.evalId, title: 't', scope: 's', reason: 'r', rules, name: 'tidy-it' })
    expect(() => accept([RUN_NODE_RULE])).toThrow(UserError)
    expect(() => accept([RUN_NODE_RULE, 'tidy'])).toThrow(UserError)
    expect(accept(['tidy']).kind).toBe('accept')
  })

  it('refuses a direct accept of a node candidate that names RUN_NODE_RULE, and admits it through the effect', async () => {
    const h = host({})
    h.store.set(KV.workflow.run('wf-a'), run('wf-a'))
    const trigger = node('wf-a')
    // The effect has not run yet when the receive returns, so the brain's own accept meets the gate alone.
    h.receive(trigger)
    const candidate = h.engine.candidate(trigger.id)!
    expect(() => h.engine.decide(trigger.id, { kind: 'accept', evalId: candidate.evalId, title: 't', scope: 's', reason: 'r', rules: [RUN_NODE_RULE] }))
      .toThrow(UserError)
    await h.effects.idle()
    const ticket = h.store.tickets.list()[0]!
    expect(ticket.origin.triggerId).toBe(trigger.id)
    expect(ticket.mandate.basis.rules).toEqual([RUN_NODE_RULE])
    expect(h.candidates).toEqual([])
  })

  it('ignores the queued node of a run that ended before its admission ran', async () => {
    const h = host({})
    h.store.set(KV.workflow.run('wf-a'), run('wf-a'))
    const trigger = node('wf-a')
    h.receive(trigger)
    h.store.set(KV.workflow.run('wf-a'), run('wf-a', 'failed'))
    await h.effects.idle()
    expect(h.store.tickets.list()).toEqual([])
    expect(h.store.triggers.disposition(trigger.id)?.decisionId).toBeDefined()
    expect(h.store.decisions.get(h.store.triggers.disposition(trigger.id)!.decisionId!)!.kind).toBe('ignore')
  })
})
