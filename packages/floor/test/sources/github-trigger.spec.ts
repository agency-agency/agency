// Derived from mecattaf/dsh-superagent-prototype@27e244b (MIT), tests/sources.spec.ts
// Changed: the GitHub trigger, address and CI summary cases (lines 328-354, 361-375, 391-402) on their own; the review thread context case reads through `Github`; cases added for the reply channel.
// How GitHub events become Triggers, and how a reply goes back: normalizing, addresses, CI wording, and idempotent comments.
import { afterEach, describe, expect, it, vi } from 'vitest'
import { Commands } from '../../src/infra/commands.ts'
import { githubLink, sendGithub } from '../../src/sources/github-channel.ts'
import { ciCounts, ciFact, ciSummary, githubThreadContext } from '../../src/sources/github-read.ts'
import { commentTrigger, githubAddress, githubChannel, type GithubComment } from '../../src/sources/github-trigger.ts'
import { refused } from './github-host.ts'

afterEach(() => vi.restoreAllMocks())
describe('github triggers', () => {
  it('normalizes comments and reviews into triggers with review-thread channels, and marks only GitHub Apps and machine accounts as automated', () => {
    const trigger = commentTrigger({ id: 5, body: 'nit', user: { login: 'review-bot[bot]', type: 'Bot' }, html_url: 'https://github.com/acme/widgets/pull/7#discussion_r5', updated_at: '2026-09-01T00:00:00Z' }, { number: 7, isPr: true, prAuthor: 'agent-bot' }, 'inline', 'agent-bot')
    expect(trigger).toMatchObject({ source: 'github', threads: [{ source: 'github', id: '7' }], human: false, channel: { address: { number: '7', url: 'https://github.com/acme/widgets/pull/7#discussion_r5' } }, meta: { commentId: 5, kind: 'inline', prAuthor: 'agent-bot' } })
    // A review bot on an ordinary account counts as a person here; the prompts name it as automated.
    expect(commentTrigger({ id: 6, body: 'x', user: { login: 'review-bot', type: 'User' } }, { number: 7, isPr: false }, 'conversation', 'agent-bot').human).toBe(true)
    expect(commentTrigger({ id: 7, body: 'x', user: { login: 'ci[bot]', type: 'Bot' } }, { number: 7, isPr: false }, 'conversation', 'agent-bot').human).toBe(false)
    // A review decision reaches the ticket even without a body; a plain review comment carries only its body.
    const review = (fields: Partial<GithubComment>) => commentTrigger({ id: 8, user: { login: 'carol', type: 'User' }, submitted_at: '2026-09-01T00:00:00Z', ...fields }, { number: 7, isPr: true }, 'review', 'agent-bot').text
    expect(review({ state: 'APPROVED', commit_id: 'abc123' })).toBe('APPROVED review of commit abc123')
    expect(review({ state: 'CHANGES_REQUESTED', commit_id: 'abc123', body: 'Keep the margin' })).toBe('CHANGES_REQUESTED review of commit abc123\n\nKeep the margin')
    expect(review({ state: 'COMMENTED', commit_id: 'abc123' })).toBe('')
    // A mention of the agent addresses it, whatever the case; the agent's own messages are automated.
    expect(commentTrigger({ id: 9, body: '@Agent-Bot please fix', user: { login: 'alice', type: 'User' } }, { number: 7, isPr: true }, 'conversation', 'agent-bot')).toMatchObject({ human: true, addressed: 'mention' })
    expect(commentTrigger({ id: 10, body: 'mail@agent-bot.example', user: { login: 'alice', type: 'User' } }, { number: 7, isPr: true }, 'conversation', 'agent-bot')).not.toHaveProperty('addressed')
    expect(commentTrigger({ id: 11, body: 'pushed', user: { login: 'Agent-Bot', type: 'User' } }, { number: 7, isPr: true }, 'conversation', 'agent-bot').human).toBe(false)
  })
  it('reads the address of an Issue, a PR or a review comment of the repository, and nothing else', () => {
    expect(githubAddress('https://api.github.com/repos/acme/widgets/pulls/9', 'acme/widgets')).toEqual({ number: 9, pr: true })
    expect(githubAddress('https://api.github.com/repos/Acme/Widgets/issues/12', 'acme/widgets')).toEqual({ number: 12, pr: false })
    expect(githubAddress('https://github.com/acme/widgets/pull/7/#discussion_r5', 'acme/widgets')).toEqual({ number: 7, pr: true,
      discussion: 5 })
    expect(githubAddress('https://github.com/acme/widgets/issues/7#issuecomment-3', 'acme/widgets')).toEqual({ number: 7, pr: false })
    for (const url of ['https://github.com/acme/gadgets/pull/7', 'https://api.github.com/repos/acme/widgets/commits/abc',
      'https://github.com/acme/widgets/pull/7/files', '']) {
      expect(githubAddress(url, 'acme/widgets')).toBeUndefined()
    }
  })
  it('describes CI as one fact: failed checks first, then unfinished ones, otherwise passed', () => {
    const counts = ciCounts({ head: 'abc', checks: [{ name: 'e2e', status: 'completed', conclusion: 'failure' }, { name: 'lint', status: 'in_progress', conclusion: null }, { name: 'docs', status: 'completed', conclusion: 'skipped' }], statuses: [{ context: 'deploy', state: 'error' }, { context: 'preview', state: 'pending' }] })
    expect(counts).toEqual({ failed: 2, running: 2 })
    expect(ciFact(counts)).toEqual({ label: { zh: 'CI 失败', en: 'CI failed' }, value: '2', problem: true })
    expect(ciFact({ failed: 0, running: 1 })).toEqual({ label: { zh: 'CI 进行中', en: 'CI running' }, value: '1' })
    expect(ciFact({ failed: 0, running: 0 })).toEqual({ label: 'CI', value: { zh: '通过', en: 'passed' } })
  })
  it('starts a review comment\'s text with its file, line and diff lines, and keeps them and the comment it answers', () => {
    const comment: GithubComment = { id: 5, body: 'Use the theme token', user: { login: 'carol', type: 'User' }, path: 'src/render.ts', line: 43,
      diff_hunk: '@@ -40,6 +40,8 @@\n   const title = view.title\n   const margin = 12\n+  const padding = 8', in_reply_to_id: 4,
      html_url: 'https://github.com/acme/widgets/pull/9#discussion_r5', created_at: '2026-09-09T00:00:00Z' }
    const trigger = commentTrigger(comment, { number: 9, isPr: true }, 'inline', 'agent-bot')
    expect(trigger.text).toBe('src/render.ts:43\n   const title = view.title\n   const margin = 12\n+  const padding = 8\n\nUse the theme token')
    expect(trigger.meta).toMatchObject({ path: 'src/render.ts', line: 43, inReplyTo: 4, commentId: 5, kind: 'inline' })
  })
  it('starts a CI Trigger\'s text with what failed or still runs, so its preview says it', () => {
    const check = (name: string, status: string, conclusion: string | null) => ({ name, status, conclusion })
    const failing = { head: 'abc1234def', checks: [check('lint', 'completed', 'failure'), check('e2e', 'completed', 'timed_out'),
      check('unit', 'completed', 'success'), check('docs', 'in_progress', null)], statuses: [] }
    const read = 'github/pulls/9/checks'
    expect(ciSummary(failing, 'PR #9',
      read)).toBe('CI failed 2/4 on PR #9 at abc1234: lint, e2e; 1 still running\nRead github/pulls/9/checks for every check.')
    expect(ciSummary({ ...failing, checks: [check('docs', 'queued', null)] }, 'PR #9',
      read)).toMatch(/^CI running 1\/1 on PR #9 at abc1234: docs/)
    expect(ciSummary({ ...failing, checks: [check('unit', 'completed', 'success')] }, 'PR #9',
      read)).toMatch(/^CI passed 1\/1 on PR #9 at abc1234/)
  })
  it('reads the earlier comments of a review thread for the assessment of one of its comments', async () => {
    const commands = new Commands({}, new AbortController().signal)
    const comment = (id: number, reply?: number) => ({ id, body: `comment ${id}`, user: { login: 'carol', type: 'User' }, path: 'src/render.ts',
      line: 43, html_url: `https://github.com/acme/widgets/pull/9#discussion_r${id}`, created_at: `2026-09-09T00:00:0${id}Z`,
      ...reply ? { in_reply_to_id: reply } : {} })
    vi.spyOn(commands, 'run').mockResolvedValue(JSON.stringify([[comment(1), comment(2, 1), comment(3), comment(4, 1)]]))
    const trigger = commentTrigger(comment(4, 1), { number: 9, isPr: true }, 'inline', 'agent-bot')
    const context = githubThreadContext({ repository: 'acme/widgets', cli: 'gh' })
    const thread = await context.read(commands, trigger, 'thread', undefined, {})
    expect(thread).toMatchObject({ status: 'review_thread' })
    expect(thread.messages.map(message => message.id)).toEqual([1, 2, 4].map(id => `https://github.com/acme/widgets/pull/9#discussion_r${id}`))
    expect(context.messageId(trigger)).toBe(thread.messages[2]!.id)
  })
})

describe('github replies', () => {
  const message = { id: 'm1', channel: githubChannel(9), text: 'Merged, thanks', kind: 'notice' as const, ticketId: 't1' }
  /** The commands a reply runs: the account, the comments already on the Issue, and every POST it makes. */
  function gh(existing: unknown[]) {
    const posts: string[][] = []
    const commands = new Commands({}, new AbortController().signal)
    vi.spyOn(commands, 'run').mockImplementation(async (_program, args) => {
      if (args[1] === 'user') return JSON.stringify({ login: 'agent-bot' })
      if (args.includes('POST')) { posts.push(args); return '{}' }
      return JSON.stringify([existing])
    })
    return { commands, posts }
  }
  it('posts a comment once: a marker in its body is how a retry finds it already there', async () => {
    const first = gh([])
    expect(await sendGithub({ repository: 'acme/widgets', cli: 'gh' }, first, message)).toBe('sent')
    expect(first.posts).toHaveLength(1)
    expect(first.posts[0]).toEqual(expect.arrayContaining(['repos/acme/widgets/issues/9/comments', '--method', 'POST']))
    const body = first.posts[0]!.find(arg => arg.startsWith('body='))!
    expect(body).toContain('Merged, thanks')
    // The marker comment is there already, by the agent's account: nothing is posted again.
    const retry = gh([{ id: 1, user: { login: 'Agent-Bot' }, body: body.slice('body='.length) }])
    expect(await sendGithub({ repository: 'acme/widgets', cli: 'gh' }, retry, message)).toBe('sent')
    expect(retry.posts).toEqual([])
    // A comment with the marker by someone else is not the agent's.
    const other = gh([{ id: 1, user: { login: 'mallory' }, body: body.slice('body='.length) }])
    await sendGithub({ repository: 'acme/widgets', cli: 'gh' }, other, message)
    expect(other.posts).toHaveLength(1)
  })
  it('answers gone for a deleted or locked Issue, and throws for a failure that may pass', async () => {
    const commands = new Commands({}, new AbortController().signal)
    const run = vi.spyOn(commands, 'run')
    const fail = (status: number, text: string) => run.mockImplementation(async (_program, args) => {
      if (args[1] === 'user') return JSON.stringify({ login: 'agent-bot' })
      throw refused(status, text)
    })
    const config = { repository: 'acme/widgets', cli: 'gh' }
    fail(410, 'Gone')
    expect(await sendGithub(config, { commands }, message)).toBe('gone')
    fail(403, 'Unable to create comment because issue is locked')
    expect(await sendGithub(config, { commands }, message)).toBe('gone')
    // 404 may be a private repository the account lost access to: the reply is tried again later.
    fail(404, 'Not Found')
    await expect(sendGithub(config, { commands }, message)).rejects.toThrow('Not Found')
  })
  it('links to the page of an address, or of the Issue by its number', () => {
    expect(githubLink('acme/widgets', { number: '9', url: 'https://github.com/acme/widgets/pull/9#discussion_r5' }))
      .toMatchObject({ url: 'https://github.com/acme/widgets/pull/9#discussion_r5', label: { en: 'Review discussion on GitHub #9' } })
    expect(githubLink('acme/widgets', { number: '9' })).toEqual({ url: 'https://github.com/acme/widgets/issues/9', label: { zh: 'GitHub #9', en: 'GitHub #9' } })
  })
})
