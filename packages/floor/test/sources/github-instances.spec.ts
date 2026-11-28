// Several configured copies of the GitHub Source: each follows its own repository, with its own keys, health line, Threads and Triggers.
// The gh command is stubbed at `Commands.run`, answering by repository, so nothing reaches the network.
import { rmSync } from 'node:fs'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import { key, type Ticket } from '@factory-floor/core'
import { githubKeys, KV } from '@factory-floor/store'
import { Commands } from '../../src/infra/commands.ts'
import * as github from '../../src/sources/github.ts'
import { Config, githubKind, idOf, pollRound, pollTicketPulls, type GithubConfig } from '../../src/sources/github.ts'
import { claimPull } from '../../src/sources/github-pull.ts'
import { commentTrigger, issueTrigger } from '../../src/sources/github-trigger.ts'
import type { SourceKind } from '../../src/sources/kind.ts'
import { ALICE, floorHost, message, newDirectory, type FloorHost } from '../fixture.ts'
import { toolsHost, workerOf } from '../tools-host.ts'
import { agentsPull, AGENT, endedPull, execution, openPull, openTicket, refused } from './github-host.ts'

const hosts: FloorHost[] = []
afterEach(async () => { vi.restoreAllMocks(); for (const h of hosts.splice(0)) await h.stop() })

const WIDGETS = 'acme/widgets'
const DOCS = 'acme/docs'
const signal = new AbortController().signal

/** A floor host with the GitHub Source registered once per configuration, each with the context its plugin would hold. */
function floor(...rows: Partial<GithubConfig>[]) {
  const h = floorHost(newDirectory())
  hosts.push(h)
  const copies = rows.map(row => {
    const config = Config(row)
    const kind: SourceKind<Record<string, never>> = githubKind(config, () => ctx)
    h.sources.register(kind)
    const ctx = h.context(kind)
    return { config, kind, ctx, id: idOf(config) }
  })
  return { h, copies }
}
/**
 * gh, answered by the repository its path names: `routes` maps `owner/name/path` to an answer; a path with no route is a 404,
 * and every notification list is empty. Returns the paths read, as `owner/name/path`, in order.
 */
