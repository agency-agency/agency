// Derived from mecattaf/dsh-superagent-prototype@27e244b (MIT), tests/sources.spec.ts
// Changed: the GitHub polling and notification cases (lines 480-941 and 1021-1026) on the floor fixture with the gh command stubbed; the Source's switches are the plugin row's; the setup gate, the unclaimed-Issue Source and the admission strength of a mention (the core's) left out; cases added for a Source with no repository, for the gh calls no switch makes, and for the repository pattern.
// What the GitHub Source polls and what it reports: cursors, retries, 404 and 410, health, notifications, and nothing broad.
import { afterEach, describe, expect, it, vi } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import { key, type Thread } from '@factory-floor/core'
import { Commands } from '../../src/infra/commands.ts'
import * as github from '../../src/sources/github.ts'
import { Config, pollFailure, pollRound, pollThreads } from '../../src/sources/github.ts'
import { commentTrigger, githubChannel, issueTrigger, type GithubComment, type GithubIssue } from '../../src/sources/github-trigger.ts'
import { floorHost, newDirectory } from '../fixture.ts'
import { AGENT, bare, githubHost, notification, openPull, openTicket, pulled, refused, stubGh, type GithubHost } from './github-host.ts'
import { rmSync } from 'node:fs'

const hosts: GithubHost[] = []
afterEach(async () => { vi.restoreAllMocks(); vi.useRealTimers(); for (const h of hosts.splice(0)) await h.stop() })
function host(config: Partial<github.GithubConfig> = {}) { const h = githubHost(config); hosts.push(h); return h }
/** An Issue as GitHub returns it, opened by alice. */
const issue = (number: number, fields: Partial<GithubIssue> = {}): GithubIssue => ({ id: 1000 + number, number, title: 'Login fails',
  body: 'details', state: 'open', created_at: '2026-09-09T00:00:00Z', html_url: `https://github.com/acme/widgets/issues/${number}`,
  user: { login: 'alice', type: 'User' }, ...fields })
/** A subscribed Thread of the Source that `ticket` follows; `lastAt` now, so it is within the polling horizon. */
const subscribed = (h: GithubHost, id: string, meta: Record<string, unknown> = {}, ticket = 'ticket') => h.store.threads.save({
  key: `github:${id}`, ref: { source: 'github', id }, createdAt: new Date().toISOString(), lastAt: new Date().toISOString(),
  subscriptions: [ticket], correlated: [], pending: [], meta })
/** What a stubbed command answers when a spec expects none to run: a regression fails here instead of starting gh. */
const NO_GH = new Error('a spec ran gh')

