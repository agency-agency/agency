// The steering inbox: a person, or the floor itself, leaves a message for a Ticket's running worker; the body is kept once, here,
// and the worker's terminal is typed one constant doorbell line (`DOORBELL`) that says a message waits. The worker reads the
// message through its tool and acknowledges it; until it does, the message is waiting and `needs-me` shows it. The shape is
// Firstmate's inbox and doorbell (`bin/fm-send.sh`, `bin/fm-task-inbox-lib.sh` at dbb3f19, MIT) as a concept only, no code:
// a durable record first, a short ring after it, and the worker's own move marks it taken.
/**
 * What the record says, not what the terminal showed. A message is `queued` once kept, `rung` once its doorbell was typed
 * (the transport's answer, never proof the worker saw it), `read` when the worker's tool returned it, and `delivered` when the
 * worker acknowledged it. A message left for an Assignment that is no longer the Ticket's latest is `superseded`: a retry or a
 * handoff starts its worker from its brief, and an obsolete message never enters it.
 */
import { z } from 'zod'
import { latestAssignment, liveTicket, runningAssignment, UserError, type Ticket } from '@factory-floor/core'
import { family, type Store } from '@factory-floor/store'

/** The one line typed into a worker's terminal when messages wait; it names the tool and the verbs that read and acknowledge. */
export const DOORBELL = 'A message from the agency floor waits for you. Read it with the orchestrator_inbox_read tool (or `agency inbox read`), '
  + 'then acknowledge it with orchestrator_inbox_ack (or `agency inbox ack`).'
/** The longest message the inbox keeps. */
export const MAIL_MAX_CHARS = 8000

export type MailFrom = 'person' | 'floor'
export type MailState = 'queued' | 'rung' | 'read' | 'delivered' | 'superseded'

/** One message of a Ticket's inbox. `seq` orders them; `assignment` is the Assignment whose worker it is for. */
export interface MailMessage {
  id: string
  seq: number
  from: MailFrom
  text: string
  at: string
  assignment: string
  /** When the doorbell that covers it was typed. */
  rungAt?: string
  /** The doorbell's answer was lost: what reached the terminal is unknown, so it is never typed again. */
  ringUncertain?: true
  /** When the worker's tool first returned it. */
  readAt?: string
  /** When the worker acknowledged it. */
  ackedAt?: string
}
export interface Mailbox { messages: MailMessage[] }

/** The inbox of each Ticket, by Ticket ID. */
export const MAILBOX = family<Mailbox, [ticket: string]>('mailbox:')

/** A refusal with a control error kind, as `ReportRefused` is: `conflict` for a state that forbids it, `invalid_params` for a bad request. */
export class MailRefused extends Error {
  constructor(readonly kind: 'conflict' | 'invalid_params', message: string) { super(message) }
}

export const MailRequestSchema = z.object({
  ticket: z.string().trim().min(1),
  text: z.string().trim().min(1).max(MAIL_MAX_CHARS),
  from: z.enum(['person', 'floor']).default('person'),
  /** A caller's own id; leaving the same id with the same text again returns the message already kept. */
  id: z.string().regex(/^[A-Za-z0-9._-]{1,64}$/).optional(),
}).strict()
export type MailRequest = z.input<typeof MailRequestSchema>

/** What the inbox reads and writes. `ring` queues the doorbell of a Ticket whose worker takes input; it runs in the leave's transaction. */
export interface MailHost {
  readonly store: Pick<Store, 'get' | 'set' | 'atomic' | 'tickets'>
  ring?(ticketId: string): void
  now?(): string
}
type Reading = Pick<Store, 'get'>

const nowOf = (host: Pick<MailHost, 'now'>): string => host.now?.() ?? new Date().toISOString()
const messagesOf = (store: Reading, ticketId: string): MailMessage[] => store.get(MAILBOX(ticketId))?.messages ?? []
const save = (store: Pick<Store, 'set'>, ticketId: string, messages: MailMessage[]): void => store.set(MAILBOX(ticketId), { messages })

/** Where `message` stands, given `current`, its Ticket's latest Assignment. */
export function mailState(message: MailMessage, current: string | undefined): MailState {
  if (message.ackedAt !== undefined) return 'delivered'
  if (message.assignment !== current) return 'superseded'
  if (message.readAt !== undefined) return 'read'
  return message.rungAt !== undefined ? 'rung' : 'queued'
}

/** The messages of `ticket` its worker has not acknowledged: those left for its latest Assignment, oldest first. */
export function waiting(store: Reading, ticket: Ticket): MailMessage[] {
  const current = latestAssignment(ticket)?.id
  return messagesOf(store, ticket.id).filter(message => message.ackedAt === undefined && message.assignment === current)
}

/** Messages the doorbell has not covered, for the running Assignment `assignment`. */
export function unrung(store: Reading, ticketId: string, assignment: string): MailMessage[] {
  return messagesOf(store, ticketId).filter(message => message.assignment === assignment && message.ackedAt === undefined
    && message.rungAt === undefined)
}

