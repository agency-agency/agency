// Derived from mecattaf/dsh-superagent-prototype@27e244b (MIT), tests/sources.spec.ts
// Changed: the GitHub pull request cases (lines 403-478, 943-969) on the floor fixture; the Feishu request, the IM end notice and its tests dropped; the claim takes the gh account; cases added for the event the core's followsDone acts on and for a followed PR across a restart.
// A pull request a Ticket follows: claimed by its Ticket, observed by the Source, and its merge or close handed to the core.
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Thread } from '@factory-floor/core'
import { claimPull, observePull, pullOf, readPull, ticketBranch } from '../../src/sources/github-pull.ts'
import { commentTrigger, githubChannel } from '../../src/sources/github-trigger.ts'
import { Config, githubKind, pollRound } from '../../src/sources/github.ts'
import { restartableHost } from '../fixture.ts'
import { agentsPull, AGENT, endedPull, execution, githubHost, openPull, openTicket, pulled, REPOSITORY, stubGh, type GithubHost } from './github-host.ts'

const hosts: GithubHost[] = []
afterEach(async () => { vi.restoreAllMocks(); for (const h of hosts.splice(0)) await h.stop() })
function host() { const h = githubHost(); hosts.push(h); return h }
const account = { login: AGENT, repository: REPOSITORY }

