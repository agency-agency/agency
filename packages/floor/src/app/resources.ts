// Derived from mecattaf/dsh-superagent-prototype@27e244b (MIT), src/app/resources.ts
// Changed: only the Store-backed resources a worker reads of its own Ticket: no chat or code-host originals, model catalogue or DSH transcripts, and none of the brain's.
/** Serves paginated context resources to orchestrator_read so large bodies stay out of model prompts until requested. */
import { UserError, key, latestReport, reached, threadKey, type Ticket, type Trigger } from '@factory-floor/core'
import { batchOf, inputMessage, triggerMessage, workerSessionId } from '../executor/brief.ts'
import { ASSIGNMENTS, INPUTS, assignmentLine, inputLine, newestPage, preview, textPage, threadCard, ticketDetails, triggerCard, type TicketThread } from './cards.ts'
import { threadTitle } from './views/records.ts'
import { repliedTo, sourceLink } from './links.ts'
import type { SourceRegistry } from '../sources/registry.ts'
import type { PromptVersion, Prompts } from './prompts.ts'
import type { Store } from '@factory-floor/store'

/** Resource descriptors exposed via orchestrator_read: what a worker may read for its own ticket. */
export const RESOURCES: readonly { name: string; holds: string }[] = [
  { name: 'thread/<key>', holds: 'one thread: its label and link, its tickets and latest decisions, and its triggers, newest first' },
  { name: 'ticket/<id>', holds: 'a ticket\'s card, the trigger, decision and threads it is tied to, its latest assignments with the start of each '
    + 'report, and its inputs, newest first' },
  { name: 'ticket/<id>/assignment', holds: 'its assignment text' },
  { name: 'ticket/<id>/assignments', holds: 'its assignments, newest first, with the start of each report' },
  { name: 'ticket/<id>/inputs', holds: 'its inputs, newest first' },
  { name: 'ticket/<id>/result', holds: 'its latest report' },
  { name: 'ticket/<id>/report/<id>', holds: 'the report of one of its assignments' },
  { name: 'ticket/<id>/input/<id>', holds: 'one input it was delivered' },
  { name: 'trigger/<id>', holds: 'a trigger\'s text, where it went, the message it replies to and the messages around it on its thread' },
  { name: 'prompts/<revision>', holds: 'one prompt version by number, or current, the one the reader works under' },
]
export const resourceGrammar = (): string => RESOURCES
  .map(resource => `${resource.name}: ${resource.holds}`).join('; ')

export interface ResourceHost {
  readonly store: Pick<Store, 'get' | 'settings' | 'triggers' | 'tickets' | 'threads' | 'read' | 'decisions' | 'replyStatus'>
  /** The Sources, which name the Trigger a trigger replies to. */
  readonly sources: Pick<SourceRegistry, 'repliesTo'>
  readonly prompts: Pick<Prompts, 'current' | 'version'>
  /** The prompt version a reader (`worker-<ticket>`) works under. */
  promptVersion(sessionId: string): PromptVersion
  /** Whether a reader may read `revision` (the revision it works under now or any revision it worked under before). */
  mayRead(sessionId: string, revision: number): boolean
}
interface Read {
  host: ResourceHost; resource: string; rest: string; offset: number; limit?: number
  sessionId: string; ticketId: string; signal?: AbortSignal
}
type Route = readonly [name: string, read: (read: Read) => unknown]

const text = ({ resource, offset, limit }: Read, body: string) => textPage(resource, body, offset, limit ?? 4000)
function list<T>({ offset, limit }: Read, fetch: (offset: number, count: number) => T[]) {
  const size = Math.min(limit ?? 20, 50)
  const items = fetch(offset, size + 1)
  return { items: items.slice(0, size), next_offset: items.length > size ? offset + size : null }
}
/** Check whether a worker's ticket is authorized to read a trigger (via delivery, ticket origin, or followed thread). */
const readable = (host: ResourceHost, ticket: Ticket, trigger: Trigger): boolean => reached(ticket, trigger, key => host.store.threads.get(key))
  || ticket.origin.triggerIds.includes(trigger.id) || trigger.threads.some(ref => ticket.follows?.some(follow => follow.thread === threadKey(ref)))
const trigger = (host: ResourceHost, id: string, ticketId: string): Trigger => {
  const found = host.store.triggers.get(id)
  if (!found) throw new UserError('unknownTrigger')
  const ticket = host.store.tickets.get(ticketId)
  if (!ticket || !readable(host, ticket, found)) throw new UserError('notReached')
  return found
}
const triggerLine = (trigger: Trigger) => ({ trigger_id: trigger.id, actor: trigger.actor.id, human: trigger.human, at: trigger.at,
  preview: preview(trigger.text), chars: trigger.text.length, read: `trigger/${trigger.id}` })
