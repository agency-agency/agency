// Derived from mecattaf/dsh-superagent-prototype@27e244b (MIT), tests/runtime.spec.ts
// Changed: the atomic claim-and-report case (lines 1348-1365) and the claim refusals of tests/sources.spec.ts (943-969) driven through the worker's report tool on the floor fixture; `gh` is stubbed at `Commands.run`, so nothing reaches the network; cases added for the double claim, the Source off or with no repository, an already merged pull request, a stale Assignment, and a pull request GitHub does not have or could not be read.
// A worker's report names its pull request: the claim and the report commit together, and the Ticket follows the pull request to its merge.
import { afterEach, describe, expect, it, vi } from 'vitest'
import { CliError, Commands } from '../src/infra/commands.ts'
import { observePull, pullOf } from '../src/sources/github-pull.ts'
import { ALICE, SOURCE, message } from './fixture.ts'
import { agentsPull, AGENT, endedPull, execution, githubHost, refused as ghRefused, REPOSITORY, type GithubHost } from './sources/github-host.ts'
import { toolsHost, workerOf, type ToolsFixture } from './tools-host.ts'

const SETTINGS = { eval: { mode: 'auto' }, policy: { sources: { [SOURCE]: { allowed: [ALICE] } } } }
const signal = new AbortController().signal
const json = (answer: { content: { text: string }[] }) => JSON.parse(answer.content[0]!.text) as Record<string, unknown>

let host: GithubHost | undefined
let tools: ToolsFixture | undefined
afterEach(async () => { vi.restoreAllMocks(); tools?.stop(); await host?.stop(); host = tools = undefined })

/** `gh` at the process boundary: `api user` is the agent, `pulls/<n>` answers from `pulls`; the paths read are returned. */
function stubGh(pulls: Record<number, unknown>): string[] {
  const reads: string[] = []
  vi.spyOn(Commands.prototype, 'run').mockImplementation(async (_program, args) => {
    if (args[1] === 'user') return JSON.stringify({ login: AGENT })
    const path = args[1]!.replace(`repos/${REPOSITORY}/`, '')
    reads.push(path)
    const number = Number(/^pulls\/(\d+)$/.exec(path)?.[1])
    if (!pulls[number]) throw ghRefused(404, 'Not Found')
    return JSON.stringify(pulls[number])
  })
  return reads
}
/** A floor with the GitHub Source on and one accepted Ticket per name; every Ticket works on the branch `agent/shared`. */
function start(ids: string[], config: Parameters<typeof githubHost>[0] = {}) {
  host = githubHost(config)
  host.store.saveSettings(SETTINGS)
  const made = ids.map(id => {
    host!.receive(message(id, `@floor please do ${id}`))
    // The fixture has no executor to prepare the Ticket's execution, so the branch name is stated here.
    const ticket = host!.accept(`${SOURCE}:${id}`, { title: `Do ${id}`, name: 'shared' })
    host!.store.tickets.save({ ...ticket, execution: execution('shared') })
    return host!.store.tickets.get(ticket.id)!
  })
  tools = toolsHost(host)
  return { h: host, t: tools, tickets: made }
}
const report = (t: ToolsFixture, ticket: Parameters<typeof workerOf>[0], args: Record<string, unknown>) =>
  t.tools.call(workerOf(ticket), 'orchestrator_report', { state: 'ready', summary: 'Opened the PR.', ...args }, signal)
/** The report tool's own refusal, as the control socket's `report` method receives it and answers by its kind. */
async function refusalOf(t: ToolsFixture, ticket: Parameters<typeof workerOf>[0], args: Record<string, unknown>): Promise<unknown> {
  const tool = t.tools.toolsFor(workerOf(ticket)).find(item => item.name === 'orchestrator_report')!
  return tool.execute(tool.schema.parse({ state: 'ready', summary: 'Opened the PR.', ...args }), signal).then(() => undefined, (error: unknown) => error)
}

