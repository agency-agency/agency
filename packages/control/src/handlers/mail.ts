// The steering inbox's methods (`mailbox.ts`): a person leaves a message for a Ticket's running worker and sees where each one
// stands; the worker reads and acknowledges through its own tools, so the control socket and the MCP bridge do one thing.
import { z } from 'zod'
import { UserError } from '@factory-floor/core'
import { leave, list } from '@factory-floor/floor/mailbox'
import { ControlError } from '@agency/rpc'
import type { HandlerDeps } from './port.ts'
import { parse, type ControlHandler, type HandlerCall } from './router.ts'

const LeaveSchema = z.object({ id: z.string().trim().min(1), text: z.string(), message: z.string().optional() }).strict()
const ListSchema = z.object({ id: z.string().trim().min(1).optional() }).strict()
const AckSchema = z.object({ ids: z.array(z.string().min(1)).min(1).optional() }).strict()
const EmptySchema = z.object({}).strict()

export function mailHandlers(deps: HandlerDeps): Record<string, ControlHandler> {
  const { floor } = deps
  const { store } = floor
  /** One of the worker's own inbox tools, called as the worker. */
  const asWorker = async (tool: string, args: unknown, call: HandlerCall): Promise<unknown> => {
    if (call.identity.role !== 'worker') throw new ControlError('forbidden', 'only a worker reads or acknowledges its inbox')
    const found = floor.tools.toolsFor(call.identity).find(item => item.name === tool)
    if (!found) {
      const { none } = floor.tools.list(call.identity)
      throw new ControlError('forbidden', none ?? `worker ${call.identity.worker} may not use ${tool} on ticket ${call.identity.ticket}`)
    }
    return { ticket: call.identity.ticket, ...(await found.execute(found.schema.parse(args), call.signal) as Record<string, unknown>) }
  }
  return {
    'inbox.leave': params => {
      const { id, text, message } = parse(LeaveSchema, params)
      const kept = leave({ store, ring: ticket => floor.executor.ring?.(ticket) }, { ticket: id, text, from: 'person', ...message ? { id: message } : {} })
      return { ticket: id, message: kept.message.id, state: kept.state, reused: kept.reused }
    },
    'inbox.ls': params => {
      const { id } = parse(ListSchema, params)
      const tickets = id === undefined ? store.tickets.open() : [store.tickets.get(id) ?? (() => { throw new UserError('unknownTicket') })()]
      return tickets.flatMap(ticket => list(store, ticket).map(({ id: message, seq, from, at, state, text }) => ({ ticket: ticket.id, id: message, seq, from, at, state, text })))
    },
    'inbox.read': async (params, call) => asWorker('orchestrator_inbox_read', parse(EmptySchema, params), call),
    'inbox.ack': async (params, call) => asWorker('orchestrator_inbox_ack', parse(AckSchema, params), call),
  }
}