const ROUTES: readonly Route[] = [
  ['thread/', read => {
    const { host, rest, ticketId } = read
    const thread = host.store.threads.get(rest)
    const ticket = host.store.tickets.get(ticketId)
    // A worker may only read threads its own ticket subscribes to or follows, and cannot inspect other tickets or decisions on a shared thread.
    if (!thread || !(thread.subscriptions.includes(ticketId) || ticket?.follows?.some(follow => follow.thread === rest))) {
      throw new Error('Unknown or inaccessible thread')
    }
    const { store } = host
    const { read: _read, tickets: _tickets, ...card } = threadCard(thread, threadTitle(store, thread))
    return { ...card, ...list(read, (offset, count) => store.read.threadPage(thread.key, offset, count).map(triggerLine)) }
  }],
  // A worker may read only its current prompt revision and revisions it previously worked under.
  ['prompts/', read => {
    const { host, resource, rest, sessionId } = read
    const prompts = host.prompts
    const bound = host.promptVersion(sessionId)
    const version = rest === 'current' ? bound
      : /^\d+$/.test(rest) ? (Number(rest) === 0 && prompts.current().revision === 0 ? prompts.current() : prompts.version(Number(rest))) : undefined
    if (!version || !host.mayRead(sessionId, version.revision)) throw new Error('Unknown or inaccessible prompt version')
    return text({ ...read, resource: rest === 'current' ? `prompts/${version.revision}` : resource }, JSON.stringify(version))
  }],
  ['trigger/', async read => {
    const { host, rest, ticketId, offset } = read
    if (!rest || rest.includes('/')) throw new Error('Unknown context resource')
    const found = trigger(host, rest, ticketId)
    // Redact decision IDs, other tickets, and unreachable neighbour triggers when a worker reads a trigger.
    const ticket = host.store.tickets.get(ticketId)!
    const shown = (item: Trigger | undefined) => item && readable(host, ticket, item) ? item : undefined
    const disposition = host.store.triggers.disposition(found.id)
    const visible = disposition && { ...disposition, decisionId: undefined, fanout: disposition.fanout.filter(id => id === ticket.id) }
    // Omit card preview and self-reference because this resource returns the full text.
    const { preview: _preview, chars: _chars, read: _read, ...card } = triggerCard(found, visible)
    const parent = shown(repliedTo(host, found))
    const neighbours = host.store.read.neighbours(threadKey(found.threads[0]!), found.at, found.id)
    const around = { before: shown(neighbours.before), after: shown(neighbours.after) }
    return { ...card, ...sourceLink(found), acknowledgement: host.store.replyStatus(key('ack', found.id)) ?? 'not_requested',
      ...(offset === 0 ? {
        ...parent ? { replied_to: triggerLine(parent) } : {},
        around: { ...around.before ? { before: triggerLine(around.before) } : {}, ...around.after ? { after: triggerLine(around.after) } : {} },
      } : {}),
      ...text(read, found.text) }
  }],
  ['ticket/', async read => {
    const { host, resource, rest, ticketId } = read
    const [id, section, part, ...more] = rest.split('/')
    if (!id || more.length) throw new Error('Unknown context resource')
    if (ticketId !== id) throw new Error('Ticket does not belong to this worker')
    const ticket = host.store.tickets.get(id)
    if (!ticket) throw new UserError('unknownTicket')
    if (section === undefined) {
      // Merge subscribed threads (including context-only subscriptions) and source-bound threads without duplicates.
      const bound = new Set((ticket.follows ?? []).map(follow => follow.thread))
      const subscribed = host.store.read.subscribedThreads().filter(thread => thread.subscriptions.includes(id))
      const marked = (key: string, context: boolean): TicketThread =>
        ({ thread: key, ...context ? { context: true } : {}, ...bound.has(key) ? { bound: true } : {} })
      const threads = [...subscribed.map(thread => marked(thread.key, !!thread.context?.includes(id))),
        ...[...bound].filter(key => !subscribed.some(thread => thread.key === key)).map(key => marked(key, false))]
      return ticketDetails(ticket, threads, batchOf(host, ticket), true)
    }
    if (section === 'assignments' || section === 'inputs') {
      if (part !== undefined) throw new Error('Unknown context resource')
      const size = Math.min(read.limit ?? (section === 'assignments' ? ASSIGNMENTS : INPUTS), 50)
      const { items, next_offset } = section === 'assignments'
        ? newestPage(ticket.assignments, read.offset, size, item => assignmentLine(ticket, item), resource)
        : newestPage(ticket.inputs, read.offset, size, input => inputLine(ticket, input, true), resource)
      return { items, next_offset: next_offset ?? null }
    }
    let body: string
    if (section === 'input' && part) {
      // Render the input on demand with its resolved source link, matching either its short key or full input ID.
      const input = ticket.inputs.find(item => key(item.id) === part || item.id === part)
      const trigger = input?.kind === 'trigger' ? host.store.triggers.get(input.triggerId) : undefined
      const card = trigger && input?.kind === 'trigger' ? triggerMessage(trigger, sourceLink(trigger), input.note) : undefined
      const message = input && inputMessage(input, card)
      if (message === undefined) throw new Error('Unknown ticket input')
      body = message
    } else if (section === 'report' && part) {
      const report = ticket.assignments.find(item => item.id === part)?.report
      if (!report) throw new Error('Unknown assignment report')
      body = report.summary
    } else if (part !== undefined) throw new Error('Unknown context resource')
    else if (section === 'assignment') body = ticket.execution?.assignment ?? ''
    else if (section === 'result') body = latestReport(ticket)?.summary ?? ''
    else throw new Error('Unknown context resource')
    return text(read, body)
  }],
]

/** Read a paginated resource for a ticket's worker. */
export async function readResource(host: ResourceHost, resource: string, offset: number, limit: number | undefined, ticketId: string,
  signal?: AbortSignal) {
  const name = resource
  const route = ROUTES.find(([route]) => route.endsWith('/') ? name.startsWith(route) : name === route)
  if (!route) throw new Error('Unknown context resource')
  const sessionId = workerSessionId(ticketId)
  const rest = route[0].endsWith('/') ? name.slice(route[0].length) : ''
  return route[1]({ host, resource: name, rest, offset, sessionId, ...limit ? { limit } : {}, ticketId,
    ...signal ? { signal } : {} })
}
