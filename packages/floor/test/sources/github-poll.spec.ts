// Derived from mecattaf/dsh-superagent-prototype@27e244b (MIT), tests/sources.spec.ts
// Changed: the GitHub polling cases (lines 480-625 and 1023-1026, and the plugin entry's health cases) on the floor fixture with the gh command stubbed; the Source's switches are the plugin row's; the broad-intake stream cases not taken (that intake stays off); cases added for a Source with no repository and for the gh calls an unconfigured switch does not make.
// What the GitHub Source polls and what it reports: cursors, retries, 404 and 410, health, and nothing broad unless switched on.
import { afterEach, describe, expect, it, vi } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import type { Thread } from '@factory-floor/core'
import { Commands } from '../../src/infra/commands.ts'
import * as github from '../../src/sources/github.ts'
import { Config, pollFailure, pollRound, pollThreads } from '../../src/sources/github.ts'
import { floorHost, newDirectory } from '../fixture.ts'
import { bare, githubHost, notification, openPull, openTicket, pulled, refused, stubGh, type GithubHost } from './github-host.ts'
import { rmSync } from 'node:fs'

const hosts: GithubHost[] = []
afterEach(async () => { vi.restoreAllMocks(); vi.useRealTimers(); for (const h of hosts.splice(0)) await h.stop() })
function host(config: Partial<github.GithubConfig> = {}) { const h = githubHost(config); hosts.push(h); return h }
const issue = (number: number, fields: Record<string, unknown> = {}) => ({ id: 1000 + number, number, title: 'Login fails',
  body: 'details', state: 'open', created_at: '2026-09-09T00:00:00Z', html_url: `https://github.com/acme/widgets/issues/${number}`,
  user: { login: 'alice', type: 'User' }, ...fields })

describe('the plugin', () => {
  it('exports name, inject, Config and apply, and no default', () => {
    expect(github).not.toHaveProperty('default')
    expect([github.name, github.inject]).toEqual(['source-github', ['orchestrator']])
    expect(typeof github.apply).toBe('function')
    expect(Config({})).toMatchObject({ repository: '', cli: 'gh', observeIssues: false, observePulls: false, observeComments: false, observeCi: false })
    expect(() => Config({ repository: 'not a repository' })).toThrow()
  })
  /** The plugin on a Cordis context whose `orchestrator` is a floor host; returns the host and a stop. */
  async function plugged(config: Record<string, unknown>, settings?: unknown) {
    const directory = newDirectory()
    const h = floorHost(directory, settings === undefined ? {} : { settings })
    const ctx = new Context()
    ctx.plugin({ name: 'orchestrator-stand-in', apply: (child: Context) => { child.provide('orchestrator', { ...h, ready: Promise.resolve() }) } })
    const fiber = ctx.plugin(github, config)
    await fiber
    return { h, stop: async () => { await fiber.dispose(); await h.stop(); rmSync(directory, { recursive: true, force: true }) } }
  }
  it('registers its kind while plugged in, stays off without a repository, and runs no gh command', async () => {
    const run = vi.spyOn(Commands.prototype, 'run')
    const p = await plugged({})
    expect(p.h.sources.kind('github')).toBeDefined()
    await vi.waitFor(() => expect(p.h.board.all.github).toMatchObject({ state: 'paused', detail: 'No repository is configured' }))
    expect(run).not.toHaveBeenCalled()
    await p.stop()
    expect(p.h.sources.kind('github')).toBeUndefined()
  })
  it('reports Off while its instance is switched off, and runs no gh command', async () => {
    const run = vi.spyOn(Commands.prototype, 'run')
    const p = await plugged({ repository: 'acme/widgets' }, { sources: { github: { enabled: false, config: {} } } })
    await vi.waitFor(() => expect(p.h.board.all.github).toMatchObject({ state: 'paused', code: 'sourceOff' }))
    expect(run).not.toHaveBeenCalled()
    await p.stop()
  })
  it('reports an error only after as many failed polls in a row as it is configured for', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    // Rounds fail, succeed, fail, fail: only the last two in a row make the error.
    const outcomes = [false, true, false, false]
    let round = 0
    vi.spyOn(Commands.prototype, 'run').mockImplementation(async () => {
      if (!outcomes[round++]) throw refused(502, 'Bad Gateway')
      return 'HTTP/2.0 200 OK\r\n\r\n[]'
    })
    const p = await plugged({ repository: 'acme/widgets', failuresBeforeError: 2 })
    const until = async (count: number) => {
      while (round < count) {
        await vi.waitFor(() => expect(round).toBeGreaterThan(0))
        if (round < count) await vi.advanceTimersByTimeAsync(60_000)
      }
    }
    await until(2)
    await vi.waitFor(() => expect(p.h.board.all.github).toMatchObject({ state: 'ready' }))
    await until(3)
    await vi.advanceTimersByTimeAsync(0)
    expect(p.h.board.all.github).toMatchObject({ state: 'ready' })
    await until(4)
    await vi.waitFor(() => expect(p.h.board.all.github).toMatchObject({ state: 'error', code: 'pollFailures', values: { count: '2' } }))
    await p.stop()
  })
  it('names the failure in its health once the polls fail often enough', () => {
    const eof = new Error('Get "https://api.github.com/x": EOF')
    expect(pollFailure(1, 3, eof)).toBeUndefined()
    expect(pollFailure(2, 3, eof)).toBeUndefined()
    expect(pollFailure(3, 3, eof)).toEqual({ state: 'error', detail: '3 consecutive failed polls; last: Error: Get "https://api.github.com/x": EOF',
      code: 'pollFailures', values: { count: '3', error: 'Error: Get "https://api.github.com/x": EOF' } })
  })
})

