// Derived from mecattaf/dsh-superagent-prototype@27e244b (MIT), src/app/tools/executor.ts
// Changed: the PR claim goes through the Source kind that reads pull requests (`claim`), not a GitHub deployment, is refused while none is on, and checks the Assignment again after its read (`staleAssignment`, the check the tool host makes before it issues the tools); refusals carry a control error kind (`ReportRefused`); a blocked report needs `human_action`; a worker's report and followed threads queue nothing for a brain; the inbox tools (`orchestrator_inbox_read`, `orchestrator_inbox_ack`, `mailbox.ts`) added; imports re-pointed.
/** Worker tools for reading ticket context, acknowledging requests, managing threads, handing back out-of-scope triggers, and reporting status. */
import { z } from 'zod'
import { latestAssignment, liveTicket, runningAssignment, type EngineForExecutor, type Ticket } from '@factory-floor/core'
import { IM_WORDS } from '@factory-floor/store'
import { acknowledge, read as readMail } from '../../mailbox.ts'
import { readResource, type ResourceHost } from '../resources.ts'
import type { Store } from '@factory-floor/store'
import type { ClaimCheck } from '../../sources/kind.ts'
import type { SourceRegistry } from '../../sources/registry.ts'
import { AcknowledgementSchema, readTool, tool, type Tool } from './tool.ts'

export interface ExecutorToolsHost {
  readonly engine: Pick<EngineForExecutor, 'report' | 'reply' | 'markUnrelated' | 'handback' | 'followForContext'>
  readonly store: Pick<Store, 'tickets' | 'triggers' | 'replyStatus' | 'atomic' | 'get' | 'set'>
  readonly resources: ResourceHost
  /** The Source kinds, one of which may read the pull request a report names. */
  readonly sources: Pick<SourceRegistry, 'claim'>
  sendReplies(): Promise<void>
}

/** A report refused before anything is recorded, by the control protocol's error kind, which the worker's `agency report` exits by. */
export class ReportRefused extends Error {
  constructor(readonly kind: 'conflict' | 'forbidden' | 'unavailable', message: string) { super(message) }
}

/**
 * Why a worker's Assignment may not act for its Ticket, or nothing when it may. The Engine applies a report to the Ticket's
 * running or latest Assignment, so only the worker of that Assignment holds the Ticket's tools: a worker whose Assignment a
 * retry or a handoff replaced has none, and cannot report over its successor.
 */
export function staleAssignment(ticket: Ticket, assignment: string): string | undefined {
  const current = runningAssignment(ticket) ?? latestAssignment(ticket)
  if (current?.id === assignment) return undefined
  return `Assignment ${assignment} is no longer the current one of ticket ${ticket.id}`
    + `${current ? ` (${current.id} is)` : ''}; this worker has no tools. Stop working and end the turn.`
}

/**
 * The worker tools of `ticket`, issued to its current Assignment `assignment`. A report that names a pull request reads it
 * over the network first, so it checks `assignment` again before it records anything.
 */
