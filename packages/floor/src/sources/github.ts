// Derived from mecattaf/dsh-superagent-prototype@27e244b (MIT), src/sources/github.ts
// Changed: an instance is named (`name`), and its ID, health entry, store keys, Triggers and Threads are its own, so one repository each; the configuration is the plugin row's (repository, gh command, poll and observe switches), not a stored Deployment; the account is the gh login; reads go through `Github`; the form fields become facts, the Chinese hints and the account/commit-email variables dropped; no setup gate; the kind's `claim` binds a worker's reported pull request (in place of the donor executor's direct `claimPull`) and refuses one it cannot read by a control error kind (`ClaimRefused`); plugin name `source-github` and imports re-pointed.
/** GitHub source kind definition, notification and repository polling loops, and Cordis plugin entry. */
import type { Context } from '@deepseek-ai/cordis'
import s from '@deepseek-ai/schemastery'
import { key, type Thread } from '@factory-floor/core'
import { githubKeys, sameName, type GithubRetry } from '@factory-floor/store'
import { z } from 'zod'
import { CliError, validItems, type Tally } from '../infra/commands.ts'
import { Github } from '../infra/github.ts'
import { ciCounts, ciFact, ciFailures, ciSummary, githubThreadContext, pullChecks } from './github-read.ts'
import { branchCiTrigger, ciTrigger, commentTrigger, CommentSchema, githubAddress, issueTrigger, IssueSchema, pullTrigger, SOURCE }
  from './github-trigger.ts'
import { githubLink, sendGithub } from './github-channel.ts'
import type { GithubComment, PullRef } from './github-trigger.ts'
import { claimPull, observePull, pullsOf, readPull, type Pull } from './github-pull.ts'
import { health, sourceContext, type Health, type SourceContext } from './host.ts'
import { ClaimRefused, INSTANCE_NAME, instanceId, type SourceKind } from './kind.ts'
import { knownKeys, orchestratorOf, SOURCE_INJECT } from './plugin.ts'
import { cursorAt, pause, POLL_HORIZON_MS, pollThreads as pollEach } from './poll.ts'

/** A notification of the gh account; `subject.url` is the API address of its Issue or PR. */
const NotificationSchema = z.looseObject({
  repository: z.looseObject({ full_name: z.string() }), subject: z.looseObject({ url: z.string().nullish() }),
})

/**
 * Plugin configuration of the GitHub Source's row; changing a key remounts the plugin. The Source stays off until a
 * repository is named, and acts as the account the `cli` command is signed in to; broad intake is off unless a switch is on.
 */
export const Config = s.object({
  // A name keeps its copy apart from the others of this Source: its ID, health line, keys, Triggers and Threads.
  name: s.string().pattern(INSTANCE_NAME).default('')
    .description('Names this copy when the Source follows more than one repository: lower-case letters and digits, words joined by hyphens. Each row needs a name of its own; at most one stays unnamed, and that one keeps the state of a floor that had a single row.'),
  // An owner is letters, digits and hyphens; a name is never `.` or `..`, so every API path stays under `repos/<owner>/<name>`.
  repository: s.string().pattern(/^([A-Za-z0-9-]+\/(?!\.\.?$)[A-Za-z0-9_.-]+)?$/).default('')
    .description('The repository this Source watches, as owner/name. Empty keeps the Source off.'),
  cli: s.string().default('gh')
    .description('The GitHub CLI: a command name or an absolute path. The floor acts as the account it is signed in to.'),
  pollSeconds: s.number().min(60).max(3600).step(1).default(60)
    .description('Polling interval, in seconds; a longer interval requested by GitHub wins.'),
  failuresBeforeError: s.number().min(1).max(20).step(1).default(3)
    .description('Consecutive failed polls before the Source reports an error.'),
  observeIssues: s.boolean().default(false).description('Receive new Issues of the repository, from the moment this is switched on.'),
  observePulls: s.boolean().default(false).description('Receive new pull requests of the repository.'),
  observeComments: s.boolean().default(false).description('Receive comments and review comments of the repository.'),
  observeCi: s.boolean().default(false).description('Receive failures and recovery of the default branch\'s CI.'),
})
export type GithubConfig = ReturnType<typeof Config>
/** The ID of the instance a configuration is: `github` unnamed, else `github.<name>`. */
export const idOf = (config: Pick<GithubConfig, 'name'>): string => instanceId(SOURCE, config.name)
/** A named copy's variables carry its name (`AGENCY_GITHUB_DOCS_NUMBER`), so two copies never set one variable twice. */
const variableOf = (config: Pick<GithubConfig, 'name'>): string => config.name ? `_${config.name.toUpperCase().replaceAll('-', '_')}` : ''
const keysOf = (config: Pick<GithubConfig, 'name'>) => githubKeys(config.name)
const OBSERVED = { issues: 'observeIssues', pulls: 'observePulls', comments: 'observeComments', ci: 'observeCi' } as const
type Scope = keyof typeof OBSERVED
function scopeOf(meta: Record<string, unknown>): Scope | undefined {
  if (meta.ci === true) return typeof meta.branch === 'string' ? 'ci' : undefined
  if (meta.kind === 'issue') return 'issues'
  if (meta.kind === 'pull') return 'pulls'
  return meta.kind === 'conversation' || meta.kind === 'inline' || meta.kind === 'review' ? 'comments' : undefined
}
/**
 * The GitHub kind of one configuration: the instance's own settings are empty, because the plugin row holds them. With a
 * Source `context` and a repository, a worker's report may claim a pull request through it.
 */