describe('a followed pull request', () => {
  it('matches a branch to a ticket by its short name as the last path segment', () => {
    expect(ticketBranch({ execution: execution('fix-title-1a2b3c') }, 'agent/fix-title-1a2b3c')).toBe(true)
    expect(ticketBranch({ execution: execution('fix-title-1a2b3c') }, 'fix-title-1a2b3c')).toBe(true)
    expect(ticketBranch({ execution: execution('fix-title-1a2b3c') }, 'agent/fix-title-1a2b3c-2')).toBe(false)
    expect(ticketBranch({}, 'agent/x')).toBe(false)
  })
  it('binds a PR to the unique live ticket on its branch and ends the ticket when the PR merges', async () => {
    const h = host()
    h.store.tickets.save({ ...openTicket('t1'), assignments: [{ id: 'a', state: 'running', createdAt: '' }], execution: execution('one') })
    await observePull(h.ctx, account, agentsPull(9, 'agent/one'))
    expect(pullOf(h.store.tickets.get('t1')!)).toBe(9)
    expect(h.store.threads.get('github:9')?.subscriptions).toEqual(['t1'])
    // A ticket that follows a PR moves to another only by its Executor's report.
    await observePull(h.ctx, account, agentsPull(10, 'agent/one'))
    expect(pullOf(h.store.tickets.get('t1')!)).toBe(9)
    expect(await observePull(h.ctx, account, endedPull(9, '2026-09-02T00:00:00Z'))).toBe(true)
    expect(h.store.tickets.get('t1')).toMatchObject({ ended: { by: 'executor', outcome: 'merged', at: '2026-09-02T00:00:00.000Z' } })
    // The subscription stays, so a later human comment on the merged PR resumes the ticket.
    expect(h.store.threads.get('github:9')?.subscriptions).toEqual(['t1'])
    expect(h.executor.stop).toHaveBeenCalledOnce()
    // Resumed after the merge, the ticket works on: a later look at the merged PR reports nothing again.
    h.store.tickets.save({ ...h.store.tickets.get('t1')!, ended: undefined, assignments: [...h.store.tickets.get('t1')!.assignments, { id: 'a2', state: 'pending', createdAt: '2026-09-03T00:00:00Z' }] })
    expect(await observePull(h.ctx, account, endedPull(9, '2026-09-02T00:00:00Z'))).toBe(true)
    expect(h.store.tickets.get('t1')!.ended).toBeUndefined()
    // Once the resumed work reports ready, the ticket ends with the merged PR, at that time.
    h.engine.report('t1', { state: 'ready', summary: 'answered' })
    expect(h.store.tickets.get('t1')).toMatchObject({ ended: { outcome: 'merged' } })
    expect(Date.parse(h.store.tickets.get('t1')!.ended!.at)).toBeGreaterThan(Date.parse('2026-09-03T00:00:00Z'))
  })
  it('keeps a ticket working on its other open PR when one of its PRs merges', async () => {
    const h = host()
    h.store.tickets.save({ ...openTicket('t3'), assignments: [{ id: 'a1', state: 'running', createdAt: '2026-09-01T00:00:00Z' }], execution: execution('fix-3') })
    expect(claimPull(h.ctx, account, 't3', agentsPull(21, 'agent/fix-3'))).toBeUndefined()
    expect(claimPull(h.ctx, account, 't3', agentsPull(22, 'agent/fix-3'))).toBeUndefined()
    expect(await observePull(h.ctx, account, endedPull(22, '2026-09-02T00:00:00Z'))).toBe(true)
    expect(h.store.tickets.get('t3')).toMatchObject({ follows: [{ thread: 'github:21', own: true },
      { thread: 'github:22', own: true, closed: { at: '2026-09-02T00:00:00.000Z', outcome: 'merged' } }] })
    expect(h.store.tickets.get('t3')).not.toHaveProperty('ended')
    expect(pullOf(h.store.tickets.get('t3')!)).toBe(21)
    expect(h.executor.stop).not.toHaveBeenCalled()
    expect(await observePull(h.ctx, account, endedPull(21, '2026-09-03T00:00:00Z'))).toBe(true)
    expect(h.store.tickets.get('t3')).toMatchObject({ ended: { outcome: 'merged', at: '2026-09-03T00:00:00.000Z' } })
    // A PR's end is kept on the tickets that follow it, so binding and closing write no key-value record.
    expect(h.store.keys('github-')).toEqual([])
  })
  it('follows a PR it opened again when it reopens, while another PR it opened is open', async () => {
    const h = host()
    h.store.tickets.save({ ...openTicket('t5'), execution: execution('fix-5'),
      follows: [{ thread: 'github:21', own: true }, { thread: 'github:22', own: true, closed: { at: '2026-09-02T00:00:00.000Z', outcome: 'closed' } }] })
    await observePull(h.ctx, account, agentsPull(22, 'agent/fix-5'))
    expect(h.store.tickets.get('t5')!.follows).toEqual([{ thread: 'github:21', own: true }, { thread: 'github:22', own: true }])
  })
  it('ends a ticket when its own PR merges, though the PR it started from is still open', async () => {
    const h = host()
    h.store.tickets.save({ ...openTicket('t4'), channels: [githubChannel(30, 'https://github.com/acme/widgets/pull/30#issuecomment-1')],
      assignments: [{ id: 'a1', state: 'running', createdAt: '2026-09-01T00:00:00Z' }], execution: execution('fix-4'),
      createdAt: '2026-09-01T00:00:00Z', updatedAt: '2026-09-01T00:00:00Z' })
    h.store.threads.save({ key: 'github:30', ref: { source: 'github', id: '30' }, createdAt: '', subscriptions: ['t4'], correlated: [], pending: [], meta: { number: 30, isPr: true } })
    expect(claimPull(h.ctx, account, 't4', agentsPull(31, 'agent/fix-4'))).toBeUndefined()
    expect(await observePull(h.ctx, account, endedPull(31, '2026-09-02T00:00:00Z'))).toBe(true)
    expect(h.store.tickets.get('t4')).toMatchObject({ ended: { outcome: 'merged' } })
  })
  it('records a close without a merge as closed, and gives a closed PR no result reply', async () => {
    const h = host()
    h.store.tickets.save({ ...openTicket('t6'), ...pulled(12), assignments: [{ id: 'a1', state: 'running', createdAt: '2026-09-01T00:00:00Z' }] })
    expect(await observePull(h.ctx, account, endedPull(12, '2026-09-02T00:00:00Z', false))).toBe(true)
    expect(h.store.tickets.get('t6')).toMatchObject({ ended: { outcome: 'closed' }, follows: [{ thread: 'github:12', own: true, closed: { outcome: 'closed' } }] })
    expect(() => h.engine.reply({ purpose: 'result', ticketId: 't6', text: 'done' })).toThrow()
  })
  it('lets a ticket follow its source PR or the agent\'s PR from its branch, and refuses others', () => {
    const h = host()
    const source = commentTrigger({ id: 1, body: `@${AGENT} fix`, user: { login: 'alice' },
      html_url: 'https://github.com/acme/widgets/pull/30#issuecomment-1' }, { number: 30, isPr: true }, 'conversation', AGENT)
    h.store.triggers.save(source)
    h.store.tickets.save({ ...openTicket('t1'), execution: execution('fix-1'), origin: { triggerId: source.id, triggerIds: [source.id] } })
    h.store.tickets.save({ ...openTicket('t2'), execution: execution('other-2'), ...pulled(41) })
    expect(claimPull(h.ctx, account, 't1', agentsPull(40, 'agent/fix-1', 'someone/fork'))).toContain('PR does not belong to this ticket')
    expect(claimPull(h.ctx, account, 't1', { ...openPull(31), head: { sha: 'abc', ref: 'agent/fix-1',
      repo: { full_name: 'acme/widgets' } } })).toContain('PR does not belong to this ticket')
    expect(claimPull(h.ctx, account, 't1', agentsPull(41, 'agent/fix-1'))).toBe('PR already belongs to another active ticket')
    // A PR that is not open is not bound, and that is no refusal.
    expect(claimPull(h.ctx, account, 't1', { ...agentsPull(42, 'agent/fix-1'), state: 'closed' })).toBeUndefined()
    expect(pullOf(h.store.tickets.get('t1')!)).toBeUndefined()
    expect(claimPull(h.ctx, account, 't1', openPull(30))).toBeUndefined()
    expect(h.store.tickets.get('t1')!.follows).toEqual([{ thread: 'github:30', own: false }])
    expect(claimPull(h.ctx, account, 't1', agentsPull(43, 'agent/fix-1'))).toBeUndefined()
    expect(h.store.tickets.get('t1')).toMatchObject({ follows: [{ thread: 'github:30', own: false }, { thread: 'github:43', own: true }], channels: [] })
    expect(pullOf(h.store.tickets.get('t1')!)).toBe(43)
    expect(h.store.threads.get('github:43')).toMatchObject({ subscriptions: ['t1'], meta: { isPr: true, prAuthor: AGENT } })
  })
  it('ends a ticket that claimed an agent PR once it merges; the PR it started from is not one it opened', async () => {
    const h = host()
    const source = commentTrigger({ id: 1, body: `@${AGENT} fix`, user: { login: 'alice' },
      html_url: 'https://github.com/acme/widgets/pull/30#issuecomment-1' }, { number: 30, isPr: true }, 'conversation', AGENT)
    h.store.triggers.save(source)
    h.store.tickets.save({ ...openTicket('t1'), execution: execution('fix-1'), origin: { triggerId: source.id, triggerIds: [source.id] } })
    expect(claimPull(h.ctx, account, 't1', openPull(30))).toBeUndefined()
    expect(claimPull(h.ctx, account, 't1', agentsPull(43, 'agent/fix-1'))).toBeUndefined()
    expect(await observePull(h.ctx, account, endedPull(43, '2026-09-02T00:00:00Z'))).toBe(true)
    expect(h.store.tickets.get('t1')).toMatchObject({ ended: { outcome: 'merged' } })
    expect(claimPull(h.ctx, account, 't1', openPull(30))).toBe('Ticket ended because its PR was closed')
  })
})

