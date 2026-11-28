// Derived from mecattaf/dsh-superagent-prototype@27e244b (MIT), src/sources/github-pull.ts
// Changed: every function takes the ID of the GitHub instance whose Threads it reads (default the unnamed one's `github`); the repository and account are an `Account` (the gh login) in place of `Deployment`; `readPull` reads through `Github`; the IM end notice (`pullEndNotices`) dropped, no messaging Channel; the branch hint names AGENCY_TICKET_NAME; imports re-pointed.
/** Pull request binding and lifecycle observation. */
import { z } from 'zod'
import { liveTicket, type ThreadFact, type Ticket } from '@factory-floor/core'
import { sameName } from '@factory-floor/store'
import type { Account, Github } from '../infra/github.ts'
import type { SourceContext } from './host.ts'
import { SOURCE, UserSchema } from './github-trigger.ts'

const PullSchema = z.looseObject({
  title: z.string().optional(), state: z.string(), html_url: z.string(), user: UserSchema,
  body: z.string().nullish(), created_at: z.string().optional(),
  merged: z.boolean().optional(), merged_at: z.string().nullish(), closed_at: z.string().nullish(), auto_merge: z.unknown().optional(),
  head: z.looseObject({ sha: z.string(), ref: z.string(), repo: z.looseObject({ full_name: z.string() }).nullish() }),
})
export type Pull = z.infer<typeof PullSchema> & { number: number }
export const readPull = async (github: Github, number: number, signal?: AbortSignal): Promise<Pull> =>
  ({ ...await github.withSignal(signal).api(PullSchema, `pulls/${number}`), number })
const pullNumber = (thread: string, source: string): number | undefined => thread.startsWith(`${source}:`) ? Number(thread.slice(source.length + 1)) : undefined
/** The pull requests of instance `source` that a Ticket follows (only the open ones with `open`); another instance's Threads are not counted. */
export const pullsOf = (ticket: Pick<Ticket, 'follows'>, open = false, source = SOURCE): number[] =>
  (ticket.follows ?? []).filter(item => !open || !item.closed).flatMap(item => pullNumber(item.thread, source) ?? [])
export const pullOf = (ticket: Pick<Ticket, 'follows'>, source = SOURCE): number | undefined => pullsOf(ticket, true, source).at(-1) ?? pullsOf(ticket, false, source).at(-1)
/** True when the PR was opened by the agent account from a branch in the configured repository (not a fork). */
export const agentPull = (pr: { user: { login: string }; head?: { repo?: { full_name: string } | null } | null }, account: Account): boolean =>
  sameName(pr.user.login, account.login) && sameName(pr.head?.repo?.full_name ?? '', account.repository)
/** True when a branch belongs to the ticket: its last path segment is the ticket's short name, such as `agent/<name>`. */
export const ticketBranch = (ticket: Pick<Ticket, 'execution'>, ref: string): boolean =>
  !!ticket.execution?.name && ref.split('/').at(-1) === ticket.execution.name
const AUTO_MERGE_ON: ThreadFact = { label: { zh: '自动合并', en: 'Auto-merge' }, value: { zh: '已开启', en: 'on' } }

/**
 * Validates and binds an open PR to a ticket when the PR is either the ticket's origin PR or an agent-authored PR on the ticket's branch, enforcing that one PR binds to at most one open ticket.
 * Returns an error message when binding is rejected, or undefined when the PR is bound or when the PR is not open (which is not an error).
 */
export function claimPull(ctx: SourceContext, account: Account, ticketId: string, pr: Pull, source = SOURCE): string | undefined {
  const ticket = ctx.tickets.get(ticketId)
  if (!ticket || !liveTicket(ticket)) return 'Ticket ended because its PR was closed'
  const origin = ctx.triggers.get(ticket.origin.triggerId)
  const started = origin?.source === source && origin.meta.isPr === true && origin.meta.number === pr.number
  const opened = agentPull(pr, account) && ticketBranch(ticket, pr.head.ref)
  if (!started && !opened) {
    return `PR does not belong to this ticket: use the source PR or a PR by ${account.login} from a branch whose last path segment is AGENCY_TICKET_NAME; omit pr_number when no PR exists`
  }
  const owner = ctx.tickets.open().find(item => pullsOf(item, true, source).includes(pr.number))
  if (owner && owner.id !== ticketId) return 'PR already belongs to another active ticket'
  const follow = ticket.follows?.find(item => item.thread === `${source}:${pr.number}`)
  if (pr.state === 'open' && (!follow || follow.closed || (opened && !follow.own))) bind(ctx, ticketId, pr, opened, source)
  return undefined
}
/**
 * Reconciles a polled PR's open/merged/closed state and auto-merge fact with any bound or branch-matching ticket.
 * An open agent PR auto-binds to the single open ticket on its branch unless that ticket already follows another open PR
 * (which only the Executor's report changes).
 * @returns whether the PR has ended.
 */
export async function observePull(ctx: SourceContext, account: Account, pr: Pull, source = SOURCE): Promise<boolean> {
  const ended = pr.state === 'closed' || !!pr.merged
  if (ended) closePull(ctx, pr, source)
  else {
    const candidates = agentPull(pr, account) ? ctx.tickets.open().filter(ticket => ticketBranch(ticket, pr.head.ref)) : []
    const ticket = candidates.length === 1 ? candidates[0]! : undefined
    // A PR the ticket followed until it closed, and that is open again, is followed again.
    const reopened = ticket?.follows?.some(item => item.thread === `${source}:${pr.number}` && item.closed)
    if (ticket && (reopened || pullsOf(ticket, true, source).every(number => number === pr.number))) claimPull(ctx, account, ticket.id, pr, source)
  }
  ctx.threads.describe(`${source}:${pr.number}`, { facts: { autoMerge: !ended && pr.auto_merge != null ? AUTO_MERGE_ON : null } })
  return ended
}
function bind(ctx: SourceContext, ticketId: string, pr: Pull, own: boolean, source: string): void {
  ctx.atomic(() => {
    ctx.tickets.bindThread(ticketId, { source, id: String(pr.number) }, own)
    ctx.threads.patch(`${source}:${pr.number}`, { number: pr.number, isPr: true, url: pr.html_url, prAuthor: pr.user.login })
  })
}
/**
 * Reports a merged or closed PR once to the open tickets that follow it, whose end the core decides.
 * Their subscription to the PR stays so a later human comment there resumes the ticket.
 */
function closePull(ctx: SourceContext, pr: Pull, source: string): void {
  if (!ctx.tickets.open().some(ticket => pullsOf(ticket, true, source).includes(pr.number))) return
  const at = pr.merged_at ?? pr.closed_at ?? new Date().toISOString()
  ctx.tickets.threadClosed({ source, id: String(pr.number) }, pr.merged ? 'merged' : 'closed', at)
}