export const githubKind = (config: GithubConfig, context?: () => SourceContext): SourceKind<Record<string, never>> => ({
  kind: SOURCE,
  ...config.name ? { id: idOf(config) } : {},
  title: config.name ? { zh: `GitHub（${config.name}）`, en: `GitHub (${config.name})` } : { zh: 'GitHub', en: 'GitHub' },
  description: { zh: '运行 floor 的人的 gh 账号；接收仓库里发给它的通知、已订阅 Issue 与 PR 的讨论、CI 状态变化和 PR 合并关闭。', en: 'The gh account of whoever runs the floor; receives notifications to it in the repository, discussion on subscribed Issues and PRs, CI changes, and PR merge or close.' },
  schema: z.object({}).strict() as z.ZodType<Record<string, never>>,
  fields: [
    { key: 'repository', type: 'fact', label: { zh: '监听的仓库', en: 'Repository' } },
    { key: 'cli', type: 'fact', label: { zh: 'GitHub CLI', en: 'GitHub CLI' } }],
  // What the Source observes across the repository it receives in full; elsewhere, only what addresses the agent.
  scope: ({ meta }) => {
    const row = scopeOf(meta)
    return { listened: true, observed: row !== undefined && config[OBSERVED[row]], ...row ? { row } : {} }
  },
  health: [idOf(config)],
  channel: { send: (host, message) => sendGithub(config, host, message), link: address => githubLink(config.repository, address) },
  threadContext: githubThreadContext(config),
  // `#12`, `12`, or the page of an Issue or PR, of any repository, names Thread 12.
  find: query => {
    const number = (/^#?(\d+)$/.exec(query.trim()) ?? /github\.com\/[^/]+\/[^/]+\/(?:pull|issues)\/(\d+)/.exec(query))?.[1]
    return { threads: number ? [`${idOf(config)}:${number}`] : [], terms: [] }
  },
  policy: {
    schema: z.object({ allowed: z.array(z.object({ id: z.string().regex(/^[A-Za-z0-9-]+$/) }).strict()).default([]),
      bots: z.array(z.object({ id: z.string().regex(/^[A-Za-z0-9-]+(\[bot\])?$/) }).strict()).optional() }).strict(),
    fields: [{ key: 'allowed', type: 'rows', label: { zh: '能发起工作的 GitHub 账号', en: 'GitHub accounts that may originate work' },
      columns: [{ key: 'id', type: 'text', label: { zh: '账号', en: 'Account' }, pattern: '[A-Za-z0-9\\-]+' }] },
    { key: 'bots', type: 'rows', label: { zh: '评论可以成为候选的机器人', en: 'Bots whose comments may become candidates' },
      hint: { zh: '名单里的机器人账号（例如 dependabot[bot]）的评论在来源收到时成为推断的候选，交给评估：评论 @ 了智能体，或者打开了“接收仓库里的评论”。它们不能发起明确的请求，也不能停止工单；其他机器人的评论不接收。', en: 'A comment of a bot account on this list, such as dependabot[bot], becomes an inferred candidate for an assessment when the Source receives it: when it mentions the agent, or with Receive comments in the repository on. Such a comment never makes an explicit request or stops a ticket; other bots\' comments are not admitted.' },
      columns: [{ key: 'id', type: 'text', label: { zh: '账号', en: 'Account' }, pattern: '[A-Za-z0-9\\-]+(\\[bot\\])?' }] }],
    explicit: { zh: '名单里的账号在 Issue 或评论里 @ 智能体的账号。', en: 'An account on the list mentions the agent\'s account in an Issue or a comment.' },
    rows() {
      const note = (observed: boolean | undefined) => observed ? { zh: '全部', en: 'All' } : { zh: '仅 @', en: '@ only' }
      const row = (id: Scope, label: { zh: string; en: string }) => ({ id, label, note: note(config[OBSERVED[id]]),
        cells: { listedUnaddressed: !!config[OBSERVED[id]], unlistedAddressed: true, unlistedUnaddressed: !!config[OBSERVED[id]] } })
      return [row('issues', { zh: '新 Issue', en: 'New Issues' }), row('pulls', { zh: '新 PR', en: 'New pull requests' }),
        row('comments', { zh: '评论', en: 'Comments' }),
        // CI has no sender, so only the cell of a sender off the list who does not address the agent applies.
        { id: 'ci', label: { zh: '默认分支的 CI', en: 'Default branch CI' }, note: config.observeCi ? { zh: '接收', en: 'Received' } : { zh: '不接收', en: 'Not received' },
          cells: { listedUnaddressed: false, unlistedAddressed: false, unlistedUnaddressed: !!config.observeCi } }]
    },
  },
  environment: {
    variables: [
      { key: `AGENCY_GITHUB${variableOf(config)}_REPOSITORY`, ticket: true, description: { zh: '这个来源监听的仓库，owner/name。智能体在这里开的 PR，分支最后一段是 AGENCY_TICKET_NAME 时（例如 agent/$AGENCY_TICKET_NAME）会关联到工单', en: 'The repository this Source watches, as owner/name. A PR opened here from a branch whose last path segment is AGENCY_TICKET_NAME (for example agent/$AGENCY_TICKET_NAME) binds to the ticket' } },
      { key: `AGENCY_GITHUB${variableOf(config)}_NUMBER`, ticket: true, description: { zh: '接下工单的 Issue 或 PR 编号；工单不是从 GitHub 来的时为空', en: 'Number of the Issue or PR that started the ticket; empty when the ticket did not start on GitHub' } },
      { key: `AGENCY_GITHUB${variableOf(config)}_PR_HEAD`, ticket: true, description: { zh: '接下工单的 PR 的 head 引用 refs/pull/<编号>/head；不是 PR 时为空', en: 'Head ref refs/pull/<number>/head of the PR that started the ticket; empty when it was not a PR' } },
    ],
    values: ({ trigger }) => {
      const number = trigger?.threads[0]?.source === idOf(config) ? Number(trigger.meta.number) || 0 : 0
      return { [`AGENCY_GITHUB${variableOf(config)}_REPOSITORY`]: config.repository, [`AGENCY_GITHUB${variableOf(config)}_NUMBER`]: number ? String(number) : '',
        [`AGENCY_GITHUB${variableOf(config)}_PR_HEAD`]: number && trigger?.meta.isPr === true ? `refs/pull/${number}/head` : '' }
    },
  },
  facts: () => ({ repository: config.repository || '-', cli: config.cli }),
  ...context && config.repository ? { claim: claimer(config, context) } : {},
})
/**
 * The claim of a report's pull request: the pull request and the account are read first (the network), and the returned check
 * binds an open pull request inside the report's transaction, as `claimPull` does.
 * @throws ClaimRefused `not_found` when GitHub has no pull request of that number in the repository, `unavailable` when either
 * read fails otherwise; an aborted read is rethrown as it is.
 */
function claimer(config: GithubConfig, context: () => SourceContext): NonNullable<SourceKind['claim']> {
  // The gh login, read once for every claim of this configuration.
  const who = {}
  const unread = (what: string, error: unknown): Error => {
    if (error instanceof Error && error.name === 'AbortError') return error
    const why = error instanceof Error ? error.message : String(error)
    return new ClaimRefused('unavailable', `GitHub could not be read for ${what} (${why}): nothing was recorded; report again`)
  }
  return async (number, signal) => {
    const source = context()
    const github = new Github(source.commands, config.repository, config.cli, who).withSignal(signal)
    const pull = await readPull(github, number).catch((error: unknown) => {
      if (error instanceof CliError && error.code === 404) {
        throw new ClaimRefused('not_found', `GitHub has no pull request ${number} in ${config.repository}: report the number of the pull request this ticket's work opened, or report without pr_number`)
      }
      throw unread(`pull request ${number}`, error)
    })
    const account = await github.account().catch((error: unknown) => { throw unread('the floor\'s account', error) })
    return ticketId => claimPull(source, account, ticketId, pull, idOf(config))
  }
}
export const name = 'source-github'
export const inject = SOURCE_INJECT
/**
 * Registers the GitHub kind and polls the repository while the plugin lives; disposal aborts the poll, waits for the round in
 * flight and unregisters the kind. Without a repository the kind is registered and nothing is polled.
 * @throws through `knownKeys` (which exits the floor) when the row names a key this plugin does not use.
 */
export function apply(ctx: Context, config: GithubConfig): void {
  const kind: SourceKind<Record<string, never>> = githubKind(knownKeys(ctx, name, config, Config.dict), () => sourceContext(orchestratorOf(ctx), kind))
  ctx.effect(() => orchestratorOf(ctx).sources.register(kind), 'github: source kind')
  ctx.effect(() => {
    const source = sourceContext(orchestratorOf(ctx), kind)
    const controller = new AbortController()
    // Unhandled rejections terminate the process, so a failure escaping the polling loop is reported as source health instead.
    const running = watch(source, config, controller.signal)
      .catch((error: unknown) => { source.report(idOf(config), { state: 'error', detail: String(error) }) })
    return async () => { controller.abort(); await running }
  }, 'github: repository watch')
}
/** Returns an error health once `failures` consecutive polls fail, or undefined so a single network interruption stays quiet. */
export function pollFailure(failures: number, threshold: number, error: unknown): Health | undefined {
  return failures >= threshold ? health('error', 'pollFailures', { count: String(failures), error: String(error) }) : undefined
}
async function watch(ctx: SourceContext, config: GithubConfig, signal: AbortSignal): Promise<void> {
  let interval = 60
  let failures = 0
  await ctx.ready
  // Without a repository the Source stays off: nothing is polled and no gh command runs.
  if (!config.repository) { ctx.report(idOf(config), { state: 'paused', detail: 'No repository is configured' }); return }
  while (!signal.aborted) {
    try {
      if (ctx.config(idOf(config))) interval = await pollRound(ctx, config, signal)
      else ctx.report(idOf(config), health('paused', 'sourceOff'))
      failures = 0
    } catch (error) {
      failures += 1
      const failed = pollFailure(failures, config.failuresBeforeError, error)
      if (!signal.aborted && failed) ctx.report(idOf(config), failed)
    }
    await pause(Math.max(interval, config.pollSeconds) * 1000, signal)
  }
}
interface Round {
  started: string; signal?: AbortSignal | undefined; config: GithubConfig; github: Github
  pulls: Map<number, Promise<Pull>>; read: Set<number>; failures: string[]; dropped: number[]; abandoned: number[]
  tally: Tally
}
const newRound = (ctx: SourceContext, config: GithubConfig, signal?: AbortSignal): Round => ({ started: new Date().toISOString(), signal, config,
  github: new Github(ctx.commands, config.repository, config.cli).withSignal(signal), pulls: new Map(), read: new Set(),
  failures: [], dropped: [], abandoned: [], tally: { skipped: 0 } })
const stopped = (ctx: SourceContext, round: Round): boolean => !!round.signal?.aborted || !ctx.config(idOf(round.config))
const RETRY_WINDOW_MS = 24 * 3600_000
/** True when GitHub returns HTTP 410 (Gone); HTTP 404 is retried because it can indicate revoked access to a private repository. */
const deleted = (error: unknown): boolean => error instanceof CliError && error.code === 410
/** Records a failed read on the Thread and in the round; deleted (410) or abandoned (24h+) threads do not fail the round. */
function failed(ctx: SourceContext, round: Round, number: number, error: unknown, abandoned = false): void {
  if (deleted(error)) round.dropped.push(number)
  else if (abandoned) round.abandoned.push(number)
  else round.failures.push(`#${number}: ${String(error)}`)
  ctx.threads.patch(`${idOf(round.config)}:${number}`, { pollError: String(error) })
}
function included(raw: string): { headers: string; body: string } {
  const split = raw.search(/\r?\n\r?\n/)
  if (split < 0) throw new Error('GitHub returned no HTTP headers')
  return { headers: raw.slice(0, split), body: raw.slice(split).trim() }
}
const ListedSchema = CommentSchema.extend({ issue_url: z.string().nullish(), pull_request_url: z.string().nullish() })
/** Repository-wide event streams; GitHub's `/issues` endpoint includes PRs, and `/issues/comments` covers issue and PR conversation comments (excluding inline review comments). */
const STREAMS = [
  { id: 'issues', observed: (config: GithubConfig) => config.observeIssues || config.observePulls, path: 'issues?state=all' },
  { id: 'comments', observed: (config: GithubConfig) => config.observeComments, path: 'issues/comments?' },
  { id: 'review-comments', observed: (config: GithubConfig) => config.observeComments, path: 'pulls/comments?' },
] as const
/** Polls repository-wide streams (new Issues/PRs, comments, default-branch CI); each stream reads from when it was switched on, resets when switched off, and fails independently. */
async function pollRepository(ctx: SourceContext, round: Round): Promise<void> {
  const { config } = round
  for (const stream of STREAMS) {
    if (stopped(ctx, round)) return
    if (!stream.observed(config)) { ctx.state.set(keysOf(config).stream(stream.id), undefined); continue }
    try { await readStream(ctx, round, stream.id, stream.path, config) }
    catch (error) { if (!stopped(ctx, round)) round.failures.push(`${stream.id}: ${String(error)}`) }
  }
  // When CI observation is turned off, clear the failure baseline but preserve the revision counter so future triggers have unique IDs.
  if (!config.observeCi) {
    const seen = ctx.state.get(keysOf(config).branchCi)
    ctx.state.set(keysOf(config).branchCi, seen && { revision: seen.revision })
    return
  }
  try { await pollBranchCi(ctx, round) }
  catch (error) { if (!stopped(ctx, round)) round.failures.push(`default branch CI: ${String(error)}`) }
}
/**
 * Polls one repository-wide event stream (oldest first) since its cursor and steps the cursor to five seconds before the
 * newest item (`cursorAt`), relying on Trigger ID deduplication so repeated messages are no-ops. While the cursor stays
 * unchanged (including when clamped to the hourly horizon), sending the last page's ETag makes an unchanged list return
 * HTTP 304 and cost no rate limit. Items from before their kind was switched on or beyond the horizon are ignored.
 */
async function readStream(ctx: SourceContext, round: Round, id: string, path: string, config: GithubConfig): Promise<void> {
  const name = keysOf(config).stream(id)
  const stored = ctx.state.get(name)
  const kinds = id === 'issues' ? [...config.observeIssues ? ['issues'] : [], ...config.observePulls ? ['pulls'] : []] : ['comments']
  const before = typeof stored?.started === 'object' ? stored.started : {}
  const started: Record<string, string> = Object.fromEntries(kinds.map(kind => [kind, before[kind] ?? round.started]))
  const horizon = Math.floor((Date.parse(round.started) - POLL_HORIZON_MS) / 3_600_000) * 3_600_000
  const since = new Date(Math.max(Date.parse(stored?.since ?? round.started), horizon)).toISOString()
  const conditional = stored?.etag && stored.since === since ? ['-H', `If-None-Match: ${stored.etag}`] : []
  let raw: string
  const listed = `${path}&sort=updated&direction=asc&per_page=100&since=${encodeURIComponent(since)}`
  try { raw = await round.github.api(listed, '--include', ...conditional) }
  catch (error) {
    if (error instanceof CliError && error.code === 304) return
    throw error
  }
  const { headers, body } = included(raw)
  const items = validItems(ListedSchema, z.array(z.unknown()).parse(JSON.parse(body)), round.tally)
  const login = await round.github.login()
  const fresh = (at: string | null | undefined, kind: string) =>
    kind in started && Date.parse(at ?? '') >= Math.max(Date.parse(started[kind]!), horizon)
  for (const item of items) {
    // Stopping mid-stream aborts before advancing the cursor so unread items are retried.
    if (stopped(ctx, round)) throw new Error('The GitHub Source stopped during the poll')
    if (sameName(item.user.login, login)) continue
    if (id === 'issues') {
      const issue = IssueSchema.safeParse(item)
      const pr = issue.success && !!issue.data.pull_request
      if (!issue.success || !fresh(issue.data.created_at, pr ? 'pulls' : 'issues')) continue
      await ctx.receive(pr ? pullTrigger(issue.data, login, idOf(round.config)) : issueTrigger(issue.data, login, idOf(round.config)))
      nameThread(ctx, round.config, issue.data.number, issue.data.title)
      continue
    }
    const number = Number(/\/(?:issues|pulls)\/(\d+)$/.exec((id === 'comments' ? item.issue_url : item.pull_request_url) ?? '')?.[1])
    if (!number || !fresh(item.updated_at ?? item.created_at, 'comments')) continue
    const isPr = id === 'review-comments' || /\/pull\//.test(item.html_url ?? '')
    const ref = { number, isPr, ...item.html_url ? { url: item.html_url } : {} }
    const trigger = commentTrigger(item, ref, id === 'comments' ? 'conversation' : 'inline', login, idOf(round.config))
    if (trigger.text) await ctx.receive(trigger)
  }
  const newest = Math.max(...items.map(item => Date.parse(item.updated_at ?? '')).filter(Number.isFinite))
  const moved = Number.isFinite(newest) ? cursorAt(new Date(newest).toISOString()) : since
  const next = Date.parse(moved) > Date.parse(since) ? moved : since
  const etag = /^etag:\s*(.+)$/im.exec(headers)?.[1]?.trim()
  // The ETag belongs to this request, which the next round repeats only while the cursor stays unchanged.
  ctx.state.set(name, { since: next, started, ...etag && next === since ? { etag } : {} })
}
/** Polls default-branch CI checks, emitting a trigger only when the set of failing checks changes after the initial baseline. */
async function pollBranchCi(ctx: SourceContext, round: Round): Promise<void> {
  const { github } = round
  const { default_branch: branch } = await github.api(z.looseObject({ default_branch: z.string() }), '')
  const head = await github.api(z.looseObject({ sha: z.string() }), `commits/${encodeURIComponent(branch)}`)
  const snapshot = await pullChecks(github, head.sha, round.tally)
  const previous = ctx.state.get(keysOf(round.config).branchCi)
  // The first observation after switching on or renaming the default branch establishes the baseline.
  const known = previous?.branch === branch ? previous.failures : undefined
  const failures = ciFailures(snapshot)
  const counts = ciCounts(snapshot)
  // Retain previous failures while checks are still running so recovery is reported only once all checks pass.
  const now = failures.length || !counts.running ? failures : known ?? []
  let revision = previous?.revision ?? 0
  if (known && JSON.stringify(now) !== JSON.stringify(known)) {
    revision += 1
    const summary = ciSummary(snapshot, branch, `github/commits/${head.sha}/checks`)
    const url = `https://github.com/${round.config.repository}/commit/${head.sha}`
    await ctx.receive(branchCiTrigger(branch, head.sha, revision, summary, url, idOf(round.config)))
    ctx.threads.describe(`${idOf(round.config)}:ci:${branch}`, { label: `CI on ${branch}`, facts: { ci: ciFact(counts) } })
  }
  ctx.state.set(keysOf(round.config).branchCi, { branch, failures: now, revision })
}
/**
 * One polling round: notifications, then observed repository streams, then the PRs of open tickets with their CI, then
 * subscribed Threads. Each step and each Issue, PR, or Thread fails independently so all steps run before the round fails.
 * Other read failures (including 404) fail the round toward the error threshold, whereas deleted (410) or abandoned
 * (24h+) threads are recorded only on the thread and in health detail.
 * @returns the polling interval requested by GitHub, in seconds.
 */
export async function pollRound(ctx: SourceContext, config: GithubConfig, signal?: AbortSignal): Promise<number> {
  const round = newRound(ctx, config, signal)
  const notified = await pollNotifications(ctx, round).then(value => ({ value }), (error: unknown) => ({ error }))
  await pollRepository(ctx, round)
  await pollTicketPulls(ctx, config, signal, round)
  await pollThreads(ctx, config, signal, round)
  if ('error' in notified) throw notified.error
  const { count, interval } = notified.value
  if (signal?.aborted) return interval
  if (round.failures.length) throw new Error(`${round.failures.length} GitHub reads failed: ${round.failures.slice(0, 3).join('; ')}`)
  const named = (numbers: number[]) => [...new Set(numbers)].sort((a, b) => a - b).map(number => `#${number}`).join(', ')
  const dropped = (round.dropped.length ? `; deleted on GitHub: ${named(round.dropped)}` : '')
    + (round.abandoned.length ? `; dropped after their reads kept failing: ${named(round.abandoned)}` : '')
    + (round.tally.skipped ? `; ${round.tally.skipped} unreadable items skipped` : '')
  ctx.report(idOf(config), { state: 'ready', detail: `${count} notifications; next poll ≥ ${interval}s${dropped}`, at: round.started })
  return interval
}
/** Reads notifications since the cursor and each Issue or PR they name, advancing the cursor atomically with the retry map for failed reads; deleted (410) Issues are dropped once their error is recorded. */
async function pollNotifications(ctx: SourceContext, round: Round): Promise<{ count: number; interval: number }> {
  const { state } = ctx
  const keys = keysOf(round.config)
  const commands = round.github
  const since = state.get(keys.since) ?? round.started
  if (state.get(keys.since) === undefined) state.set(keys.since, since)
  const { repository } = round.config
  const path = `notifications?all=true&per_page=50&since=${encodeURIComponent(since)}`
  const raw = await commands.api(path, '--include')
  const split = raw.search(/\r?\n\r?\n/)
  if (split < 0) throw new Error('GitHub returned no HTTP headers')
  const headers = raw.slice(0, split)
  const body = raw.slice(split).trim()
  const asked = Number(/x-poll-interval:\s*(\d+)/i.exec(headers)?.[1] ?? 60)
  const interval = Math.max(60, Number.isFinite(asked) ? asked : 60)
  const notifications = /rel="next"/.test(headers)
    ? await commands.pages(NotificationSchema, path, round.tally)
    : validItems(NotificationSchema, z.array(z.unknown()).parse(JSON.parse(body)), round.tally)
  const retries = { ...state.get(keys.retries) }
  // Failed items from the previous round run first, followed by newly notified items in chronological order; each is read once.
  const items = new Map(Object.entries(retries).map(([number, retry]) => [Number(number), retry]))
  for (const notification of notifications.reverse()) {
    if (!sameName(notification.repository.full_name, repository)) continue
    const address = githubAddress(notification.subject.url ?? '', repository)
    if (!address || address.discussion || items.has(address.number)) continue
    const { number, pr } = address
    items.set(number, { since: [state.get(keys.cursor(number)) ?? since, since].sort().at(-1)!, pr })
  }
  for (const [number, item] of items) {
    if (stopped(ctx, round)) return { count: notifications.length, interval }
    round.read.add(number)
    try {
      await readNotified(ctx, round, number, item)
      delete retries[number]
    } catch (error) {
      if (stopped(ctx, round)) return { count: notifications.length, interval }
      const retry = { ...item, failedAt: item.failedAt ?? round.started, attempts: (item.attempts ?? 0) + 1 }
      // Abandon notification retries after 24 hours of failures so a permanently unreadable thread does not hold source health in error; its cursor stays so a later notification or thread poll still reads what was missed.
      const abandoned = Date.parse(round.started) - Date.parse(retry.failedAt) >= RETRY_WINDOW_MS
      failed(ctx, round, number, error, abandoned)
      if (!deleted(error) && !abandoned) { retries[number] = retry; continue }
      delete retries[number]
    }
  }
  ctx.atomic(() => { state.set(keys.since, cursorAt(round.started)); state.set(keys.retries, retries) })
  return { count: notifications.length, interval }
}
async function readNotified(ctx: SourceContext, round: Round, number: number, item: GithubRetry): Promise<void> {
  const { since } = item
  let isPr = item.pr
  if (!isPr) {
    const issue = await round.github.api(IssueSchema, `issues/${number}`)
    // `issues/<n>` also returns PRs with `pull_request` set; handle them in the PR branch below.
    isPr = !!issue.pull_request
    if (!isPr) {
      // An Issue opened by someone other than the agent since the cursor brings its body so a mention in it reaches the gate.
      // A mention added by a later edit to the body is not read: only the author can be the actor of the body.
      const login = await round.github.login()
      const opened = Date.parse(issue.created_at) >= Date.parse(since) && !sameName(issue.user.login, login)
      if (opened) await ctx.receive(issueTrigger(issue, login, idOf(round.config)))
      await intakeComments(ctx, { number, isPr: false, url: issue.html_url }, since, round)
      nameThread(ctx, round.config, number, issue.title)
    }
  }
  if (isPr) {
    const pr = await pull(ctx, round, number)
    // Emit a PR description trigger for PRs opened since the cursor; its ID is the same as the one produced by the repository PR stream.
    const login = await round.github.login()
    if (pr.created_at && Date.parse(pr.created_at) >= Date.parse(since) && !sameName(pr.user.login, login)) {
      const opened = { number, title: pr.title ?? '', body: pr.body, user: pr.user, created_at: pr.created_at, html_url: pr.html_url }
      await ctx.receive(pullTrigger(opened, login, idOf(round.config)))
    }
    await intakeComments(ctx, { number, isPr: true, url: pr.html_url, prAuthor: pr.user.login }, since, round)
    if (pr.title) nameThread(ctx, round.config, number, pr.title)
  }
  ctx.state.set(keysOf(round.config).cursor(number), cursorAt(round.started))
  ctx.threads.patch(`${idOf(round.config)}:${number}`, { pollError: undefined })
}
/** Reads and observes a PR at most once per polling round. */
function pull(ctx: SourceContext, round: Round, number: number): Promise<Pull> {
  let read = round.pulls.get(number)
  if (!read) {
    read = readPull(round.github, number).then(async pr => { await observePull(ctx, await round.github.account(), pr, idOf(round.config)); return pr })
    round.pulls.set(number, read)
  }
  return read
}
async function intakeComments(ctx: SourceContext, ref: PullRef, since: string, round: Round): Promise<void> {
  const commands = round.github
  const login = await commands.login()
  const kinds = ref.isPr ? ['conversation', 'inline', 'review'] as const : ['conversation'] as const
  for (const kind of kinds) {
    const suffix = `&since=${encodeURIComponent(since)}`
    const path = kind === 'conversation' ? `issues/${ref.number}/comments?per_page=100${suffix}` : kind === 'inline' ? `pulls/${ref.number}/comments?per_page=100${suffix}` : `pulls/${ref.number}/reviews?per_page=100`
    const comments = await commands.pages(CommentSchema, path, round.tally)
    for (const comment of comments) {
      // Stopping mid-read throws so the thread's cursor stays where it was.
      if (stopped(ctx, round)) throw new Error('The GitHub Source stopped during the poll')
      const timestamp = Date.parse(comment.updated_at ?? comment.submitted_at ?? comment.created_at ?? '')
      if (!Number.isFinite(timestamp) || timestamp < Date.parse(since)) continue
      if (sameName(comment.user.login, login)) continue
      // A review decision without a body still reaches the ticket: a worker may be waiting for that approval.
      const trigger = commentTrigger(comment, ref, kind, login, idOf(round.config))
      if (trigger.text) await ctx.receive(trigger)
    }
  }
}
export async function pollTicketPulls(ctx: SourceContext, config: GithubConfig, signal?: AbortSignal, round = newRound(ctx, config, signal)): Promise<void> {
  const numbers = [...new Set(ctx.tickets.open().flatMap(ticket => pullsOf(ticket, true, idOf(round.config))))]
  for (const number of numbers) {
    if (stopped(ctx, round)) return
    try {
      const pr = await pull(ctx, round, number)
      if (pr.state !== 'closed' && !pr.merged) await pollChecks(ctx, round, number, pr)
    } catch (error) { if (!stopped(ctx, round)) failed(ctx, round, number, error) }
  }
}
/** Polls a PR's CI checks; only changes after the first baseline observation become Triggers. */
async function pollChecks(ctx: SourceContext, round: Round, number: number, pr: Pull): Promise<void> {
  const snapshot = await pullChecks(round.github, pr.head.sha, round.tally)
  const fingerprint = key(JSON.stringify(snapshot))
  const previous = ctx.state.get(keysOf(round.config).ci(number))
  if (previous?.fingerprint === fingerprint) return
  const revision = previous ? previous.revision + 1 : 0
  if (previous) await ctx.receive(ciTrigger(pr, revision, ciSummary(snapshot, `PR #${number}`, `github/pulls/${number}/checks`), idOf(round.config)))
  ctx.state.set(keysOf(round.config).ci(number), { fingerprint, revision })
  ctx.threads.describe(`${idOf(round.config)}:${number}`, { facts: { ci: ciFact(ciCounts(snapshot)) } })
}
function nameThread(ctx: SourceContext, config: GithubConfig, number: number, title: string): void {
  const thread = `${idOf(config)}:${number}`
  ctx.threads.patch(thread, { title })
  ctx.threads.describe(thread, { label: `#${number} ${title}`, facts: { number: { value: `#${number}` } } })
}
/** Polls subscribed Issue and PR Threads not already read in this round; a deleted (410) Issue is still polled within the horizon (costing one read) and does not fail the round. */
export async function pollThreads(ctx: SourceContext, config: GithubConfig, signal?: AbortSignal, round = newRound(ctx, config, signal)): Promise<void> {
  await pollEach(ctx, idOf(round.config), () => stopped(ctx, round), async thread => {
    try { await pollThread(ctx, round, thread) }
    catch (error) {
      if (stopped(ctx, round)) throw error
      if (deleted(error)) round.dropped.push(Number(thread.ref.id)); else round.failures.push(`${thread.key}: ${String(error)}`)
      throw error
    }
  }, thread => round.read.has(Number(thread.ref.id)))
}
async function pollThread(ctx: SourceContext, round: Round, thread: Thread): Promise<void> {
  // The default branch's CI Thread has no Issue or PR to read; its CI arrives as Triggers.
  if (thread.ref.id.startsWith('ci:')) return
  const number = Number(thread.ref.id)
  if (!number) throw new Error('Subscribed thread has no GitHub issue or PR number')
  round.read.add(number)
  if (typeof thread.meta.isPr !== 'boolean' || typeof thread.meta.title !== 'string') {
    const issue = await round.github.api(IssueSchema, `issues/${number}`)
    ctx.threads.patch(thread.key, { number, isPr: !!issue.pull_request, url: issue.html_url })
    if (issue.title) nameThread(ctx, round.config, number, issue.title)
    thread = ctx.threads.get(thread.key) ?? thread
  }
  const checkpoint = keysOf(round.config).cursor(number)
  const since = ctx.state.get(checkpoint) ?? thread.createdAt
  if (thread.meta.isPr === true) {
    const pr = await pull(ctx, round, number)
    await intakeComments(ctx, { number, isPr: true, url: pr.html_url, prAuthor: pr.user.login }, since, round)
  } else await intakeComments(ctx, { number, isPr: false }, since, round)
  ctx.state.set(checkpoint, cursorAt(round.started))
}