function stubGh(routes: Record<string, unknown>): string[] {
  const reads: string[] = []
  vi.spyOn(Commands.prototype, 'run').mockImplementation(async (_program, args) => {
    if (args[1] === 'user') return JSON.stringify({ login: AGENT })
    const path = args[1]!.replace(/^repos\//, '')
    reads.push(path.split('?')[0]!)
    if (args.includes('--include')) return 'HTTP/2.0 200 OK\r\n\r\n[]'
    const route = routes[path.split('?')[0]!]
    if (route === undefined) throw refused(404, 'Not Found')
    return JSON.stringify(args.includes('--slurp') ? [route] : route)
  })
  return reads
}
const ticket = (id: string, name: string): Ticket => ({ ...openTicket(id), assignments: [{ id: `${id}-a`, state: 'running', createdAt: '' }], execution: execution(name) })

describe('two copies of the Source', () => {
  it('registers each under its own ID, with its own health line and settings', () => {
    const { h, copies } = floor({ repository: WIDGETS, name: 'widgets' }, { repository: DOCS, name: 'docs' })
    expect(copies.map(copy => copy.id)).toEqual(['github.widgets', 'github.docs'])
    expect(h.sources.instances().map(item => [item.id, item.kind, item.enabled])).toEqual([
      ['github.docs', 'github', true], ['github.widgets', 'github', true]])
    expect(Object.keys(h.board.all).filter(name => name.startsWith('github'))).toEqual(['github.widgets', 'github.docs'])
    expect(h.sources.kind('github.docs')?.health).toEqual(['github.docs'])
    // Switching one off leaves the other on.
    h.store.saveSettings({ sources: { 'github.docs': { enabled: false, config: {} } } })
    expect(h.sources.instance('github.docs')?.enabled).toBe(false)
    expect(h.sources.instance('github.widgets')?.enabled).toBe(true)
    expect(copies[0]!.ctx.config('github.widgets')).toBeDefined()
    expect(copies[1]!.ctx.config('github.docs')).toBeUndefined()
  })
  it('refuses a second copy under the same ID, and frees an ID when its copy is unregistered', () => {
    const { h } = floor({ repository: WIDGETS, name: 'widgets' })
    const again = githubKind(Config({ repository: DOCS, name: 'widgets' }))
    expect(() => h.sources.register(again)).toThrow('Source github.widgets is already registered')
    const other = githubKind(Config({ repository: DOCS, name: 'docs' }))
    const unregister = h.sources.register(other)
    unregister()
    expect(h.sources.kind('github.docs')).toBeUndefined()
    expect(h.board.all['github.docs']).toBeUndefined()
    expect(h.sources.kind('github.widgets')).toBeDefined()
  })
  it('names a copy in lower-case letters, digits and hyphens only, so no ID, key or Thread is ambiguous', () => {
    for (const name of ['Docs', 'a.b', 'a:b', 'a@b', '-a', 'a-', 'a--b', 'a b']) expect(() => Config({ name }), name).toThrow()
    for (const name of ['', 'docs', 'docs-2', '2fa']) expect(Config({ name }).name).toBe(name)
  })
  it('follows one pull request each, number for number, and neither sees the other\'s', async () => {
    const { h, copies } = floor({ repository: WIDGETS, name: 'widgets' }, { repository: DOCS, name: 'docs' })
    const [widgets, docs] = copies as [typeof copies[0], typeof copies[0]]
    h.store.tickets.save(ticket('t1', 'one'))
    h.store.tickets.save(ticket('t2', 'two'))
    const account = { login: AGENT, repository: WIDGETS }
    // Pull request 7 exists in both repositories: one Ticket follows each.
    expect(claimPull(widgets.ctx, account, 't1', agentsPull(7, 'agent/one'), widgets.id)).toBeUndefined()
    expect(claimPull(docs.ctx, { ...account, repository: DOCS }, 't2', agentsPull(7, 'agent/two', DOCS), docs.id)).toBeUndefined()
    expect(h.store.tickets.get('t1')!.follows).toEqual([{ thread: 'github.widgets:7', own: true }])
    expect(h.store.tickets.get('t2')!.follows).toEqual([{ thread: 'github.docs:7', own: true }])
    expect(h.store.threads.get('github.widgets:7')?.subscriptions).toEqual(['t1'])
    expect(h.store.threads.get('github.docs:7')?.subscriptions).toEqual(['t2'])
    // The widgets one merges, the docs one stays open.
    const reads = stubGh({
      [`${WIDGETS}/pulls/7`]: endedPull(7, '2026-11-28T00:00:00Z'),
      [`${DOCS}/pulls/7`]: agentsPull(7, 'agent/two', DOCS),
      [`${DOCS}/commits/abc/check-runs`]: { check_runs: [] }, [`${DOCS}/commits/abc/statuses`]: [],
    })
    await pollTicketPulls(widgets.ctx, widgets.config)
    expect(reads.filter(path => path.startsWith(DOCS))).toEqual([])
    expect(h.store.tickets.get('t1')).toMatchObject({ ended: { by: 'executor', outcome: 'merged' } })
    expect(h.store.tickets.get('t2')!.ended).toBeUndefined()
    await pollTicketPulls(docs.ctx, docs.config)
    expect(reads.filter(path => path.startsWith(WIDGETS))).toEqual([`${WIDGETS}/pulls/7`])
    expect(reads.filter(path => path.startsWith(DOCS))).toEqual([`${DOCS}/pulls/7`, `${DOCS}/commits/abc/check-runs`, `${DOCS}/commits/abc/statuses`])
    expect(h.store.tickets.get('t2')!.ended).toBeUndefined()
    // The docs copy's CI baseline is under its own key; the widgets copy, whose pull request ended, wrote none.
    expect(h.store.keys('github-ci')).toEqual(['github-ci@docs:7'])
  })
  it('keeps each copy\'s keys, health and Threads its own while it polls', async () => {
    const { h, copies } = floor({ repository: WIDGETS, name: 'widgets' }, { repository: DOCS, name: 'docs' })
    const [widgets, docs] = copies as [typeof copies[0], typeof copies[0]]
    stubGh({})
    await pollRound(widgets.ctx, widgets.config)
    expect(h.store.keys('github-since')).toEqual(['github-since@widgets'])
    expect(h.board.all['github.widgets']).toMatchObject({ state: 'ready' })
    expect(h.board.all['github.docs']).toMatchObject({ state: 'starting' })
    await pollRound(docs.ctx, docs.config)
    expect(h.store.keys('github-since').sort()).toEqual(['github-since@docs', 'github-since@widgets'])
    expect(h.board.all['github.docs']).toMatchObject({ state: 'ready' })
    // A copy that is switched off stops at its own switch, after its notification list: none of its followed pull requests is read.
    h.store.saveSettings({ sources: { 'github.docs': { enabled: false, config: {} } } })
    h.store.tickets.save({ ...openTicket('t'), follows: [{ thread: 'github.docs:4', own: true }, { thread: 'github.widgets:4', own: true }] })
    const reads = stubGh({ [`${WIDGETS}/pulls/4`]: agentsPull(4, 'agent/t'), [`${DOCS}/pulls/4`]: agentsPull(4, 'agent/t', DOCS),
      [`${WIDGETS}/commits/abc/check-runs`]: { check_runs: [] }, [`${WIDGETS}/commits/abc/statuses`]: [] })
    await pollRound(docs.ctx, docs.config)
    expect(reads).toEqual([`${DOCS}/notifications`])
    reads.length = 0
    await pollRound(widgets.ctx, widgets.config)
    expect(reads).toContain(`${WIDGETS}/pulls/4`)
    expect(reads.some(path => path.startsWith(DOCS))).toBe(false)
  })
  it('gives the same Issue number in two repositories two Triggers, two Threads and two sources', () => {
    const issue = { number: 3, title: 'Login fails', body: 'x', created_at: '2026-11-28T00:00:00Z', html_url: 'https://github.com/acme/widgets/issues/3',
      user: { login: 'carol', type: 'User' } }
    const a = issueTrigger(issue, AGENT, 'github.widgets')
    const b = issueTrigger(issue, AGENT, 'github.docs')
    expect(a.id).not.toBe(b.id)
    expect([a.source, a.threads, a.channel?.source, a.channel?.thread]).toEqual(['github.widgets', [{ source: 'github.widgets', id: '3' }], 'github.widgets', 'github.widgets:3'])
    expect([b.source, b.threads]).toEqual(['github.docs', [{ source: 'github.docs', id: '3' }]])
    const comment = { id: 9, body: 'hi', user: { login: 'carol' }, html_url: 'https://github.com/acme/widgets/issues/3#issuecomment-9', created_at: 'x' }
    const ref = { number: 3, isPr: false }
    expect(commentTrigger(comment, ref, 'conversation', AGENT, 'github.widgets').id).not.toBe(commentTrigger(comment, ref, 'conversation', AGENT, 'github.docs').id)
    expect(commentTrigger(comment, ref, 'conversation', AGENT, 'github.docs').actor.source).toBe('github.docs')
  })
  it('gives each copy its own worker variables, filled only from a Trigger of that copy', () => {
    const { copies } = floor({ repository: WIDGETS, name: 'widgets' }, { repository: DOCS, name: 'docs-site' })
    const [widgets, docs] = copies as [typeof copies[0], typeof copies[0]]
    const keys = (copy: typeof widgets) => copy.kind.environment!.variables.map(variable => variable.key)
    expect(keys(widgets)).toEqual(['AGENCY_GITHUB_WIDGETS_REPOSITORY', 'AGENCY_GITHUB_WIDGETS_NUMBER', 'AGENCY_GITHUB_WIDGETS_PR_HEAD'])
    expect(keys(docs)).toEqual(['AGENCY_GITHUB_DOCS_SITE_REPOSITORY', 'AGENCY_GITHUB_DOCS_SITE_NUMBER', 'AGENCY_GITHUB_DOCS_SITE_PR_HEAD'])
    const trigger = { ...issueTrigger({ number: 3, title: 't', created_at: '', html_url: '', user: { login: 'c' } }, AGENT, 'github.docs-site'), meta: { number: 3, isPr: true } }
    const machine = {} as never
    expect(docs.kind.environment!.values({ machine, config: {}, trigger })).toMatchObject({ AGENCY_GITHUB_DOCS_SITE_REPOSITORY: DOCS, AGENCY_GITHUB_DOCS_SITE_NUMBER: '3',
      AGENCY_GITHUB_DOCS_SITE_PR_HEAD: 'refs/pull/3/head' })
    expect(widgets.kind.environment!.values({ machine, config: {}, trigger })).toMatchObject({ AGENCY_GITHUB_WIDGETS_REPOSITORY: WIDGETS, AGENCY_GITHUB_WIDGETS_NUMBER: '' })
  })
})

describe('the pull-request claim among several copies', () => {
  const settings = { eval: { mode: 'auto' }, policy: { sources: { test: { allowed: [ALICE] }, 'github.widgets': { allowed: [ALICE] }, 'github.docs': { allowed: [ALICE] } } } }
  /** A floor with both copies on, and one accepted Ticket on the branch `agent/shared`, from `source`'s own Trigger. */
  function start(source = 'test') {
    const f = floor({ repository: WIDGETS, name: 'widgets' }, { repository: DOCS, name: 'docs' })
    f.h.store.saveSettings(settings)
    f.h.receive(message('a', '@floor please do it', source === 'test' ? {} : { id: 'origin-a', source, threads: [{ source, id: '7' }], meta: { number: 7, isPr: true } }))
    const accepted = f.h.accept(source === 'test' ? 'test:a' : 'origin-a', { title: 'Do it', name: 'shared' })
    f.h.store.tickets.save({ ...accepted, execution: execution('shared') })
    const tools = toolsHost(f.h)
    const report = (args: Record<string, unknown>) => tools.tools.call(workerOf(f.h.store.tickets.get(accepted.id)!), 'orchestrator_report',
      { state: 'ready', summary: 'Opened the PR.', ...args }, signal)
    return { ...f, accepted, report, ticket: () => f.h.store.tickets.get(accepted.id)! }
  }
  it('lands on the copy whose repository the pull request belongs to', async () => {
    const f = start()
    const reads = stubGh({ [`${DOCS}/pulls/7`]: agentsPull(7, 'agent/shared', DOCS) })
    expect((await f.report({ pr_number: 7 })).isError).toBeUndefined()
    // Every copy that can read was asked; only the docs copy holds the pull request.
    expect(reads.filter(path => path.includes('/pulls/7')).sort()).toEqual([`${DOCS}/pulls/7`, `${WIDGETS}/pulls/7`])
    expect(f.ticket().follows).toEqual([{ thread: 'github.docs:7', own: true }])
    expect(f.h.store.threads.get('github.docs:7')?.subscriptions).toEqual([f.accepted.id])
    expect(f.h.store.threads.get('github.widgets:7')).toBeUndefined()
    expect(f.ticket().assignments.at(-1)!.report).toMatchObject({ state: 'ready' })
  })
  it('passes over a copy whose pull request of that number is another\'s, and binds through the one that is the Ticket\'s', async () => {
    const f = start()
    stubGh({ [`${WIDGETS}/pulls/7`]: { ...agentsPull(7, 'agent/shared'), user: { login: 'carol' } }, [`${DOCS}/pulls/7`]: agentsPull(7, 'agent/shared', DOCS) })
    expect((await f.report({ pr_number: 7 })).isError).toBeUndefined()
    expect(f.ticket().follows).toEqual([{ thread: 'github.docs:7', own: true }])
  })
  it('prefers the copy the Ticket came from when the number is the Ticket\'s in two', async () => {
    const f = start('github.widgets')
    stubGh({ [`${WIDGETS}/pulls/7`]: agentsPull(7, 'agent/shared'), [`${DOCS}/pulls/7`]: agentsPull(7, 'agent/shared', DOCS) })
    expect((await f.report({ pr_number: 7 })).isError).toBeUndefined()
    expect(f.ticket().follows).toEqual([{ thread: 'github.widgets:7', own: true }])
  })
  it('refuses, naming the rule, a number that is the Ticket\'s in no copy, and records nothing', async () => {
    const f = start()
    stubGh({ [`${WIDGETS}/pulls/8`]: agentsPull(8, 'agent/another'), [`${DOCS}/pulls/8`]: agentsPull(8, 'agent/another', DOCS) })
    const answer = await f.report({ pr_number: 8 })
    expect(answer.isError).toBe(true)
    expect(answer.content[0]!.text).toMatch(/PR does not belong to this ticket/)
    expect(f.ticket().follows).toBeUndefined()
    expect(f.ticket().assignments.at(-1)!.report).toBeUndefined()
  })
  it('refuses as not found a number no copy has, and as unavailable when none could be read', async () => {
    const f = start()
    const tool = toolsHost(f.h).tools.toolsFor(workerOf(f.ticket())).find(item => item.name === 'orchestrator_report')!
    const run = (error: unknown) => tool.execute(tool.schema.parse({ state: 'ready', summary: 's', pr_number: 9 }), signal).then(() => undefined, (e: unknown) => e as { kind?: string })
    stubGh({})
    expect(await run(undefined)).toMatchObject({ kind: 'not_found' })
    vi.restoreAllMocks()
    vi.spyOn(Commands.prototype, 'run').mockRejectedValue(refused(502, 'Bad Gateway'))
    expect(await run(undefined)).toMatchObject({ kind: 'unavailable' })
    expect(f.ticket().assignments.at(-1)!.report).toBeUndefined()
  })
  it('refuses as unavailable, recording nothing, when a copy could not be read and the copies read do not hold the Ticket\'s pull request', async () => {
    const f = start()
    vi.spyOn(Commands.prototype, 'run').mockImplementation(async (_program, args) => {
      if (args[1] === 'user') return JSON.stringify({ login: AGENT })
      if (args[1]!.startsWith(`repos/${DOCS}/`)) throw refused(502, 'Bad Gateway')
      return JSON.stringify({ ...agentsPull(7, 'agent/shared'), user: { login: 'carol' } })
    })
    const tool = toolsHost(f.h).tools.toolsFor(workerOf(f.ticket())).find(item => item.name === 'orchestrator_report')!
    const error = await tool.execute(tool.schema.parse({ state: 'ready', summary: 's', pr_number: 7 }), signal).then(() => undefined, (e: unknown) => e as Error & { kind?: string })
    // The pull request may be the docs copy's, so the worker is told to report again, not that it is another's.
    expect(error).toMatchObject({ kind: 'unavailable' })
    expect(error!.message).toMatch(/github\.docs.*where it was read: PR does not belong to this ticket/)
    expect(f.ticket().follows).toBeUndefined()
    expect(f.ticket().assignments.at(-1)!.report).toBeUndefined()
  })
  it('reads no more than the one copy when only one is on', async () => {
    const f = start()
    f.h.store.saveSettings({ ...settings, sources: { 'github.widgets': { enabled: false, config: {} } } })
    const reads = stubGh({ [`${DOCS}/pulls/7`]: agentsPull(7, 'agent/shared', DOCS) })
    expect((await f.report({ pr_number: 7 })).isError).toBeUndefined()
    expect(reads.filter(path => path.includes('/pulls/'))).toEqual([`${DOCS}/pulls/7`])
  })
})

describe('the one unnamed copy', () => {
  it('is as it was: the Source\'s own ID, health entry, keys, Trigger IDs and variables', () => {
    const { h, copies } = floor({ repository: WIDGETS })
    const [only] = copies as [typeof copies[0]]
    expect(only.id).toBe('github')
    expect(only.kind.id).toBeUndefined()
    expect(only.kind.health).toEqual(['github'])
    expect(only.kind.environment!.variables.map(variable => variable.key)).toEqual(['AGENCY_GITHUB_REPOSITORY', 'AGENCY_GITHUB_NUMBER', 'AGENCY_GITHUB_PR_HEAD'])
    expect(h.sources.instances().map(item => item.id)).toEqual(['github'])
    const issue = { number: 5, title: 't', body: 'b', created_at: '2026-11-28T00:00:00Z', html_url: 'https://github.com/acme/widgets/issues/5', user: { login: 'carol', type: 'User' } }
    expect(issueTrigger(issue, AGENT).id).toBe(key('github-issue', '5'))
    expect(issueTrigger(issue, AGENT)).toMatchObject({ source: 'github', threads: [{ source: 'github', id: '5' }], channel: { source: 'github', thread: 'github:5' } })
    expect(h.sources.kind('github')?.find?.('#12')).toEqual({ threads: ['github:12'], terms: [] })
    // Its store keys are the names a store written before copies holds; a named copy's carry `@<name>` before any `:`.
    const names = (keys: ReturnType<typeof githubKeys>) => [keys.since, keys.retries, keys.cursor(12), keys.stream('issues'), keys.branchCi, keys.ci(12)]
    expect(names(KV.github)).toEqual(['github-since', 'github-retry', 'github-cursor:12', 'github-stream:issues', 'github-branch-ci', 'github-ci:12'])
    expect(names(githubKeys('docs'))).toEqual(['github-since@docs', 'github-retry@docs', 'github-cursor@docs:12', 'github-stream@docs:issues',
      'github-branch-ci@docs', 'github-ci@docs:12'])
  })
  it('takes a store written before copies existed: its cursors, retries and Threads are the one copy\'s, and a named copy beside it starts fresh', async () => {
    // The store as the floor left it before copies: the plain key names, and a subscribed Thread `github:12`.
    const directory = newDirectory()
    const before = floorHost(directory)
    const since = new Date(Date.now() - 3600_000).toISOString()
    before.store.set('github-since', since)
    before.store.set('github-cursor:12', since)
    before.store.set('github-retry', { '13': { since, pr: false } })
    before.store.threads.save({ key: 'github:12', ref: { source: 'github', id: '12' }, createdAt: since, lastAt: new Date().toISOString(),
      subscriptions: ['t'], correlated: [], pending: [], meta: { number: 12, isPr: true, title: 'Login fails' } })
    await before.stop()
    const h = floorHost(directory)
    hosts.push(h)
    const copies = [{ repository: WIDGETS }, { repository: DOCS, name: 'docs' }].map(row => {
      const config = Config(row)
      const kind = githubKind(config, () => ctx)
      h.sources.register(kind)
      const ctx = h.context(kind)
      return { config, ctx }
    })
    const [one, docs] = copies as [typeof copies[0], typeof copies[0]]
    const reads: string[][] = []
    vi.spyOn(Commands.prototype, 'run').mockImplementation(async (_program, args) => {
      if (args[1] === 'user') return JSON.stringify({ login: AGENT })
      reads.push(args)
      if (args.includes('--include')) return 'HTTP/2.0 200 OK\r\n\r\n[]'
      const path = args[1]!.split('?')[0]!
      if (path.endsWith('/check-runs')) return JSON.stringify([{ check_runs: [] }])
      if (args.includes('--slurp')) return JSON.stringify([[]])
      if (path === `repos/${WIDGETS}/pulls/12`) return JSON.stringify(openPull(12))
      return JSON.stringify({ id: 13, number: 13, title: 'Crash', state: 'open', created_at: since, html_url: 'x', user: { login: 'carol' } })
    })
    h.store.tickets.save({ ...openTicket('t'), follows: [{ thread: 'github:12', own: false }] })
    await pollRound(one.ctx, one.config)
    // It asked for notifications since the old cursor, and read the retried and the subscribed Issue from the old keys.
    expect(reads.find(args => args[1]!.includes('notifications'))![1]).toContain(`since=${encodeURIComponent(since)}`)
    expect(reads.some(args => args[1] === `repos/${WIDGETS}/issues/13`)).toBe(true)
    expect(reads.some(args => args[1]!.startsWith(`repos/${WIDGETS}/issues/12/comments`) && args[1]!.includes(`since=${encodeURIComponent(since)}`))).toBe(true)
    expect(h.store.get('github-since')).not.toBe(since)
    expect(h.store.get('github-retry')).toEqual({})
    // The named copy beside it has no cursor of its own: it starts now, and polls none of the old Threads.
    reads.length = 0
    await pollRound(docs.ctx, docs.config)
    expect(reads.filter(args => args[1]!.startsWith('repos/')).every(args => args[1]!.startsWith(`repos/${DOCS}/`))).toBe(true)
    expect(reads.some(args => args[1]!.includes('/issues/12'))).toBe(false)
    expect(h.store.get('github-since@docs')).toBeDefined()
    expect(h.store.get('github-cursor@docs:12')).toBeUndefined()
  })
})

describe('the plugin rows', () => {
  /** The plugin once per row on a Cordis context whose `orchestrator` is a floor host; returns the host and a stop. */
  async function plugged(rows: Record<string, unknown>[]) {
    vi.spyOn(Commands.prototype, 'run').mockImplementation(async (_program, args) => {
      if (args[1] === 'user') return JSON.stringify({ login: AGENT })
      return 'HTTP/2.0 200 OK\r\n\r\n[]'
    })
    const directory = newDirectory()
    const h = floorHost(directory)
    const ctx = new Context()
    ctx.plugin({ name: 'orchestrator-stand-in', apply: (child: Context) => { child.provide('orchestrator', { ...h }) } })
    const fibers: ReturnType<Context['plugin']>[] = []
    for (const row of rows) fibers.push(ctx.plugin(github, row))
    await Promise.all(fibers)
    return { h, ctx, fibers, stop: async () => { for (const fiber of fibers) await fiber.dispose(); await h.stop(); rmSync(directory, { recursive: true, force: true }) } }
  }
  it('mounts the same row twice, each with its own name, and disposes one without the other', async () => {
    const p = await plugged([{ repository: WIDGETS, name: 'widgets' }, { repository: DOCS, name: 'docs' }])
    expect(p.h.sources.instances().map(item => item.id)).toEqual(['github.docs', 'github.widgets'])
    await vi.waitFor(() => expect(p.h.board.all['github.widgets']).toMatchObject({ state: 'ready' }))
    await vi.waitFor(() => expect(p.h.board.all['github.docs']).toMatchObject({ state: 'ready' }))
    await p.fibers[1]!.dispose()
    expect(p.h.sources.instances().map(item => item.id)).toEqual(['github.widgets'])
    expect(p.h.board.all['github.docs']).toBeUndefined()
    expect(p.h.board.all['github.widgets']).toMatchObject({ state: 'ready' })
    await p.stop()
  })
  it('lets a row with no name stand beside a named one', async () => {
    const p = await plugged([{ repository: WIDGETS }, { repository: DOCS, name: 'docs' }])
    expect(p.h.sources.instances().map(item => item.id)).toEqual(['github', 'github.docs'])
    await p.stop()
  })
  it('refuses a second row under a name already taken, and the first row keeps its copy', async () => {
    const p = await plugged([{ repository: WIDGETS, name: 'widgets' }])
    const again = p.ctx.plugin(github, { repository: DOCS, name: 'widgets' })
    await expect(again).rejects.toThrow('Source github.widgets is already registered')
    expect(p.h.sources.instances().map(item => [item.id, item.installed])).toEqual([['github.widgets', true]])
    await vi.waitFor(() => expect(p.h.board.all['github.widgets']).toMatchObject({ state: 'ready' }))
    await p.stop()
  })
})