describe('the merge the core acts on', () => {
  it('turns a merge seen by a poll into the threadClosed event, after which followsDone holds and the ticket ends merged', async () => {
    const h = host()
    // The worker claimed PR 9 and reported ready: with an open follow, the report does not end the Ticket.
    h.store.tickets.save({ ...openTicket('t9'), assignments: [{ id: 'a1', state: 'running', createdAt: '2026-09-01T00:00:00Z' }], ...pulled(9) })
    h.store.threads.save({ key: 'github:9', ref: { source: 'github', id: '9' }, createdAt: '', lastAt: new Date().toISOString(),
      subscriptions: ['t9'], correlated: [], pending: [], meta: { number: 9, isPr: true, title: 'Fix' } } satisfies Thread)
    h.engine.report('t9', { state: 'ready', summary: 'PR 9 ready' })
    expect(h.store.tickets.get('t9')!.ended).toBeUndefined()
    const closed = vi.spyOn(h.engine, 'threadClosed')
    const pr = { ...agentsPull(9, 'agent/nine'), title: 'Fix' }
    const routes: Record<string, unknown> = { notifications: [], 'pulls/9': pr }
    stubGh(h, routes)
    await pollRound(h.ctx, h.config)
    // Still open on GitHub: nothing closed.
    expect(closed).not.toHaveBeenCalled()
    expect(h.store.tickets.get('t9')!.ended).toBeUndefined()
    // A person merges it; the floor only observes. `Engine.threadClosed` is what `Tickets.followsDone` acts on: it records the close
    // on the follow, and the follow's close, the only one of an own Thread, is what ends the Ticket with its outcome.
    routes['pulls/9'] = { ...pr, state: 'closed', merged: true, merged_at: '2026-09-09T00:00:00Z' }
    await pollRound(h.ctx, h.config)
    expect(closed).toHaveBeenCalledOnce()
    expect(closed).toHaveBeenCalledWith({ source: 'github', id: '9' }, 'merged', '2026-09-09T00:00:00Z')
    const ended = h.store.tickets.get('t9')!
    expect(ended.follows).toEqual([{ thread: 'github:9', own: true, closed: { at: '2026-09-09T00:00:00.000Z', outcome: 'merged' } }])
    expect(ended.ended).toMatchObject({ by: 'executor', outcome: 'merged', at: '2026-09-09T00:00:00.000Z' })
    // The same observation, repeated, is no second event: no open Ticket follows the PR any more.
    await pollRound(h.ctx, h.config)
    expect(closed).toHaveBeenCalledOnce()
    expect(h.store.tickets.get('t9')!.ended!.at).toBe('2026-09-09T00:00:00.000Z')
  })
  it('keeps following a claimed PR across a restart of the floor, whose next poll ends the Ticket merged', async () => {
    const floor = restartableHost()
    const config = Config({ repository: REPOSITORY })
    /** The Source on the floor's current process: its kind registered and its context, as the plugin does at start. */
    const source = () => { const kind = githubKind(config); floor.host.sources.register(kind); return floor.host.context(kind) }
    const ctx = source()
    floor.host.store.tickets.save({ ...openTicket('t9'), assignments: [{ id: 'a1', state: 'running', createdAt: '2026-09-01T00:00:00Z' }],
      execution: execution('nine') })
    const pr = agentsPull(9, 'agent/nine')
    expect(claimPull(ctx, account, 't9', pr)).toBeUndefined()
    floor.host.engine.report('t9', { state: 'ready', summary: 'PR 9 ready' })
    expect(floor.host.store.tickets.get('t9')!.ended).toBeUndefined()
    // The follow is on the Ticket in the Store, so the next process reads the PR with nothing held in memory.
    await floor.restart()
    const next = source()
    // A claim names no title, so the Thread's first poll reads it from the PR's Issue address.
    const issue = { id: 9, number: 9, title: pr.title, state: 'closed', created_at: '2026-09-01T00:00:00Z', html_url: pr.html_url,
      user: { login: AGENT, type: 'User' }, pull_request: { url: 'x' } }
    const reads = stubGh({ ctx: next }, { notifications: [], 'issues/9': issue,
      'pulls/9': { ...pr, state: 'closed', merged: true, merged_at: '2026-09-09T00:00:00Z' } })
    await pollRound(next, config)
    expect(reads.filter(path => path === 'pulls/9')).toHaveLength(1)
    expect(floor.host.store.tickets.get('t9')).toMatchObject({ follows: [{ thread: 'github:9', own: true, closed: { outcome: 'merged' } }],
      ended: { outcome: 'merged', at: '2026-09-09T00:00:00.000Z' } })
    await floor.remove()
  })
  it('reads a PR once and returns it with its number, the call a report with a pull request number makes', async () => {
    const h = host()
    const reads = stubGh(h, { 'pulls/7': openPull(7) })
    expect(await readPull(h.github, 7)).toMatchObject({ number: 7, state: 'open' })
    expect(reads).toEqual(['pulls/7'])
    expect(await h.github.account()).toEqual({ login: AGENT, repository: 'acme/widgets' })
  })
})
