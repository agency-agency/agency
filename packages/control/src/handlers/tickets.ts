// The Ticket methods. A person or the brain ends a Ticket only with a closure reason (`closure.ts`, `<reason>[:<target>]`
// in the Ticket's end reason); a handoff ends the current Assignment and runs the Ticket under another recipe; a block and
// its resolution set and clear the Ticket's open question, and tell its worker through a person's message.
import { z } from 'zod'
import { canRetry, key, latestAssignment, liveTicket, latestReport, ticketStage, UserError, type Ticket } from '@factory-floor/core'
import { KV } from '@factory-floor/store'
import { ticketAgency } from '@factory-floor/floor/agency'
import { encodeClosure, validateClosure } from '@factory-floor/floor/closure'
import { say } from '@factory-floor/floor/sources/direct'
import type { CallerIdentity } from '@factory-floor/floor/runtime-types'
import { ControlError } from '@agency/rpc'
import type { HandlerDeps } from './port.ts'
import { parse, type ControlHandler } from './router.ts'

/** The most Tickets `ticket.ls` lists, newest first. */
const LIST_MAX = 500
/** The events `ticket.show` includes, newest last. */
const SHOW_EVENTS = 100

const Id = z.string().trim().min(1)
const ListSchema = z.object({ open: z.boolean().optional(), agency: z.string().trim().min(1).optional(), limit: z.number().int().min(1).max(LIST_MAX).optional() }).strict()
const ShowSchema = z.object({ id: Id }).strict()
const NoteSchema = z.object({ id: Id, text: z.string().trim().min(1).max(8000) }).strict()
const RetrySchema = z.object({ id: Id, recipe: z.string().trim().min(1).optional() }).strict()
/** `reason` stays a plain string here, so a missing or unknown one is refused by `validateClosure` with its own code. */
const CloseSchema = z.object({ id: Id, reason: z.string().optional(), target: z.string().optional() }).strict()
const HandoffSchema = z.object({ id: Id, to: z.string().trim().min(1) }).strict()
const BlockSchema = z.object({ id: Id, on: z.string().trim().min(1).max(200), why: z.string().trim().min(1).max(1000) }).strict()
const ResolveSchema = z.object({ id: Id, text: z.string().trim().min(1).max(8000).optional() }).strict()

/** One Ticket as `ticket.ls` lists it. */
function row(ticket: Ticket) {
  const stage = ticketStage(ticket)
  const assignment = latestAssignment(ticket)
  const report = latestReport(ticket)
  return { id: ticket.id, title: ticket.title, agency: ticketAgency(ticket), ...stage, ...ticket.ended ? { ended: ticket.ended } : {},
    ...assignment ? { assignment: { id: assignment.id, state: assignment.state } } : {},
    ...report ? { report: { state: report.state, summary: report.summary, at: report.at } } : {},
    ...ticket.attention ? { attention: ticket.attention.question } : {}, updatedAt: ticket.updatedAt }
}

const by = (identity: CallerIdentity) => identity.role === 'brain' ? identity.worker : 'person'

