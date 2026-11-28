/**
 * The git checkout of a Ticket whose recipe has `worktree: true`, so two Tickets on one repository never share one. herdr-core
 * has no worktree method: hc's worktree facet runs argv git through `machine.exec` (`@factory-floor/hc`, facets/worktree.ts).
 * This module chooses where a Ticket's checkout goes, keeps its record (`KV.hc.worktree`, written before git runs) and removes
 * the checkout once the Ticket and its workers ended. The hc executor calls it from its launch and its `hc-worktree-rm` effect.
 */
import { mkdir, realpath } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { liveTicket, type Ticket } from '@factory-floor/core'
import { HcPortError, type HcRemoved, type HcWorktrees } from '@factory-floor/hc'
import { KV, Later, type HcWorktree, type Store } from '@factory-floor/store'

/** The git checkout of each Ticket whose recipe asks for one, by Ticket ID. */
export const WORKTREE = KV.hc.worktree

/** What of the Store a checkout reads and writes: its record, the Ticket, its workers' bindings and the Ticket's events. */
export type CheckoutStore = Pick<Store, 'get' | 'set' | 'atomic' | 'keys' | 'tickets' | 'appendEvent'>

export interface CheckoutHost {
  store: CheckoutStore
  worktrees: HcWorktrees
  /** The folder checkouts are made under, as `<root>/<repository>/<Ticket's name>`; default `${TMPDIR:-/tmp}/agency-worktrees`. */
  root?: string
  iso(): string
  log: { warn(format: string, ...args: unknown[]): void }
}

/**
 * The checkout a Ticket's workers run in: `<root>/<repository>/<name>` on the branch `agency/<name>`, `name` being the Ticket's
 * own (`execution.name`), of the repository `source` is in. The first launch makes it; a retry or a relaunch after a restart
 * finds it again; a launch after a person's message resumed the ended Ticket makes it again from its branch. The record is
 * written before git runs, so a floor that dies in between finds what may exist. `root` is made and resolved here first, as
 * the launch's `cwd` is checked here: git lists a checkout by its path with symlinks resolved, and a removal looks the
 * checkout up by the recorded path.
 * @returns the checkout's path, or why there is none: `source` is in no repository, git refused, or git has the checkout
 *   elsewhere than recorded.
 */
export async function checkoutOf(host: CheckoutHost, ticket: Ticket, source: string): Promise<{ path: string } | { refused: string }> {
  const { store, worktrees } = host
  try {
    const record = await recordOf(host, ticket, source)
    store.atomic(() => { store.set(WORKTREE(ticket.id), record) })
    await worktrees.add({ repo: record.repo, path: record.path, branch: record.branch })
    const made = await worktrees.repository(record.path)
    if (made.key !== record.key) return { refused: `${record.path} is a checkout of ${made.root}, not of ${record.repo}` }
    if (made.checkout !== record.path) return { refused: `git has the checkout at ${made.checkout}, not at ${record.path}` }
    return { path: record.path }
  } catch (error) {
    if (error instanceof HcPortError && error.kind === 'invalid_params') return { refused: error.message }
    throw error
  }
}

/** The Ticket's record as its next launch uses it: the one it has, without the end of a checkout removed or left before, else a new one. */
async function recordOf(host: CheckoutHost, ticket: Ticket, source: string): Promise<HcWorktree> {
  const had = host.store.get(WORKTREE(ticket.id))
  if (had) return { repo: had.repo, key: had.key, path: had.path, branch: had.branch, createdAt: had.createdAt }
  const repository = await host.worktrees.repository(source)
  const name = ticket.execution?.name ?? ticket.id
  const configured = host.root ?? join(tmpdir(), 'agency-worktrees')
  await mkdir(configured, { recursive: true })
  const root = await realpath(configured)
  return { repo: repository.root, key: repository.key, path: join(root, repository.name, name), branch: `agency/${name}`, createdAt: host.iso() }
}

/** Whether a Ticket's checkout waits for its removal: the Ticket ended, and its checkout was neither removed nor left. */
export function checkoutDue(store: CheckoutStore, ticketId: string): boolean {
  const ticket = store.tickets.get(ticketId), record = store.get(WORKTREE(ticketId))
  return !!ticket && !liveTicket(ticket) && !!record && !record.removedAt && !record.kept
}

/** The Tickets whose checkout waits for its removal (`checkoutDue`): at a start, those that ended while no floor ran. */
export function checkoutsDue(store: CheckoutStore): string[] {
  return store.keys(WORKTREE).map(name => name.slice(WORKTREE.prefix.length)).filter(ticketId => checkoutDue(store, ticketId))
}

/**
 * Removes the checkout of an ended Ticket once every worker of it ended, never forced (`HcWorktrees.remove`). A checkout git or
 * the facet keeps (uncommitted or untracked files, a detached HEAD, another branch) is left, said on the Ticket (`worktree.kept`)
 * and not tried again. The branch and its commits stay in the repository, where a landing step or a person finds the work.
 * @throws Later while a worker of the Ticket still runs.
 */
export async function removeCheckout(host: CheckoutHost, ticketId: string): Promise<void> {
  const { store, worktrees } = host
  if (!checkoutDue(store, ticketId)) return
  const ticket = store.tickets.get(ticketId)!, record = store.get(WORKTREE(ticketId))!
  const running = ticket.assignments.some(({ id }) => { const binding = store.get(KV.hc.binding(id)); return binding !== undefined && binding.state !== 'ended' })
  if (running) throw new Later(`a worker of Ticket ${ticketId} still runs in ${record.path}`)
  let outcome: HcRemoved
  try { outcome = await worktrees.remove({ repo: record.repo, path: record.path, branch: record.branch }) }
  catch (error) {
    if (!(error instanceof HcPortError && error.kind === 'invalid_params')) throw error
    outcome = { state: 'kept', why: error.message }
  }
  const at = host.iso()
  const kept = outcome.state === 'kept' ? outcome.why : undefined
  store.atomic(() => {
    const current = store.get(WORKTREE(ticketId)) ?? record
    store.set(WORKTREE(ticketId), kept === undefined ? { ...current, removedAt: at } : { ...current, kept })
    store.appendEvent({ type: kept === undefined ? 'worktree.removed' : 'worktree.kept', at, ticket: ticketId,
      data: { path: record.path, branch: record.branch, repo: record.repo, ...kept === undefined ? {} : { why: kept } } })
  })
  if (kept !== undefined) host.log.warn('ticket %s: its checkout %s was left: %s', ticketId, record.path, kept)
}