describe('a report that names its pull request', () => {
  it('follows the pull request, stays open on it, and ends merged when it merges', async () => {
    const { h, t, tickets: [mine] } = start(['a'])
    stubGh({ 7: agentsPull(7, 'agent/shared') })
    const answer = await report(t, mine!, { pr_number: 7 })
    expect(answer.isError).toBeUndefined()
    expect(json(answer)).toMatchObject({ reported: true })
    const after = h.store.tickets.get(mine!.id)!
    expect(after.ended).toBeUndefined()
    expect(pullOf(after)).toBe(7)
    expect(after.follows).toEqual([{ thread: 'github:7', own: true }])
    expect(after.assignments.at(-1)!.report).toMatchObject({ state: 'ready', summary: 'Opened the PR.' })
    // A person merges; the Source observes it.
    expect(await observePull(h.ctx, { login: AGENT, repository: REPOSITORY }, endedPull(7, '2026-11-28T00:00:00Z'))).toBe(true)
    expect(h.store.tickets.get(mine!.id)).toMatchObject({ ended: { by: 'executor', outcome: 'merged' } })
  })

  it('refuses a pull request another open Ticket already follows, and records neither claim nor report', async () => {
    const { h, t, tickets: [first, second] } = start(['a', 'b'])
    stubGh({ 7: agentsPull(7, 'agent/shared') })
    expect((await report(t, first!, { pr_number: 7 })).isError).toBeUndefined()
    const refused = await report(t, second!, { pr_number: 7 })
    expect(refused.isError).toBe(true)
    expect(refused.content[0]!.text).toBe('PR already belongs to another active ticket')
    const other = h.store.tickets.get(second!.id)!
    expect(other.follows).toBeUndefined()
    expect(other.assignments.at(-1)!.report).toBeUndefined()
    expect(h.store.tickets.get(first!.id)!.follows).toEqual([{ thread: 'github:7', own: true }])
  })

  it('records neither the claim nor the report when the report itself is refused', async () => {
    const { h, t, tickets: [mine] } = start(['a'])
    stubGh({ 7: agentsPull(7, 'agent/shared') })
    // A ready report cannot carry a question for a person: the Engine refuses it after the claim ran, and the transaction undoes both.
    const refused = await report(t, mine!, { pr_number: 7, human_action: 'Ship it?' })
    expect(refused.isError).toBe(true)
    const after = h.store.tickets.get(mine!.id)!
    expect(after.follows).toBeUndefined()
    expect(after.attention).toBeUndefined()
    expect(after.assignments.at(-1)!.report).toBeUndefined()
    expect(h.store.threads.get('github:7')).toBeUndefined()
  })

  it('does not follow a pull request that already merged, refuses nothing, and ends the Ticket completed', async () => {
    const { h, t, tickets: [mine] } = start(['a'])
    stubGh({ 9: { ...agentsPull(9, 'agent/shared'), state: 'closed', merged: true, merged_at: '2026-11-27T00:00:00Z' } })
    // Only an open pull request is bound (`claimPull`), so this ready report is the last word, as with no pr_number at all.
    expect((await report(t, mine!, { pr_number: 9 })).isError).toBeUndefined()
    expect(h.store.tickets.get(mine!.id)).toMatchObject({ ended: { outcome: 'completed' } })
    expect(h.store.tickets.get(mine!.id)!.follows).toBeUndefined()
  })

  it('refuses a pull request that is not the Ticket\'s own, with the rule it broke', async () => {
    const { h, t, tickets: [mine] } = start(['a'])
    stubGh({ 8: agentsPull(8, 'agent/another-ticket') })
    const refused = await report(t, mine!, { pr_number: 8 })
    expect(refused.isError).toBe(true)
    expect(refused.content[0]!.text).toMatch(/PR does not belong to this ticket/)
    expect(h.store.tickets.get(mine!.id)!.assignments.at(-1)!.report).toBeUndefined()
  })

  it('ends completed as before with no pr_number, and reads nothing from GitHub', async () => {
    const { h, t, tickets: [mine] } = start(['a'])
    const reads = stubGh({})
    expect((await report(t, mine!, {})).isError).toBeUndefined()
    expect(h.store.tickets.get(mine!.id)!.ended).toMatchObject({ outcome: 'completed' })
    expect(reads).toEqual([])
  })

  it('refuses a pull request number while the GitHub Source is off, and a plain ready report still completes', async () => {
    const { h, t, tickets: [mine, plain] } = start(['a', 'b'])
    h.store.saveSettings({ ...SETTINGS, sources: { github: { enabled: false, config: {} } } })
    const reads = stubGh({ 7: agentsPull(7, 'agent/shared') })
    const refused = await report(t, mine!, { pr_number: 7 })
    expect(refused.isError).toBe(true)
    expect(refused.content[0]!.text).toMatch(/No Source reads pull requests/)
    expect(h.store.tickets.get(mine!.id)!.assignments.at(-1)!.report).toBeUndefined()
    expect((await report(t, plain!, {})).isError).toBeUndefined()
    expect(h.store.tickets.get(plain!.id)!.ended).toMatchObject({ outcome: 'completed' })
    expect(reads).toEqual([])
  })

  it('refuses a pull request number while the GitHub Source names no repository', async () => {
    const { h, t, tickets: [mine] } = start(['a'], { repository: '' })
    const reads = stubGh({ 7: agentsPull(7, 'agent/shared') })
    expect((await report(t, mine!, { pr_number: 7 })).content[0]!.text).toMatch(/No Source reads pull requests/)
    expect(h.store.tickets.get(mine!.id)!.ended).toBeUndefined()
    expect(reads).toEqual([])
  })

  it('refuses a pull request GitHub does not have as not_found, and records neither claim nor report', async () => {
    const { h, t, tickets: [mine] } = start(['a'])
    stubGh({ 7: agentsPull(7, 'agent/shared') })
    const answer = await report(t, mine!, { pr_number: 70 })
    expect(answer.isError).toBe(true)
    expect(answer.content[0]!.text).toBe(`GitHub has no pull request 70 in ${REPOSITORY}: report the number of the pull request this ticket's work opened, or report without pr_number`)
    expect(await refusalOf(t, mine!, { pr_number: 70 })).toMatchObject({ kind: 'not_found' })
    const after = h.store.tickets.get(mine!.id)!
    expect(after.follows).toBeUndefined()
    expect(after.assignments.at(-1)!.report).toBeUndefined()
  })

  it('refuses a report whose pull request or account could not be read as unavailable, and records nothing', async () => {
    const { h, t, tickets: [mine] } = start(['a'])
    // What `Commands.run` throws when gh cannot reach GitHub: no HTTP status, gh's own words.
    const offline = new CliError('error connecting to api.github.com', undefined, 1)
    const run = vi.spyOn(Commands.prototype, 'run').mockRejectedValue(offline)
    const answer = await report(t, mine!, { pr_number: 7 })
    expect(answer.isError).toBe(true)
    expect(answer.content[0]!.text).toBe('GitHub could not be read for pull request 7 (error connecting to api.github.com): nothing was recorded; report again')
    expect(await refusalOf(t, mine!, { pr_number: 7 })).toMatchObject({ kind: 'unavailable' })
    // The pull request reads, the account does not.
    run.mockImplementation(async (_program, args) => { if (args[1] === 'user') throw offline; return JSON.stringify(agentsPull(7, 'agent/shared')) })
    expect(await refusalOf(t, mine!, { pr_number: 7 })).toMatchObject({ kind: 'unavailable',
      message: 'GitHub could not be read for the floor\'s account (error connecting to api.github.com): nothing was recorded; report again' })
    const after = h.store.tickets.get(mine!.id)!
    expect(after.follows).toBeUndefined()
    expect(after.assignments.at(-1)!.report).toBeUndefined()
  })

  it('refuses a report whose Assignment a retry replaced while the pull request was being read', async () => {
    const { h, t, tickets: [mine] } = start(['a'])
    const worker = workerOf(mine!)
    vi.spyOn(Commands.prototype, 'run').mockImplementation(async (_program, args) => {
      if (args[1] === 'user') return JSON.stringify({ login: AGENT })
      h.report(mine!.id, 'It broke.', 'failed')
      h.engine.retryTicket(mine!.id)
      return JSON.stringify(agentsPull(7, 'agent/shared'))
    })
    const answer = await t.tools.call(worker, 'orchestrator_report', { state: 'ready', summary: 'Late.', pr_number: 7 }, signal)
    expect(answer.isError).toBe(true)
    expect(answer.content[0]!.text).toMatch(/no longer the current one/)
    const after = h.store.tickets.get(mine!.id)!
    expect(after.follows).toBeUndefined()
    // The successor the retry made carries no report of its predecessor's worker.
    expect(after.assignments).toHaveLength(2)
    expect(after.assignments.at(-1)!.report).toBeUndefined()
  })
})