/** Records that the doorbell covered `ids` at `at`; with `uncertain`, that its answer was lost. */
export function rung(host: Pick<MailHost, 'store' | 'now'>, ticketId: string, ids: string[], uncertain = false): void {
  const at = nowOf(host)
  host.store.atomic(() => {
    save(host.store, ticketId, messagesOf(host.store, ticketId).map(message => ids.includes(message.id) && message.rungAt === undefined
      ? { ...message, rungAt: at, ...uncertain ? { ringUncertain: true as const } : {} } : message))
  })
}

/**
 * Keeps one message for `request.ticket`'s running worker, and queues its doorbell. The record is written before any ring, and a
 * ring that fails changes nothing about it.
 * @throws UserError for an unknown or ended Ticket; MailRefused when it has no running Assignment, or `id` is taken by another text.
 */
export function leave(host: MailHost, request: MailRequest): { message: MailMessage; state: MailState; reused: boolean } {
  const parsed = MailRequestSchema.parse(request)
  return host.store.atomic(() => {
    const ticket = host.store.tickets.get(parsed.ticket)
    if (!ticket) throw new UserError('unknownTicket')
    if (!liveTicket(ticket)) throw new UserError('ticketEnded')
    const running = runningAssignment(ticket)
    if (!running) throw new MailRefused('conflict', `ticket ${ticket.id} has no running worker: a message is left only for a worker that runs`)
    const messages = messagesOf(host.store, ticket.id)
    const taken = parsed.id === undefined ? undefined : messages.find(message => message.id === parsed.id)
    if (taken) {
      if (taken.text !== parsed.text || taken.assignment !== running.id) {
        throw new MailRefused('conflict', `message ${parsed.id} of ticket ${ticket.id} already exists with other text or for another Assignment`)
      }
      return { message: taken, state: mailState(taken, running.id), reused: true }
    }
    // A message without an id is `m<seq>`; a caller's own id may already hold that name, so the sequence steps past it.
    const ids = new Set(messages.map(message => message.id))
    let seq = (messages.at(-1)?.seq ?? 0) + 1
    while (parsed.id === undefined && ids.has(`m${seq}`)) seq++
    const message: MailMessage = { id: parsed.id ?? `m${seq}`, seq, from: parsed.from, text: parsed.text, at: nowOf(host), assignment: running.id }
    save(host.store, ticket.id, [...messages, message])
    host.ring?.(ticket.id)
    return { message, state: mailState(message, running.id), reused: false }
  })
}

/** A Ticket's messages with the state each stands in, oldest first. */
export function list(store: Reading, ticket: Ticket): (MailMessage & { state: MailState })[] {
  const current = latestAssignment(ticket)?.id
  return messagesOf(store, ticket.id).map(message => ({ ...message, state: mailState(message, current) }))
}

/**
 * What the worker's `orchestrator_inbox_read` returns: its unacknowledged messages, which it has now read. Reading twice
 * returns the same messages and keeps the first `readAt`.
 */
export function read(host: Pick<MailHost, 'store' | 'now'>, ticketId: string, assignment: string): MailMessage[] {
  const at = nowOf(host)
  return host.store.atomic(() => {
    const messages = messagesOf(host.store, ticketId)
    const next = messages.map(message => message.assignment === assignment && message.ackedAt === undefined && message.readAt === undefined
      ? { ...message, readAt: at } : message)
    if (next.some((message, index) => message !== messages[index])) save(host.store, ticketId, next)
    return next.filter(message => message.assignment === assignment && message.ackedAt === undefined)
  })
}

/**
 * What the worker's `orchestrator_inbox_ack` records: the messages `ids` (all it has read when none are named) are taken. A message
 * is acknowledged once, only by the worker it was left for, and only after the worker read it.
 * @throws MailRefused for an id that is not this worker's, or not read yet.
 */
export function acknowledge(host: Pick<MailHost, 'store' | 'now'>, ticketId: string, assignment: string, ids?: string[]): string[] {
  const at = nowOf(host)
  return host.store.atomic(() => {
    const mine = messagesOf(host.store, ticketId).filter(message => message.assignment === assignment)
    const chosen = ids === undefined ? mine.filter(message => message.ackedAt === undefined && message.readAt !== undefined) : ids.map(id => {
      const found = mine.find(message => message.id === id)
      if (!found) throw new MailRefused('invalid_params', `message ${id} is not in this worker's inbox`)
      return found
    })
    const unread = chosen.find(message => message.readAt === undefined)
    if (unread) throw new MailRefused('conflict', `message ${unread.id} was not read yet: read the inbox first`)
    const taking = new Set(chosen.filter(message => message.ackedAt === undefined).map(message => message.id))
    if (taking.size) save(host.store, ticketId, messagesOf(host.store, ticketId).map(message => taking.has(message.id) ? { ...message, ackedAt: at } : message))
    return chosen.map(message => message.id)
  })
}