describe('polling', () => {
  it('reads only the notifications while no broad switch is on', async () => {
    const h = host()
    const reads = stubGh(h, { notifications: [] })
    await pollRound(h.ctx, h.config)
    expect(bare(reads)).toEqual(['notifications'])
    expect(h.receive).not.toHaveBeenCalled()
  })
  it('polls subscribed PR threads since their checkpoint and skips the agent\'s own comments', async () => {
    const h = host()
    const thread: Thread = { key: 'github:7', ref: { source: 'github', id: '7' }, createdAt: '2026-09-01T00:00:00Z',
      lastAt: new Date().toISOString(), subscriptions: ['t'], correlated: [], pending: [], meta: { number: 7, isPr: true } }
    h.store.threads.save(thread)
    const comment = (id: number, login: string, at: string, body: string) => ({ id, body, user: { login }, created_at: at, updated_at: at })
    stubGh(h, { 'issues/7': { ...issue(7, { title: 'Fix the margin' }), pull_request: { url: 'x' } }, 'pulls/7': openPull(7),
      'issues/7/comments': [comment(1, 'agent-bot', '2026-09-01T01:00:00Z', 'mine'), comment(2, 'a', '2026-08-01T00:00:00Z', 'old'),
        comment(3, 'b', '2026-09-01T02:00:00Z', 'new')] })
    await pollThreads(h.ctx, h.config)
    expect(h.receive).toHaveBeenCalledTimes(1)
    expect(h.receive.mock.calls[0]![0]).toMatchObject({ actor: { id: 'b' }, text: 'new', threads: [{ source: 'github', id: '7' }] })
    expect(h.store.get('github-cursor:7')).toBeDefined()
    // A Thread whose title the Source had not read yet is named by its number and title, with its number as a fact.
    expect(h.store.threads.get('github:7')!.meta).toMatchObject({ title: 'Fix the margin', label: '#7 Fix the margin', facts: { number: { value: '#7' } } })
  })
  it('takes in a review decision without a body and skips a plain review comment without one', async () => {
    const h = host()
    h.store.threads.save({ key: 'github:7', ref: { source: 'github', id: '7' }, createdAt: '2026-09-01T00:00:00Z',
      lastAt: new Date().toISOString(), subscriptions: ['t'], correlated: [], pending: [], meta: { number: 7, isPr: true, title: 'Fix the margin' } })
    stubGh(h, { 'pulls/7': openPull(7), 'pulls/7/reviews': [
      { id: 4, state: 'APPROVED', commit_id: 'abc123', user: { login: 'carol', type: 'User' }, submitted_at: '2026-09-02T00:00:00Z' },
      { id: 5, state: 'COMMENTED', commit_id: 'abc123', body: '', user: { login: 'dave', type: 'User' }, submitted_at: '2026-09-02T00:01:00Z' },
    ] })
    await pollThreads(h.ctx, h.config)
    expect(h.receive).toHaveBeenCalledTimes(1)
    expect(h.receive.mock.calls[0]![0]).toMatchObject({ actor: { id: 'carol' }, text: 'APPROVED review of commit abc123', meta: { kind: 'review' } })
  })
  it('reads each PR once per round and takes its end, auto-merge and CI from that read', async () => {
    const h = host()
    h.store.tickets.save({ ...openTicket('t9'), ...pulled(9) })
    h.store.threads.save({ key: 'github:9', ref: { source: 'github', id: '9' }, createdAt: '', lastAt: new Date().toISOString(),
      subscriptions: ['t9'], correlated: [], pending: [], meta: { number: 9, isPr: true, title: 'Fix' } })
    const pr = { number: 9, title: 'Fix', state: 'open', auto_merge: { merge_method: 'merge' } as unknown,
      html_url: 'https://github.com/acme/widgets/pull/9', user: { login: 'agent-bot' },
      head: { sha: 'abc', ref: 'agent/nine', repo: { full_name: 'acme/widgets' } } }
    const checks = { check_runs: [{ name: 'test', status: 'in_progress', conclusion: null }] }
    const routes: Record<string, unknown> = { notifications: [notification(9, 'pulls')], 'pulls/9': pr, 'commits/abc/check-runs': checks }
    const reads = stubGh(h, routes)
    await pollRound(h.ctx, h.config)
    // The notification, the ticket's PR and the subscribed Thread share one read of the PR.
    expect(reads.filter(path => path === 'pulls/9')).toHaveLength(1)
    const facts = () => h.store.threads.get('github:9')!.meta.facts as Record<string, unknown>
    expect(facts()).toMatchObject({ autoMerge: { label: { zh: '自动合并', en: 'Auto-merge' } }, ci: { value: '1' } })
    routes['pulls/9'] = { ...pr, auto_merge: null }
    routes['commits/abc/check-runs'] = { check_runs: [{ name: 'test', status: 'completed', conclusion: 'failure' }] }
    await pollRound(h.ctx, h.config)
    expect(facts()).not.toHaveProperty('autoMerge')
    // Only a change after the first look is a Trigger.
    expect(h.receive.mock.calls.map(([trigger]) => trigger.meta)).toEqual([expect.objectContaining({ ci: true, revision: 1 })])
    routes['pulls/9'] = { ...pr, state: 'closed', merged: true, merged_at: '2026-09-09T00:00:00Z' }
    await pollRound(h.ctx, h.config)
    expect(h.store.tickets.get('t9')).toMatchObject({ ended: { outcome: 'merged' } })
  })
  it('reads each notified Issue alone and reads a failed one again next round, from where it was', async () => {
    const h = host()
    h.store.set('github-since', '2026-09-08T00:00:00.000Z')
    h.store.threads.save({ key: 'github:12', ref: { source: 'github', id: '12' }, createdAt: '', subscriptions: [], correlated: [], pending: [], meta: {} })
    const mention = (id: number, number: number, at: string) => ({ id, body: '@agent-bot take this', user: { login: 'alice', type: 'User' },
      html_url: `https://github.com/acme/widgets/issues/${number}#issuecomment-${id}`, created_at: at, updated_at: at })
    const routes: Record<string, unknown> = { notifications: [notification(12), notification(13)], 'issues/12': refused(502, 'Bad Gateway'),
      'issues/13': issue(13, { created_at: '2026-08-01T00:00:00Z' }), 'issues/13/comments': [mention(1, 13, '2026-09-08T01:00:00Z')] }
    stubGh(h, routes)
    // A read that failed for another reason than a missing Issue fails the round once every step ran.
    await expect(pollRound(h.ctx, h.config)).rejects.toThrow('#12: Error: gh: Bad Gateway (HTTP 502)')
    expect(h.receive.mock.calls.map(([trigger]) => trigger.meta.number)).toEqual([13])
    // The cursor moved together with the Issue it does not cover yet.
    expect(Date.parse(h.store.get<string>('github-since')!)).toBeGreaterThan(Date.parse('2026-09-08T00:00:00.000Z'))
    expect(h.store.get('github-retry')).toEqual({ 12: { since: '2026-09-08T00:00:00.000Z', pr: false, attempts: 1, failedAt: expect.any(String) } })
    expect(h.store.threads.get('github:12')!.meta.pollError).toContain('Bad Gateway')
    Object.assign(routes, { notifications: [], 'issues/12': issue(12, { created_at: '2026-08-01T00:00:00Z' }),
      'issues/12/comments': [mention(2, 12, '2026-09-08T02:00:00Z')] })
    await pollRound(h.ctx, h.config)
    expect(h.receive.mock.calls.map(([trigger]) => trigger.meta.number)).toEqual([13, 12])
    expect(h.store.get('github-retry')).toEqual({})
    expect(h.store.threads.get('github:12')!.meta).not.toHaveProperty('pollError')
    // Reading the same notifications again is a no-op: a Trigger's id is its message, so a replay stores nothing new.
    const received = h.receive.mock.calls.length
    stubGh(h, { notifications: [notification(12), notification(13)], 'issues/12': issue(12, { created_at: '2026-08-01T00:00:00Z' }),
      'issues/13': issue(13, { created_at: '2026-08-01T00:00:00Z' }), 'issues/12/comments': [mention(2, 12, '2026-09-08T02:00:00Z')],
      'issues/13/comments': [mention(1, 13, '2026-09-08T01:00:00Z')] })
    h.store.set('github-since', '2026-09-08T00:00:00.000Z')
    h.store.set('github-cursor:12', '2026-09-08T00:00:00.000Z')
    h.store.set('github-cursor:13', '2026-09-08T00:00:00.000Z')
    await pollRound(h.ctx, h.config)
    const results = await Promise.all(h.receive.mock.results.slice(received).map(result => result.value))
    expect(results.length).toBe(2)
    expect(results.every(result => result === 'duplicate')).toBe(true)
  })
  it('drops an Issue GitHub reports as deleted after recording it, and reads one it answers 404 for again', async () => {
    const h = host()
    h.store.set('github-since', '2026-09-08T00:00:00.000Z')
    h.store.tickets.save(openTicket('t14'))
    h.store.threads.save({ key: 'github:14', ref: { source: 'github', id: '14' }, createdAt: '', lastAt: new Date().toISOString(),
      subscriptions: ['t14'], correlated: [], pending: [], meta: { number: 14, isPr: false, title: 'Gone' } })
    const deleted = refused(410, 'This issue was deleted')
    stubGh(h, { notifications: [notification(14), notification(15)], 'issues/14': deleted, 'issues/15': deleted })
    await pollRound(h.ctx, h.config)
    expect(h.store.get('github-retry')).toEqual({})
    // Dropping a read moves no read position.
    expect(h.store.get('github-cursor:14')).toBeUndefined()
    expect(h.store.threads.get('github:14')!.meta.pollError).toContain('deleted')
    // Without a Thread to keep it, the Source's health names it.
    expect(h.board.all.github).toMatchObject({ state: 'ready', detail: '2 notifications; next poll ≥ 60s; deleted on GitHub: #14, #15' })
    // GitHub also answers 404 for a private repository the account lost access to: that is a failure read again.
    stubGh(h, { notifications: [notification(16)] })
    await expect(pollRound(h.ctx, h.config)).rejects.toThrow('#16: Error: gh: Not Found (HTTP 404)')
    expect(h.store.get('github-retry')).toEqual({ 16: expect.objectContaining({ pr: false }) })
  })
  it('polls the PRs of open tickets and subscribed Threads although the notifications fail, and then fails the round', async () => {
    const h = host()
    h.store.set('github-since', '2026-09-08T00:00:00.000Z')
    h.store.threads.save({ key: 'github:7', ref: { source: 'github', id: '7' }, createdAt: '2026-09-01T00:00:00Z',
      lastAt: new Date().toISOString(), subscriptions: ['t'], correlated: [], pending: [], meta: { number: 7, isPr: false, title: 'Login fails' } })
    stubGh(h, { notifications: refused(503, 'Service Unavailable'), 'issues/7/comments': [{ id: 3, body: 'still broken',
      user: { login: 'b', type: 'User' }, created_at: '2026-09-02T00:00:00Z', updated_at: '2026-09-02T00:00:00Z' }] })
    await expect(pollRound(h.ctx, h.config)).rejects.toThrow('HTTP 503')
    expect(h.receive).toHaveBeenCalledWith(expect.objectContaining({ text: 'still broken' }))
    expect(h.store.get('github-since')).toBe('2026-09-08T00:00:00.000Z')
  })
})