describe('the plugin', () => {
  it('exports name, inject, Config and apply, and no default', () => {
    expect(github).not.toHaveProperty('default')
    expect([github.name, github.inject]).toEqual(['source-github', ['orchestrator']])
    expect(typeof github.apply).toBe('function')
    expect(Config({})).toMatchObject({ repository: '', cli: 'gh', observeIssues: false, observePulls: false, observeComments: false, observeCi: false })
    expect(Config({ repository: 'acme/widgets.js' }).repository).toBe('acme/widgets.js')
  })
  it('refuses a repository that is not owner/name, so no API path leaves `repos/<owner>/<name>`', () => {
    for (const repository of ['not a repository', 'acme', '../..', 'acme/..', 'acme/.', './x', 'ac.me/widgets', 'acme/widgets/issues']) {
      expect(() => Config({ repository }), repository).toThrow()
    }
  })
  /** The plugin on a Cordis context whose `orchestrator` is a floor host; returns the host and a stop. */
  async function plugged(config: Record<string, unknown>, options: { settings?: unknown; ready?: Promise<void> } = {}) {
    const directory = newDirectory()
    const h = floorHost(directory, { ...options.settings === undefined ? {} : { settings: options.settings },
      ...options.ready ? { ready: options.ready } : {} })
    const ctx = new Context()
    // The Source's context reads `ready` from the floor host's own deps, as the composition's does.
    ctx.plugin({ name: 'orchestrator-stand-in', apply: (child: Context) => { child.provide('orchestrator', { ...h }) } })
    const fiber = ctx.plugin(github, config)
    await fiber
    return { h, stop: async () => { await fiber.dispose(); await h.stop(); rmSync(directory, { recursive: true, force: true }) } }
  }
  it('registers its kind while plugged in, stays off without a repository, and runs no gh command', async () => {
    const run = vi.spyOn(Commands.prototype, 'run').mockRejectedValue(NO_GH)
    const p = await plugged({})
    expect(p.h.sources.kind('github')).toBeDefined()
    await vi.waitFor(() => expect(p.h.board.all.github).toMatchObject({ state: 'paused', detail: 'No repository is configured' }))
    expect(run).not.toHaveBeenCalled()
    await p.stop()
    expect(p.h.sources.kind('github')).toBeUndefined()
  })
  it('offers a report\'s pull-request claim through the plugged-in kind only while a repository is named', async () => {
    vi.spyOn(Commands.prototype, 'run').mockImplementation(async (_program, args) => {
      if (args[1] === 'user') return JSON.stringify({ login: AGENT })
      if (args[1] === 'repos/acme/widgets/pulls/7') return JSON.stringify(openPull(7))
      throw NO_GH
    })
    const off = await plugged({})
    expect(off.h.sources.claim()).toBeUndefined()
    await off.stop()
    const on = await plugged({ repository: 'acme/widgets' })
    const check = await on.h.sources.claim()!(7)
    // The check reads the floor's Tickets through the plugin's own Source context.
    expect(check('no-such-ticket')).toBe('Ticket ended because its PR was closed')
    await on.stop()
  })
  it('reports Off while its instance is switched off, and runs no gh command', async () => {
    const run = vi.spyOn(Commands.prototype, 'run').mockRejectedValue(NO_GH)
    const p = await plugged({ repository: 'acme/widgets' }, { settings: { sources: { github: { enabled: false, config: {} } } } })
    await vi.waitFor(() => expect(p.h.board.all.github).toMatchObject({ state: 'paused', code: 'sourceOff' }))
    expect(run).not.toHaveBeenCalled()
    await p.stop()
  })
  it('reports an error only after as many failed polls in a row as it is configured for', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    // Rounds fail, succeed, fail, fail: only the last two in a row make the error. A round reads through a Commands of its own.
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
  it('reports a failure that escapes the polling loop as its health instead of an unhandled rejection', async () => {
    vi.spyOn(Commands.prototype, 'run').mockRejectedValue(NO_GH)
    const ready = Promise.reject(new Error('lock held'))
    // Handled here too, so the rejection is not reported as unhandled before the plugin awaits it.
    ready.catch(() => {})
    const p = await plugged({ repository: 'acme/widgets' }, { ready })
    await vi.waitFor(() => expect(p.h.board.all.github).toMatchObject({ state: 'error', detail: expect.stringContaining('lock held') }))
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
  it('polls a subscribed Thread for two weeks after the Ticket that follows it ended', async () => {
    const h = host()
    const day = 24 * 3600_000
    h.store.threads.save({ key: 'github:7', ref: { source: 'github', id: '7' }, createdAt: '2026-09-01T00:00:00Z',
      lastAt: new Date(Date.now() - 30 * day).toISOString(), subscriptions: ['t1'], correlated: [], pending: [],
      meta: { number: 7, isPr: false, title: 'Login fails' } })
    const ended = (ago: number) => h.store.tickets.save({ ...openTicket('t1'),
      ended: { at: new Date(Date.now() - ago).toISOString(), by: 'executor', reason: 'merged', outcome: 'merged' } })
    const reads = stubGh(h, {})
    ended(3 * day)
    await pollThreads(h.ctx, h.config)
    expect(bare(reads)).toEqual(['issues/7/comments'])
    ended(15 * day)
    await pollThreads(h.ctx, h.config)
    expect(bare(reads)).toEqual(['issues/7/comments'])
  })
  it('polls a subscribed Thread while a live ticket follows it or its last Trigger is under two weeks old', async () => {
    const h = host()
    const day = 24 * 3600_000
    const thread = (lastAt: number, subscriptions = ['t']) => h.store.threads.save({ key: 'github:7', ref: { source: 'github', id: '7' },
      createdAt: '2026-09-01T00:00:00Z', lastAt: new Date(Date.now() - lastAt).toISOString(),
      subscriptions, correlated: [], pending: [], meta: { number: 7, isPr: false, title: 'Login fails' } })
    const reads = stubGh(h, {})
    thread(15 * day)
    await pollThreads(h.ctx, h.config)
    expect(reads).toEqual([])
    thread(13 * day)
    await pollThreads(h.ctx, h.config)
    expect(bare(reads)).toEqual(['issues/7/comments'])
    // A live ticket keeps a quiet Thread polled.
    h.store.tickets.save(openTicket('t9'))
    thread(15 * day, ['t9'])
    await pollThreads(h.ctx, h.config)
    expect(bare(reads)).toEqual(['issues/7/comments', 'issues/7/comments'])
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
  it('skips and counts a notification or comment it cannot read, and names the count in the health', async () => {
    const h = host()
    h.store.set('github-since', '2026-09-08T00:00:00.000Z')
    const comment = { id: 3, body: '@agent-bot please fix', user: { login: 'alice', type: 'User' },
      html_url: 'https://github.com/acme/widgets/issues/12#issuecomment-3', created_at: '2026-09-09T00:00:00Z', updated_at: '2026-09-09T00:00:00Z' }
    stubGh(h, { notifications: [notification(12), { id: 'n-odd', subject: {} }], 'issues/12': issue(12, { created_at: '2026-08-01T00:00:00Z' }),
      'issues/12/comments': [comment, { body: 'no id' }] })
    await pollRound(h.ctx, h.config)
    expect(h.receive.mock.calls.map(([trigger]) => trigger.text)).toEqual(['@agent-bot please fix'])
    expect(h.board.all.github).toMatchObject({ state: 'ready', detail: '1 notifications; next poll ≥ 60s; 2 unreadable items skipped' })
  })
  it('reads every page of the notifications when GitHub says there are more, and waits as long as GitHub asks', async () => {
    const h = host()
    h.store.set('github-since', '2026-09-08T00:00:00.000Z')
    const calls: string[][] = []
    vi.spyOn(h.ctx.commands, 'run').mockImplementation(async (_program, args) => {
      if (args[1] === 'user') return JSON.stringify({ login: AGENT })
      calls.push(args)
      const path = args[1]!.replace(/^repos\/acme\/widgets\//, '').split('?')[0]!
      if (path === 'notifications' && args.includes('--include')) {
        return 'HTTP/2.0 200 OK\r\nLink: <https://api.github.com/notifications?page=2>; rel="next"\r\nX-Poll-Interval: 120\r\n\r\n[]'
      }
      if (path === 'notifications') return JSON.stringify([[notification(12)], [notification(13)]])
      if (/^issues\/\d+$/.test(path)) return JSON.stringify(issue(Number(path.split('/')[1]), { created_at: '2026-08-01T00:00:00Z' }))
      return JSON.stringify(args.includes('--slurp') ? [[]] : [])
    })
    expect(await pollRound(h.ctx, h.config)).toBe(120)
    const notifications = calls.filter(args => args[1]!.includes('/notifications'))
    expect(notifications.map(args => args.includes('--paginate'))).toEqual([false, true])
    const paths = calls.map(args => args[1]!.split('?')[0])
    expect(paths).toEqual(expect.arrayContaining(['repos/acme/widgets/issues/12', 'repos/acme/widgets/issues/13']))
    expect(h.board.all.github).toMatchObject({ state: 'ready', detail: '2 notifications; next poll ≥ 120s' })
  })
  it('drops a notified Issue whose reads fail for a day, so the Source leaves the error, and keeps its read position', async () => {
    const h = host()
    h.store.set('github-since', '2026-09-08T00:00:00.000Z')
    h.store.threads.save({ key: 'github:16', ref: { source: 'github', id: '16' }, createdAt: '', subscriptions: [], correlated: [], pending: [],
      meta: {} })
    h.store.set('github-cursor:16', '2026-09-01T00:00:00.000Z')
    stubGh(h, { notifications: [notification(16)] })
    await expect(pollRound(h.ctx, h.config)).rejects.toThrow('#16: Error: gh: Not Found (HTTP 404)')
    const first = h.store.get<Record<string, { failedAt: string; attempts: number }>>('github-retry')![16]!
    expect(first).toMatchObject({ attempts: 1, failedAt: expect.any(String) })
    // However many reads failed, a day of failures has not passed: the read is retried, and the round still fails.
    h.store.set('github-retry', { 16: { ...first, attempts: 99 } })
    stubGh(h, { notifications: [] })
    await expect(pollRound(h.ctx, h.config)).rejects.toThrow('#16')
    // A day after the first failed read, it is dropped: its Thread keeps the error, the health names it, and the round does not
    // fail. Its read position stays, so a later read takes in what the failed reads missed.
    h.store.set('github-retry', { 16: { ...first, failedAt: new Date(Date.now() - 25 * 3600_000).toISOString() } })
    await pollRound(h.ctx, h.config)
    expect(h.store.get('github-retry')).toEqual({})
    expect(h.store.get('github-cursor:16')).toBe('2026-09-01T00:00:00.000Z')
    expect(h.store.threads.get('github:16')?.meta.pollError).toContain('Not Found')
    expect(h.board.all.github).toMatchObject({ state: 'ready',
      detail: '0 notifications; next poll ≥ 60s; dropped after their reads kept failing: #16' })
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
  it('takes in the description of a notified PR someone opened since the cursor, as a new PR\'s stream does', async () => {
    const h = host()
    h.store.set('github-since', '2026-09-08T00:00:00.000Z')
    const pr = { ...openPull(9), body: '@agent-bot please review', created_at: '2026-09-09T00:00:00Z' }
    stubGh(h, { notifications: [notification(9, 'pulls')], 'pulls/9': pr })
    await pollRound(h.ctx, h.config)
    const opened = h.receive.mock.calls.map(([trigger]) => trigger).filter(trigger => trigger.meta.kind === 'pull')
    const id = issueTrigger({ ...pr, id: 9 } as GithubIssue, AGENT).id
    expect(opened).toEqual([expect.objectContaining({ id, addressed: 'mention', actor: { source: 'github', id: 'carol' },
      meta: expect.objectContaining({ number: 9, isPr: true, prAuthor: 'carol' }) })])
    // The agent's own PR, and one opened before the cursor, bring no description.
    h.receive.mockClear()
    h.store.set('github-since', '2026-09-08T00:00:00.000Z')
    stubGh(h, { notifications: [notification(9, 'pulls')], 'pulls/9': { ...pr, user: { login: AGENT } } })
    await pollRound(h.ctx, h.config)
    h.store.set('github-since', '2026-09-10T00:00:00.000Z')
    stubGh(h, { notifications: [{ ...notification(9, 'pulls'), updated_at: '2026-09-11T00:00:00Z' }], 'pulls/9': pr })
    await pollRound(h.ctx, h.config)
    expect(h.receive.mock.calls.filter(([trigger]) => trigger.meta.kind === 'pull')).toEqual([])
  })
  it('reads a subscribed default-branch CI Thread as no Issue, and keeps no poll error on it', async () => {
    const h = host()
    h.store.tickets.save(openTicket('ticket'))
    subscribed(h, 'ci:main')
    const reads = stubGh(h, {})
    await pollThreads(h.ctx, h.config)
    expect(reads).toEqual([])
    expect(h.store.threads.get('github:ci:main')!.meta).not.toHaveProperty('pollError')
  })
  it('drops an Issue or a ticket\'s PR that GitHub answers 410 for, and keeps a failed PR read on its Thread', async () => {
    const h = host()
    h.store.set('github-since', '2026-09-08T00:00:00.000Z')
    h.store.tickets.save({ ...openTicket('ticket'), follows: [{ thread: 'github:7', own: true }, { thread: 'github:8', own: true }] })
    subscribed(h, '5', { number: 5, isPr: false, title: 'Gone' })
    // The PRs' Threads, which nothing subscribes to, so only the ticket's PR reads reach them.
    for (const number of [7, 8]) {
      h.store.threads.save({ key: `github:${number}`, ref: { source: 'github', id: String(number) }, createdAt: '', subscriptions: [],
        correlated: [], pending: [], meta: {} })
    }
    // Every PR read but #8's succeeds or is dropped; #8 fails like a network error.
    stubGh(h, { notifications: [], 'issues/5/comments': refused(410, 'Gone'), 'pulls/7': refused(410, 'Gone'),
      'pulls/8': refused(502, 'Bad Gateway') })
    await expect(pollRound(h.ctx, h.config)).rejects.toThrow(/#8: .*502/)
    expect(h.store.threads.get('github:8')!.meta.pollError).toContain('502')
    expect(h.store.threads.get('github:7')!.meta.pollError).toContain('410')
    // With every failure a 410, the round succeeds and names what GitHub deleted; the ticket follows its PRs still.
    stubGh(h, { notifications: [], 'issues/5/comments': refused(410, 'Gone'), 'pulls/7': refused(410, 'Gone'), 'pulls/8': refused(410, 'Gone') })
    await pollRound(h.ctx, h.config)
    expect(h.board.all.github).toMatchObject({ state: 'ready', detail: expect.stringContaining('deleted on GitHub: #5, #7, #8') })
    expect(h.store.tickets.get('ticket')).not.toHaveProperty('ended')
  })
})

describe('notifications', () => {
  /** GitHub as `pollRound` reads it after `since`: one notification per Issue, the Issues, and their conversation comments by number. */
  function notify(h: GithubHost, issues: GithubIssue[], comments: Record<number, GithubComment[]> = {}, since = '2026-09-08T00:00:00.000Z') {
    h.store.set('github-since', since)
    // A notification is as new as the latest change it reports: the Issue or its newest comment.
    const updated = (item: GithubIssue) => [item.updated_at ?? item.created_at,
      ...(comments[item.number] ?? []).map(comment => comment.updated_at ?? '')].sort().at(-1)!
    const notifications = issues.map(item => ({ id: `n${item.number}`, updated_at: updated(item), reason: 'mention',
      repository: { full_name: 'acme/widgets' },
      subject: { url: `https://api.github.com/repos/acme/widgets/issues/${item.number}`, type: 'Issue', title: item.title } }))
    // An Issue that is a PR also answers as the PR.
    const routes: Record<string, unknown> = { notifications, ...Object.fromEntries(issues.flatMap(item => [[`issues/${item.number}`, item],
      [`pulls/${item.number}`, openPull(item.number)], [`issues/${item.number}/comments`, comments[item.number] ?? []]])) }
    return { routes, reads: stubGh(h, routes) }
  }
  it('takes in a new Issue from its notification as a Trigger with its body, addressed to the agent when the body mentions it', async () => {
    const h = host()
    // A pull request reported at its Issue address, and an Issue the agent opened itself, add nothing.
    const agents = { user: { login: AGENT, type: 'User' } }
    notify(h, [issue(12, { body: '@agent-bot please fix the login' }), issue(13, { pull_request: { url: 'x' } }), issue(14, agents)])
    await pollRound(h.ctx, h.config)
    expect(h.receive).toHaveBeenCalledOnce()
    const url = 'https://github.com/acme/widgets/issues/12'
    // Whether the mention is an explicit request is the core's admission, from the Policy's list; the Source only marks it addressed.
    expect(h.receive.mock.calls[0]![0]).toEqual({ id: key('github-issue', '12'), source: 'github', threads: [{ source: 'github', id: '12' }],
      actor: { source: 'github', id: 'alice' }, human: true, at: '2026-09-09T00:00:00Z',
      text: 'Login fails\n\n@agent-bot please fix the login', addressed: 'mention', channel: githubChannel(12, url), url,
      meta: { number: 12, isPr: false, kind: 'issue' } })
    expect(h.store.threads.get('github:12')!.meta).toMatchObject({ title: 'Login fails', label: '#12 Login fails' })
  })
  it('takes in a comment on an earlier Issue from its notification, without the Issue body', async () => {
    const h = host()
    const url = 'https://github.com/acme/widgets/issues/12'
    const comment: GithubComment = { id: 5, body: '@agent-bot can you take this?', user: { login: 'alice', type: 'User' },
      html_url: `${url}#issuecomment-5`, created_at: '2026-09-09T00:00:00Z', updated_at: '2026-09-09T00:00:00Z' }
    const { reads } = notify(h, [issue(12, { created_at: '2026-08-01T00:00:00Z' })], { 12: [comment] })
    await pollRound(h.ctx, h.config)
    expect(h.receive.mock.calls.map(([trigger]) => trigger)).toEqual([commentTrigger(comment, { number: 12, isPr: false, url }, 'conversation', AGENT)])
    // An Issue has only its conversation; the comments are read since the notification cursor.
    const since = encodeURIComponent('2026-09-08T00:00:00.000Z')
    expect(reads.filter(path => path.includes('/comments'))).toEqual([`issues/12/comments?per_page=100&since=${since}`])
  })
  it('keeps one body Trigger for an Issue that a later poll reads again', async () => {
    const h = host()
    // Opened just before the poll, the Issue is still after the cursor the next poll reads from.
    notify(h, [issue(12, { created_at: new Date(Date.now() - 1000).toISOString() })], {}, new Date(Date.now() - 60_000).toISOString())
    await pollRound(h.ctx, h.config)
    await pollRound(h.ctx, h.config)
    expect(h.receive).toHaveBeenCalledTimes(2)
    expect(await h.receive.mock.results[1]!.value).toBe('duplicate')
    expect(h.store.read.threadTriggers('github:12', 10).map(trigger => trigger.id)).toEqual([key('github-issue', '12')])
  })
  it('takes in an Issue without a mention as a Trigger that is not addressed, and a bot\'s Issue as automated', async () => {
    const h = host()
    notify(h, [issue(12, { body: 'Login fails on Safari' }), issue(15, { user: { login: 'dependabot[bot]', type: 'Bot' } })])
    await pollRound(h.ctx, h.config)
    const taken = (number: number) => h.receive.mock.calls.map(([trigger]) => trigger).find(trigger => trigger.meta.number === number)
    const [plain, bot] = [taken(12), taken(15)]
    expect(plain).toMatchObject({ id: key('github-issue', '12'), human: true })
    expect(plain).not.toHaveProperty('addressed')
    expect(bot).toMatchObject({ id: key('github-issue', '15'), human: false })
    // The Issue's own read position moves past what this round read.
    expect(Date.parse(h.store.get<string>('github-cursor:12')!)).toBeGreaterThan(Date.parse('2026-09-08T00:00:00.000Z'))
  })
  it('takes in an Issue body only when the Issue was opened since the cursor, not when an edit or a comment changed it', async () => {
    const h = host()
    // Whoever edits the body, its author would be the actor, so a mention added by an edit is not read.
    notify(h, [issue(12, { created_at: '2026-08-01T00:00:00Z', updated_at: '2026-09-09T00:00:00Z', body: 'Login fails. @agent-bot can you look?' })])
    await pollRound(h.ctx, h.config)
    expect(h.receive).not.toHaveBeenCalled()
  })
  it('reads a PR that a notification names by its Issue address as the PR', async () => {
    const h = host()
    h.store.set('github-since', '2026-09-08T00:00:00.000Z')
    const review = { id: 4, state: 'APPROVED', commit_id: 'abc', user: { login: 'carol', type: 'User' }, submitted_at: '2026-09-09T00:00:00Z' }
    const reads = stubGh(h, { notifications: [notification(9)], 'issues/9': { ...issue(9), pull_request: { url: 'x' } },
      'pulls/9/reviews': [review],
      'pulls/9': { title: 'Fix', state: 'open', html_url: 'https://github.com/acme/widgets/pull/9', user: { login: 'carol' },
        head: { sha: 'abc', ref: 'fix', repo: null } } })
    await pollRound(h.ctx, h.config)
    expect(bare(reads)).toEqual(['notifications', 'issues/9', 'pulls/9', 'issues/9/comments', 'pulls/9/comments', 'pulls/9/reviews'])
    expect(h.receive.mock.calls.map(([trigger]) => trigger)).toEqual([expect.objectContaining({ text: 'APPROVED review of commit abc',
      meta: expect.objectContaining({ isPr: true }) })])
  })
  it('moves no read position when the Source is turned off during a read', async () => {
    const h = host()
    const comment: GithubComment = { id: 5, body: 'more', user: { login: 'alice', type: 'User' }, created_at: '2026-09-09T00:00:00Z',
      updated_at: '2026-09-09T00:00:00Z' }
    const { routes } = notify(h, [issue(12, { created_at: '2026-08-01T00:00:00Z' })], { 12: [comment] })
    routes['issues/12/comments'] = () => {
      h.store.saveSettings({ ...h.store.settings(), sources: { ...h.store.settings().sources, github: { enabled: false, config: {} } } })
      return [comment]
    }
    await pollRound(h.ctx, h.config)
    expect(h.receive).not.toHaveBeenCalled()
    expect(h.store.get('github-cursor:12')).toBeUndefined()
    expect(h.store.get('github-since')).toBe('2026-09-08T00:00:00.000Z')
  })
})