export function executorTools(host: ExecutorToolsHost, ticket: Ticket, assignment: string): Tool[] {
  const ticketId = ticket.id
  return [
    readTool('Read one page of a resource of this ticket that the resource parameter lists. Follow next_offset, and next_resource where a page names one.',
      (resource, offset, limit, signal) => readResource(host.resources, resource, offset, limit, ticketId, signal)),
    tool({
      name: 'orchestrator_ack',
      description: 'Acknowledge one original human request before substantial work, as the replies section says; it posts as a reply to that message.',
      schema: z.object({
        trigger_id: z.string(),
        text: AcknowledgementSchema.describe(`At most ${IM_WORDS} words; Markdown is supported.`),
      }).strict(),
      execute: async args => {
        const reply = host.engine.reply({ purpose: 'acknowledgement', ticketId, triggerId: args.trigger_id, text: args.text })
        if (reply.status !== 'sent') await host.sendReplies()
        return { trigger_id: args.trigger_id, acknowledgement: host.store.replyStatus(reply.id)!, reused: reply.reused }
      },
    }),
    tool({
      name: 'orchestrator_thread_unrelated',
      description: 'Stop following an attached thread that is not about this ticket, as the work section says; its own threads cannot be dropped.',
      schema: z.object({
        thread: z.string().min(1).describe('The thread key, which trigger/<id> of one of its messages shows as thread, such as <source>:<id>.'),
        reason: z.string().trim().min(1).max(300).describe('One sentence on why the thread is not about this ticket.'),
      }).strict(),
      execute: async args => { host.engine.markUnrelated(ticketId, args.thread, args.reason); return { removed: true, thread: args.thread } },
    }),
    tool({
      name: 'orchestrator_thread_follow',
      description: 'Follow a related thread, such as an Issue or another PR, for context only.',
      schema: z.object({
        thread: z.string().describe('Thread key, such as <source>:<id>.'),
        reason: z.string().trim().min(1).max(300).describe('How it relates, in one sentence.'),
      }).strict(),
      execute: async args => host.store.atomic(() => {
        const at = args.thread.indexOf(':')
        if (at < 1 || at === args.thread.length - 1) throw new Error('A thread key is <source>:<id>')
        const followed = host.engine.followForContext(ticketId, { source: args.thread.slice(0, at), id: args.thread.slice(at + 1) })
        return { followed, thread: args.thread }
      }),
    }),
    tool({
      name: 'orchestrator_trigger_handback',
      description: 'Hand back a message that asks for work beyond this ticket or for another one, for a fresh assessment; once per message. queued is false while another ticket still decides it, and for a message that was never this ticket\'s to decide, such as a bot\'s, which is assessed without it.',
      schema: z.object({
        trigger_id: z.string().min(1),
        reason: z.string().trim().min(1).max(300).describe('One sentence on what it asks for beyond this ticket.'),
      }).strict(),
      execute: async args => ({ trigger_id: args.trigger_id, queued: host.engine.handback(ticketId, args.trigger_id, args.reason) }),
    }),
    tool({
      name: 'orchestrator_inbox_read',
      description: 'Read the messages a person or the floor left for this worker, when the doorbell line says one waits. They stay in the inbox until acknowledged.',
      schema: z.object({}).strict(),
      execute: async () => ({ messages: readMail(host, ticketId, assignment).map(({ id, from, at, text }) => ({ id, from, at, text })) }),
    }),
    tool({
      name: 'orchestrator_inbox_ack',
      description: 'Acknowledge messages you read and acted on or took in; the person sees them as delivered. Without ids, every message you read.',
      schema: z.object({ ids: z.array(z.string().min(1)).min(1).optional().describe('Message ids from orchestrator_inbox_read.') }).strict(),
      execute: async args => ({ acknowledged: acknowledge(host, ticketId, assignment, args.ids) }),
    }),
    tool({
      name: 'orchestrator_report',
      description: 'Report progress, ready, blocked, failed or dropped, as the work and handoff sections say.',
      schema: z.object({
        state: z.enum(['progress', 'ready', 'blocked', 'failed', 'dropped']),
        summary: z.string().min(1),
        human_action: z.string().trim().min(1).max(1000).nullish().describe('One concrete question for a person, also with state=progress; omit to keep the pending one, null to clear it.'),
        question_for_trigger_id: z.string().optional().describe('With human_action: the human message that raised the question, which is asked where that person wrote.'),
        pr_number: z.number().int().positive().nullish().describe('The pull request of this ticket\'s work: its source PR, or one by the floor\'s account from a branch whose last path segment is AGENCY_TICKET_NAME. The ticket then follows it and ends when it merges; omit when the work has no pull request.'),
        reply_to_trigger_id: z.string().optional().describe('The explicit human question this report answers; never for ordinary progress.'),
      }).strict().refine(args => args.state !== 'blocked' || !!args.human_action,
        { message: 'A blocked report names what a person must do (human_action)', path: ['human_action'] }),
      execute: async (args, signal) => {
        const live = (): Ticket => {
          const current = host.store.tickets.get(ticketId)
          if (!current || !liveTicket(current)) throw new ReportRefused('conflict', 'Ticket ended (its PR was closed or its work finished); do not resume it')
          return current
        }
        live()
        let claim: ClaimCheck | undefined
        if (args.pr_number != null) {
          // A Ticket that came from a Source instance claims through it first, among several that read pull requests.
          const claiming = host.sources.claim(host.store.triggers.get(live().origin.triggerId)?.source)
          if (!claiming) throw new ReportRefused('unavailable', 'No Source reads pull requests on this floor: report without pr_number')
          claim = await claiming(args.pr_number, signal)
          // A retry or a handoff may have replaced this Assignment during the read; the Engine would record the report on its successor.
          const stale = staleAssignment(live(), assignment)
          if (stale) throw new ReportRefused('forbidden', stale)
        }
        // Claim the PR and record the report in one transaction, so a refused claim or an invalid report leaves no partial state.
        return host.store.atomic(() => {
          const refused = claim?.(ticketId)
          if (refused) throw new ReportRefused('conflict', refused)
          const report = { state: args.state, summary: args.summary, ...(args.human_action !== undefined ? { question: args.human_action } : {}),
            ...(args.question_for_trigger_id ? { askedBy: args.question_for_trigger_id } : {}),
            ...(args.reply_to_trigger_id ? { answers: args.reply_to_trigger_id } : {}) }
          const updated = host.engine.report(ticketId, report)
          return { reported: true, ...(updated.attention ? { attention: updated.attention } : {}) }
        })
      },
    }),
  ]
}