export function ticketHandlers(deps: HandlerDeps): Record<string, ControlHandler> {
  const { floor } = deps
  const { store, engine } = floor
  /** The open Ticket `id`. */
  const open = (id: string): Ticket => {
    const ticket = store.tickets.get(id)
    if (!ticket) throw new UserError('unknownTicket')
    if (!liveTicket(ticket)) throw new UserError('ticketEnded')
    return ticket
  }
  /** A recipe the floor knows. */
  const recipe = (name: string): string => {
    if (!Object.hasOwn(floor.machine.recipes, name)) {
      throw new ControlError('invalid_params', `no recipe ${name}`, { hint: `recipes: ${Object.keys(floor.machine.recipes).join(', ') || 'none'}` })
    }
    return name
  }
  /** The executor's reroute, which a recipe change needs. */
  const reroute = (): NonNullable<typeof floor.executor.reroute> => {
    const change = floor.executor.reroute?.bind(floor.executor)
    if (!change) throw new ControlError('unavailable', 'this floor\'s executor cannot change the recipe of a Ticket')
    return change
  }
  const event = (type: string, ticket: string, data: Record<string, unknown>) => {
    store.appendEvent({ type, at: new Date().toISOString(), ticket, data })
  }
  return {
    'ticket.ls': params => {
      const { open: only, agency, limit } = parse(ListSchema, params)
      const tickets = (only ? store.tickets.open() : store.tickets.list()).filter(ticket => agency === undefined || ticketAgency(ticket) === agency)
      return tickets.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)).slice(0, limit ?? 100).map(row)
    },
    'ticket.show': params => {
      const { id } = parse(ShowSchema, params)
      const ticket = store.tickets.get(id)
      if (!ticket) throw new UserError('unknownTicket')
      const assignment = latestAssignment(ticket)
      const binding = assignment ? store.get(KV.hc.binding(assignment.id)) : undefined
      const events = (store.db.prepare(`SELECT seq, at, type, value FROM (SELECT * FROM event WHERE ticket = ? ORDER BY seq DESC LIMIT ?)
        ORDER BY seq`).all(id, SHOW_EVENTS) as { seq: number; at: string; type: string; value: string }[])
        .map(item => ({ seq: item.seq, at: item.at, type: item.type, data: JSON.parse(item.value) as unknown }))
      const { tokenSha256: _token, ...shown } = binding ?? {}
      // Every Assignment's hc binding, oldest first, so a relaunched Ticket shows how each earlier worker ended (its verdict).
      const bindings = ticket.assignments.flatMap(item => {
        const found = store.get(KV.hc.binding(item.id))
        if (!found) return []
        const { tokenSha256: _sha, ...rest } = found
        return [{ assignment: item.id, ...rest }]
      })
      return { ticket, ...binding ? { binding: shown } : {}, bindings, events }
    },
    'ticket.note': params => {
      const { id, text } = parse(NoteSchema, params)
      const ticket = engine.note(id, text)
      return { ticket: ticket.id, undelivered: ticket.undelivered.length }
    },
    'ticket.retry': params => {
      const { id, recipe: name } = parse(RetrySchema, params)
      const change = name === undefined ? undefined : (recipe(name), reroute())
      const ticket = store.atomic(() => {
        if (!canRetry(open(id))) throw new UserError('notRetryable')
        change?.(id, name!)
        return engine.retryTicket(id)
      })
      return { ticket: ticket.id, assignment: latestAssignment(ticket)!.id, ...name ? { recipe: name } : {} }
    },
    'ticket.close': params => {
      const { id, reason, target } = parse(CloseSchema, params)
      const closure = encodeClosure(validateClosure(reason, target))
      open(id)
      const ticket = engine.stopTicket(id, closure)
      return { ticket: ticket.id, ended: ticket.ended }
    },
    'ticket.handoff': (params, call) => {
      const { id, to } = parse(HandoffSchema, params)
      const closure = encodeClosure({ reason: 'handed_off_to', target: recipe(to) })
      const change = reroute()
      const ticket = store.atomic(() => {
        const current = open(id)
        const from = latestAssignment(current)
        // The current Assignment ends as a retry ends it: an Executor's own failed report makes the Ticket retryable.
        if (!canRetry(current)) engine.report(id, { state: 'failed', summary: `A person handed this Ticket off to the recipe ${to}.` })
        change(id, to)
        const retried = engine.retryTicket(id)
        event('ticket.handoff', id, { to, closure, by: by(call.identity), ...from ? { from: from.id } : {}, assignment: latestAssignment(retried)!.id })
        return retried
      })
      return { ticket: ticket.id, assignment: latestAssignment(ticket)!.id, recipe: to, closure }
    },
    'ticket.block': (params, call) => {
      const { id, on, why } = parse(BlockSchema, params)
      const question = `Blocked on ${on}: ${why}`
      const ticket = store.atomic(() => {
        const current = open(id)
        const at = new Date().toISOString()
        current.attention = { id: key('attention', id, question, at), question }
        current.updatedAt = at
        store.tickets.save(current)
        event('ticket.blocked', id, { on, why, by: by(call.identity) })
        return current
      })
      const told = say(floor, { text: `${question}\nHold this work until a person resolves it.`, to: id, by: by(call.identity) })
      return { ticket: ticket.id, attention: ticket.attention, trigger: told.trigger }
    },
    'ticket.resolve': (params, call) => {
      const { id, text } = parse(ResolveSchema, params)
      const question = store.atomic(() => {
        const current = open(id)
        if (!current.attention) throw new ControlError('conflict', `ticket ${id} has no open question`)
        const asked = current.attention.question
        delete current.attention
        current.updatedAt = new Date().toISOString()
        store.tickets.save(current)
        event('ticket.resolved', id, { question: asked, by: by(call.identity), ...text ? { text } : {} })
        return asked
      })
      const told = text === undefined ? undefined : say(floor, { text, to: id, by: by(call.identity) })
      return { ticket: id, resolved: question, ...told ? { trigger: told.trigger } : {} }
    },
  }
}
