// Derived from mecattaf/dsh-superagent-prototype@27e244b (MIT), tests/tools.spec.ts and tests/kind-tools.spec.ts
// Changed: the tool sets by caller identity over the F5 fixture's Store and Engine, as the MCP bridge reaches them; no DSH Sessions.
import { afterEach, describe, expect, it } from 'vitest'
import { z } from 'zod'
import type { Ticket } from '@factory-floor/core'
import { sourceTool } from '../src/sources/kind.ts'
import type { SourceKind } from '../src/sources/kind.ts'
import { ALICE, SOURCE, message, restartableHost } from './fixture.ts'
import { BRAIN, BRAIN_TOOLS, PERSON, RUN_NODE, WORKER_TOOLS, toolsHost, workerOf, type ToolsFixture } from './tools-host.ts'

const SETTINGS = { eval: { mode: 'auto' }, policy: { sources: { [SOURCE]: { allowed: [ALICE] } } } }
const names = (listing: { tools: { name: string }[] }) => listing.tools.map(item => item.name)
const json = (answer: { content: { text: string }[] }) => JSON.parse(answer.content[0]!.text) as Record<string, unknown>
const signal = new AbortController().signal

describe('floor tools by caller', () => {
  let floor: ReturnType<typeof restartableHost> | undefined
  let fixture: ToolsFixture | undefined
  afterEach(async () => { fixture?.stop(); await floor?.remove(); floor = undefined; fixture = undefined })

  /** A floor with one accepted and started Ticket per name. */
  function start(...tickets: string[]): { t: ToolsFixture; tickets: Ticket[] } {
    floor = restartableHost({ settings: SETTINGS })
    const h = floor.host
    const made = tickets.map(id => {
      h.receive(message(id, `@floor please do ${id}`))
      return h.accept(`${SOURCE}:${id}`, { title: `Do ${id}`, name: `do-${id}` })
    })
    fixture = toolsHost(h)
    return { t: fixture, tickets: made }
  }

  it('gives a person no tools, and says so', async () => {
    const { t } = start()
    const listing = t.tools.list(PERSON)
    expect(listing.tools).toEqual([])
    expect(listing.none).toMatch(/person has no orchestrator tools/)
    const answer = await t.tools.call(PERSON, 'orchestrator_read', { resource: 'tickets' }, signal)
    expect(answer.isError).toBe(true)
    expect(answer.content[0]!.text).toMatch(/person has no orchestrator tools/)
  })

  it('gives the brain its set and the tools of each registered Source kind while it is registered', () => {
    const { t } = start()
    expect(names(t.tools.list(BRAIN))).toEqual(BRAIN_TOOLS)
    const probe: SourceKind = { kind: 'probe', title: { zh: 'probe', en: 'probe' }, description: { zh: '', en: '' }, schema: z.object({}),
      fields: [], health: [], tools: [sourceTool({ name: 'orchestrator_probe_ping', description: 'Ping.', schema: z.object({}).strict(),
        execute: async () => ({ pong: true }) })] }
    const unregister = floor!.host.sources.register(probe)
    expect(names(t.tools.list(BRAIN))).toEqual([...BRAIN_TOOLS, 'orchestrator_probe_ping'])
    unregister()
    expect(names(t.tools.list(BRAIN))).toEqual(BRAIN_TOOLS)
  })

  it('binds a worker\'s tools to its own Ticket: its report ends that Ticket only, and it reads no other', async () => {
    const { t, tickets: [mine, other] } = start('a', 'b')
    const me = workerOf(mine!)
    expect(names(t.tools.list(me))).toEqual(WORKER_TOOLS)

    const foreign = await t.tools.call(me, 'orchestrator_read', { resource: `ticket/${other!.id}` }, signal)
    expect(foreign).toMatchObject({ isError: true, content: [{ text: 'Ticket does not belong to this worker' }] })
    // A worker names no Ticket: a ticket id in the arguments is refused, not followed.
    const named = await t.tools.call(me, 'orchestrator_report', { state: 'ready', summary: 'Done.', ticket_id: other!.id }, signal)
    expect(named.isError).toBe(true)
    expect(named.content[0]!.text).toMatch(/ticket_id/)

    const done = await t.tools.call(me, 'orchestrator_report', { state: 'ready', summary: 'Did a.' }, signal)
    expect(done.isError).toBeUndefined()
    expect(json(done)).toMatchObject({ reported: true })
    const store = floor!.host.store
    expect(store.tickets.get(mine!.id)!.ended?.outcome).toBe('completed')
    expect(store.tickets.get(other!.id)!.ended).toBeUndefined()
    expect(store.tickets.get(other!.id)!.assignments.every(item => item.report === undefined)).toBe(true)
  })

  it('refuses a blocked report without human_action and records nothing', async () => {
    const { t, tickets: [mine] } = start('a')
    const answer = await t.tools.call(workerOf(mine!), 'orchestrator_report', { state: 'blocked', summary: 'Stuck.' }, signal)
    expect(answer.isError).toBe(true)
    expect(answer.content[0]!.text).toMatch(/human_action/)
    expect(floor!.host.store.tickets.get(mine!.id)!.assignments.at(-1)!.report).toBeUndefined()

    const asked = await t.tools.call(workerOf(mine!), 'orchestrator_report',
      { state: 'blocked', summary: 'Stuck.', human_action: 'Which branch?' }, signal)
    expect(asked.isError).toBeUndefined()
    expect(floor!.host.store.tickets.get(mine!.id)!.attention?.question).toBe('Which branch?')
  })

  it('takes the tools from a worker whose Assignment a retry replaced', async () => {
    const { t, tickets: [mine] } = start('a')
    const first = workerOf(mine!)
    floor!.host.report(mine!.id, 'It broke.', 'failed')
    floor!.host.engine.retryTicket(mine!.id)
    const retried = floor!.host.store.tickets.get(mine!.id)!
    expect(retried.assignments).toHaveLength(2)

    const stale = t.tools.list(first)
    expect(stale.tools).toEqual([])
    expect(stale.none).toMatch(/no longer the current one/)
    const answer = await t.tools.call(first, 'orchestrator_report', { state: 'ready', summary: 'Over the successor.' }, signal)
    expect(answer.isError).toBe(true)
    expect(floor!.host.store.tickets.get(mine!.id)!.assignments.at(-1)!.report).toBeUndefined()
    expect(names(t.tools.list(workerOf(retried, 'fl-a-a2')))).toEqual(WORKER_TOOLS)
  })

  it('refuses an assessment that names the reserved run-node rule before the assessor sees it', async () => {
    const { t } = start()
    const assessment = { trigger_id: `${SOURCE}:x`, decision: 'accept', title: 'Node', scope: 'Node', reason: 'A run node.',
      worktree_name: 'run-node', intent_evidence: 'quoted', direction: { implementation_requested: true, target_basis: 'specified',
        requires_design_decision: false, evidence: 'quoted' }, rule_assessments: [{ rule_id: RUN_NODE, matched: true, reason: 'node' }] }
    const answer = await t.tools.call(BRAIN, 'orchestrator_eval_decide', assessment, signal)
    expect(answer.isError).toBe(true)
    expect(answer.content[0]!.text).toMatch(/run-node is the floor's own/)
    expect(t.decided).toEqual([])

    const ignored = await t.tools.call(BRAIN, 'orchestrator_eval_decide',
      { ...assessment, decision: 'ignore', rule_assessments: [{ rule_id: 'copy', matched: false, reason: 'not a copy fix' }] }, signal)
    expect(ignored.isError).toBeUndefined()
    expect(t.decided.map(item => item.assessment.decision)).toEqual(['ignore'])
  })

  it('routes an explicit request to a new Ticket on the Engine through orchestrator_route', async () => {
    const { t } = start()
    const h = floor!.host
    h.receive(message('r', '@floor please rename the button'))
    const answer = await t.tools.call(BRAIN, 'orchestrator_route', { decisions: [{ kind: 'accept', trigger_id: `${SOURCE}:r`,
      title: 'Rename the button', worktree_name: 'rename-button', acknowledgement: 'I will rename the button.' }] }, signal)
    const [routed] = json(answer).results as { decision?: string; ticket?: { ticket_id: string } }[]
    expect(routed).toMatchObject({ decision: 'accept' })
    expect(h.store.tickets.open().map(item => item.title)).toContain('Rename the button')
    expect(t.requestPass).toHaveBeenCalled()
  })

  it('lists every input as a plain JSON object schema', () => {
    const { t, tickets: [mine] } = start('a')
    for (const caller of [BRAIN, workerOf(mine!)]) {
      for (const item of t.tools.list(caller).tools) {
        expect(item.inputSchema.type, item.name).toBe('object')
        expect(item.inputSchema.$schema, item.name).toBeUndefined()
        expect(JSON.parse(JSON.stringify(item.inputSchema)), item.name).toEqual(item.inputSchema)
      }
    }
  })
})
