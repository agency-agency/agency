// Derived from mecattaf/dsh-superagent-prototype@27e244b (MIT), src/app/tools/executor.ts
// Changed: the PR claim goes through the Source kind that reads pull requests (`claim`), not a GitHub deployment, and is refused while none is on; a blocked report needs `human_action`; the brain is told through `BrainInbox`; imports re-pointed.
/** Worker tools for reading ticket context, acknowledging requests, managing threads, handing back out-of-scope triggers, and reporting status. */
import { z } from 'zod'
import { latestAssignment, liveTicket, runningAssignment, type EngineForExecutor, type Ticket } from '@factory-floor/core'
import { IM_WORDS } from '@factory-floor/store'
import { readResource, type ResourceHost } from '../resources.ts'
import type { Store } from '@factory-floor/store'
import { reportRelay, threadFollowedNotice } from '../notices.ts'
import type { BrainInbox } from '../brain-inbox.ts'
import type { SourceRegistry } from '../../sources/registry.ts'
import { AcknowledgementSchema, readTool, tool, type Tool } from './tool.ts'

export interface ExecutorToolsHost {
  readonly engine: Pick<EngineForExecutor, 'report' | 'reply' | 'markUnrelated' | 'handback' | 'followForContext'>
  readonly store: Pick<Store, 'tickets' | 'replyStatus' | 'atomic'>
  /** The brain's inbox, which hears of a worker's reports and followed threads. */
  readonly brain: Pick<BrainInbox, 'relay' | 'notify'>
  readonly resources: ResourceHost
  /** The Source kinds, one of which may read the pull request a report names. */
  readonly sources: Pick<SourceRegistry, 'claim'>
  sendReplies(): Promise<void>
}

/**
 * The worker tools of `ticket`. `assignment` is the one the tools were issued to: a report that claims a pull request awaits the
 * network, so it checks again afterwards that this is still the Ticket's current Assignment.
 */
export function executorTools(host: ExecutorToolsHost, ticket: Ticket, assignment?: string): Tool[] {
  const ticketId = ticket.id
  return [
    readTool('Read one page of a resource of this ticket that the resource parameter lists. Follow next_offset, and next_resource where a page names one.',
      true, (resource, offset, limit, signal) => readResource(host.resources, resource, offset, limit, ticketId, signal)),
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
        if (followed) host.brain.notify(...threadFollowedNotice(ticketId, args.thread, args.reason))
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
        const live = () => {
          const current = host.store.tickets.get(ticketId)
          if (!current || !liveTicket(current)) throw new Error('Ticket ended (its PR was closed or its work finished); do not resume it')
          return current
        }
        live()
        let claim: ((ticketId: string) => string | undefined) | undefined
        if (args.pr_number != null) {
          const claiming = host.sources.claim()
          if (!claiming) throw new Error('No Source reads pull requests on this floor: report without pr_number')
          claim = await claiming(args.pr_number, signal)
          // The read took a while: a retry or handoff may have replaced this worker's Assignment, whose report must not reach its successor.
          const now = live()
          const held = runningAssignment(now) ?? latestAssignment(now)
          if (assignment && held?.id !== assignment) throw new Error(`Assignment ${assignment} is no longer the current one of this ticket; stop working and end the turn`)
        }
        // Claim the PR, record the report and queue the relay atomically so a refused claim or an invalid report leaves no partial state, and a recorded report always reaches the brain.
        return host.store.atomic(() => {
          const refused = claim?.(ticketId)
          if (refused) throw new Error(refused)
          const report = { state: args.state, summary: args.summary, ...(args.human_action !== undefined ? { question: args.human_action } : {}),
            ...(args.question_for_trigger_id ? { askedBy: args.question_for_trigger_id } : {}),
            ...(args.reply_to_trigger_id ? { answers: args.reply_to_trigger_id } : {}) }
          const updated = host.engine.report(ticketId, report)
          const relay = reportRelay(updated, report)
          if (relay) host.brain.relay(relay.id, relay.text)
          const notification = relay ? 'orchestrator' : 'internal_only'
          return { reported: true, notification, ...(updated.attention ? { attention: updated.attention } : {}) }
        })
      },
    }),
  ]
}
