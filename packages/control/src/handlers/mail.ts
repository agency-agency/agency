// The steering inbox's methods (`mailbox.ts`): a person leaves a message for a Ticket's running worker and sees where each one
// stands; the worker reads and acknowledges through its own tools, so the control socket and the MCP bridge do one thing.
import { z } from 'zod'
import { UserError } from '@factory-floor/core'
import { leave, list } from '@factory-floor/floor/mailbox'
import type { HandlerDeps } from './port.ts'
import { parse, type ControlHandler } from './router.ts'
import { workerTool } from './work.ts'

const LeaveSchema = z.object({ id: z.string().trim().min(1), text: z.string(), message: z.string().optional() }).strict()
const ListSchema = z.object({ id: z.string().trim().min(1).optional() }).strict()
const AckSchema = z.object({ ids: z.array(z.string().min(1)).min(1).optional() }).strict()
const EmptySchema = z.object({}).strict()

export function mailHandlers(deps: HandlerDeps): Record<string, ControlHandler> {
  const { floor } = deps
  const { store } = floor
  return {
    'inbox.leave': params => {
      const { id, text, message } = parse(LeaveSchema, params)
      const kept = leave({ store, ring: ticket => floor.executor.ring?.(ticket) }, { ticket: id, text, from: 'person', ...message ? { id: message } : {} })
      return { ticket: id, message: kept.message.id, state: kept.state, reused: kept.reused }
    },
    // Each message as it is kept, with its receipts (`rungAt`, `ringUncertain`, `readAt`, `ackedAt`) and where it stands.
    'inbox.ls': params => {
      const { id } = parse(ListSchema, params)
      const tickets = id === undefined ? store.tickets.open() : [store.tickets.get(id) ?? (() => { throw new UserError('unknownTicket') })()]
      return tickets.flatMap(ticket => list(store, ticket).map(message => ({ ticket: ticket.id, ...message })))
    },
    'inbox.read': (params, call) => workerTool(floor, call, 'orchestrator_inbox_read', parse(EmptySchema, params)),
    'inbox.ack': (params, call) => workerTool(floor, call, 'orchestrator_inbox_ack', parse(AckSchema, params)),
  }
}
