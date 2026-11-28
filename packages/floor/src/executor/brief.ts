// Derived from mecattaf/dsh-superagent-prototype@27e244b (MIT), src/executor/dsh.ts
// Changed: only the pure helpers, plus `composeBrief` and `inherited` from src/executor/dshd.ts; the brief is the Markdown template prompts/brief.md filled from the Ticket and the worker's directory (a lane brief, not one line of JSON) and tells an hc worker to end with a report.
import { delimiter, join } from 'node:path'
import { z } from 'zod'
import { key, threadKey, type AssessmentOutcome, type Execution, type Mandate, type PolicyEffect, type Ticket, type TicketInput,
  type Trigger } from '@factory-floor/core'
import type { Store } from '@factory-floor/store'
import type { Settings } from '../policy.ts'
import { executionRoot } from '../app/execution-environment.ts'
import { fillTemplate, promptTemplate } from '../app/skill-files.ts'

/** Returns the worker session ID (`worker-<ticketId>`) for a ticket, which keys a worker's resource page cache. */
export const workerSessionId = (ticketId: string): string => `worker-${ticketId}`
const PASSING = new RegExp(['ECONNRESET', 'ECONNREFUSED', 'ETIMEDOUT', 'EAI_AGAIN', 'ENOTFOUND', 'EPIPE', 'UND_ERR', 'socket hang up', 'fetch failed',
  'network error', 'overloaded', 'rate limit', '\\b(?:408|429|50[0-4])\\b'].join('|'), 'i')
/**
 * True when an error represents a transient network or model-provider failure: an HTTP 408, 429, or 5xx status, or a
 * connection that was refused, reset, timed out, or could not resolve its host.
 */
export function transient(error: unknown): boolean {
  const status = (error as { status?: unknown } | undefined)?.status
  if (typeof status === 'number') return status === 408 || status === 429 || status >= 500
  const text = error instanceof Error ? `${error.name} ${error.message} ${String((error as { code?: unknown }).code ?? '')}` : String(error)
  return PASSING.test(text)
}
/** Schema for a short lowercase kebab-case English ticket worktree name (1–4 words, at most 32 characters). */
export const WorktreeNameSchema = z.string().max(32).regex(/^[a-z]+(?:-[a-z0-9]+){0,3}$/, 'Use 1–4 short English words in lowercase kebab-case, at most 32 characters').describe('Meaningful short English ticket name, e.g. fix-plan-color. Translate Chinese titles into English; no Chinese, pinyin or generic ticket names. 1–4 lowercase words in kebab-case, at most 32 characters.')
/** Appends a stable 12-character ticket ID suffix to a validated English worktree name. */
const ticketWorktreeName = (name: string, id: string): string => `${WorktreeNameSchema.parse(name)}-${id.slice(0, 12)}`
/** Looks up a ticket's origin trigger in Store. */
export const sourceTrigger = (host: { store: Pick<Store, 'triggers'> }, ticket: Ticket): Trigger | undefined =>
  host.store.triggers.get(ticket.origin.triggerId)

/**
 * Returns additional mandate instructions for a worker beyond the request: for work accepted proactively under
 * rules (`strength === 'inferred'`), restricts authorization to small internal changes within the rule scope; returns `''` for explicit requests.
 */
export function mandateInstructions(mandate: Pick<Mandate, 'strength'>): string {
  return mandate.strength === 'inferred' ? 'This ticket has limited proactive authorization. Independently verify that it is a small change '
    + 'internal to one module within the accepted rule scope. If it requires public-interface or behavior changes, new interaction, product '
    + 'decisions or clarification, stop and report dropped; do not expand scope.' : ''
}
/** Builds a newly accepted ticket's Execution metadata: its worktree name, workspace directory, and assignment text. */
export function ticketExecution(ticket: Ticket, outcome: Extract<AssessmentOutcome, { kind: 'accept' }>, settings: Settings,
  stateDir: string): Execution {
  const name = ticketWorktreeName(outcome.name ?? '', ticket.id)
  const note = outcome.note ? `\nRouting note (not the source request): ${outcome.note}` : ''
  const ruleIds = ticket.mandate.basis.rules
  const rules = settings.policy.rules.filter(rule => ruleIds?.includes(rule.id))
    .map(rule => `\n- ${rule.name} (${rule.id}): ${rule.instruction}`).join('')
  const precedence = rules ? `\nMatched rules; their procedure and communication instructions take precedence over the default acknowledgement and messaging policy for this ticket:${rules}` : ''
  // The origin trigger is delivered alongside the assignment, so `assignment` omits the trigger text.
  const assignment = ticket.mandate.strength === 'inferred' && ruleIds
    ? `Proactively accepted under ${ruleIds.join(', ')}. Scope: ${outcome.scope}.${precedence}${note}`
    : note.trim()
  return { name, directory: join(executionRoot(settings, stateDir), name), assignment }
}
/** Character limit for inline trigger text in worker messages; longer text is read via its resource. */
const TRIGGER_CHARS = 600
/** Returns `text` up to `limit` characters, or a truncated preview with total character count and the resource path to read the full text. */
const capped = (text: string, limit: number, read: string) =>
  text.length <= limit ? { text } : { text: `${text.slice(0, limit)}…`, chars: text.length, read }
/**
 * Formats a Trigger for worker delivery: author, thread, timestamp, text up to `TRIGGER_CHARS`, source message link,
 * optional routing note, and a preview of the replied-to message when the worker has not yet seen it.
 */
export function triggerMessage(trigger: Trigger, link: { source_url?: string; source_url_read?: string }, note?: string, repliesTo?: Trigger) {
  return { trigger_id: trigger.id, from: trigger.actor.id, thread: threadKey(trigger.threads[0]!), at: trigger.at,
    ...capped(trigger.text, TRIGGER_CHARS, `trigger/${trigger.id}`), ...link, ...(note ? { routing_note: note } : {}),
    ...(repliesTo ? { replies_to: { trigger_id: repliesTo.id, preview: repliesTo.text.replace(/\s+/g, ' ').slice(0, 160) } } : {}) }
}
/** Formats a peer trigger from the ticket's acceptance batch with author, timestamp, 160-character preview, and read resource path. */
export const batchLine = (trigger: Trigger) => ({ trigger_id: trigger.id, from: trigger.actor.id, at: trigger.at,
  preview: trigger.text.replace(/\s+/g, ' ').slice(0, 160), read: `trigger/${trigger.id}` })
/** Returns the other triggers in a ticket's origin batch (excluding the primary `origin.triggerId`), oldest first. */
export const batchOf = (host: { store: Pick<Store, 'triggers'> }, ticket: Ticket): Trigger[] => ticket.origin.triggerIds
  .filter(id => id !== ticket.origin.triggerId).flatMap(id => host.store.triggers.get(id) ?? [])
const RESUMED = 'This ticket ended earlier and the message that follows, on its thread, resumed it under the same mandate. If it asks for '
  + 'more within the original scope, inspect the worktree, git history and PR state and continue; if it asks for work beyond that scope or '
  + 'for another ticket, hand it back with orchestrator_trigger_handback and report dropped; if it needs nothing, such as thanks, '
  + 'report dropped without a message. Report ready when the follow-up is done. Do not repeat completed work.'
/** Formats a policy-change input for the worker; inputs recorded before `effect` existed fall back to a general notice. */
function policyMessage(effect?: PolicyEffect): string {
  if (!effect) return 'Policy change: the access or admission rules changed. Check that the remaining work stays within the assignment.'
  return ['Policy change:',
    ...(effect.rules ?? []).map(rule => rule.change === 'disabled'
      ? `Rule ${rule.name} (${rule.id}), which this ticket was accepted under, no longer applies: finish only a change within it, or report dropped.`
      : `Rule ${rule.name} (${rule.id}), which this ticket was accepted under, changed. Keep the remaining work within it as it reads now: ${rule.instruction}`),
    ...effect.proactive === false ? ['Work inferred from a rule is no longer accepted, as the accept mode is no longer auto: finish only '
      + 'what is in progress within the assignment, or report dropped, and take on nothing new.'] : [],
    ...effect.requesterAllowed === false ? [`The sender this ticket is for, ${effect.requester ? `${effect.requester.id} on ${effect.requester.source}` : 'who '
      + 'asked for it'}, may no longer start work here: finish the assignment within its scope, and take no new requests from them on it.`] : []].join('\n')
}
/** Resource path under which a worker reads the full text of a ticket input. */
export const inputResource = (ticketId: string, inputId: string): string => `ticket/${ticketId}/input/${key(inputId)}`
/**
 * Formats a ticket input for worker delivery: a `trigger` rendered via `trigger` (or by its ID and read path when absent),
 * a `policy-changed` notice, a `resumed` notice, an orchestrator `note`, or a `text` input as written.
 * Returns `undefined` for `reopen` inputs, which are historical only.
 */
export function inputMessage(input: TicketInput, trigger?: object): string | undefined {
  // Mark triggers arriving on context-only subscriptions so the worker knows they are not addressed to the ticket.
  if (input.kind === 'trigger') return JSON.stringify({ ...trigger ?? { trigger_id: input.triggerId, read: `trigger/${input.triggerId}` },
    ...input.context ? { context: true } : {} })
  if (input.kind === 'policy-changed') return policyMessage(input.effect)
  if (input.kind === 'resumed') return RESUMED
  if (input.kind === 'note') return `Note from the orchestrator, for context only: ${input.text}`
  return input.kind === 'text' ? input.text : undefined
}

/** Whether a PATH entry lies in the Nix store, where each path holds one build that a garbage collection may delete. */
const inStore = (entry: string): boolean => entry === '/nix/store' || entry.startsWith('/nix/store/')
/**
 * The values of `names` in this process's environment, for a worker that starts from an empty one; names that are not set
 * are left out. `PATH` keeps only its entries outside the Nix store, and none at all when every entry is in it: a terminal
 * relaunched after a restart may outlive a garbage collection that deleted a store path, while a profile link follows each
 * switch. `dropped` hears of the entries left out.
 */
export function inherited(names: readonly string[], env: NodeJS.ProcessEnv = process.env, dropped: (entries: string[]) => void = () => {}): Record<string, string> {
  return Object.fromEntries(names.flatMap(name => {
    const value = env[name]
    if (value === undefined) return []
    if (name !== 'PATH') return [[name, value]]
    const entries = value.split(delimiter), kept = entries.filter(entry => !inStore(entry))
    if (kept.length < entries.length) dropped(entries.filter(inStore))
    return kept.length ? [[name, kept.join(delimiter)]] : []
  }))
}
const RETRIED = 'A person retried this ticket. Continue the assignment from the current directory and what it holds now.'
/** What the brief says when the request holds no "Done means" section of its own. */
export const DEFAULT_DONE = 'The request above is carried out in your directory, you have checked the result, and you have reported ready with a summary.'
/** The "Done means" section of a request, as a Markdown heading of any level and the text up to the next heading. */
const DONE_SECTION = /^#{1,6}[ \t]*Done means[ \t]*\n([\s\S]*?)(?=^#{1,6}[ \t]|$(?![\s\S]))/im
/** The request's own "Done means", else `DEFAULT_DONE`. */
export function doneMeans(request: string | undefined): string {
  return DONE_SECTION.exec(request ?? '')?.[1]?.trim() || DEFAULT_DONE
}
/**
 * A Trigger as the requester wrote it: who, when, and its id (which the worker's ack, handback and report tools take), then
 * the text in full, quoted.
 */
const quoted = (trigger: Trigger): string => `${trigger.actor.id} wrote on ${trigger.at} (trigger ${trigger.id}):\n`
  + trigger.text.trim().split('\n').map(line => `> ${line}`.trimEnd()).join('\n')
/** What a worker's brief holds besides its Ticket. */
export interface BriefFacts {
  /** The Ticket's origin Trigger: the request in the requester's own words. */
  origin: Trigger | undefined
  /** The other Triggers of the request's batch, oldest first. */
  batch: readonly Trigger[]
  /** The waiting Inputs, each as the worker reads it. */
  inputs: readonly string[]
  /** The Inputs earlier attempts' briefs carried. */
  earlier: readonly string[]
  /** The directory the worker's terminal starts in. */
  directory: string
}
/**
 * The first message of a worker, from `prompts/brief.md`: the goal in the requester's words (the origin Trigger, in full,
 * quoted), where to work, what done means, how to report and what to do when blocked. The Ticket's assignment note, the
 * other messages of its batch, the waiting Inputs and the Inputs earlier attempts' briefs carried follow the goal. Every
 * Assignment gets it whole, since each worker is a fresh terminal.
 */
export function composeBrief(ticket: Ticket, k: number, { origin, batch, inputs, earlier, directory }: BriefFacts): string {
  const assignment = ticket.execution?.assignment
  const previous = ticket.assignments.at(k - 2)
  const section = (heading: string, items: readonly string[]) => items.length ? [`### ${heading}\n${items.join('\n\n')}`] : []
  const more = [
    ...section('Assignment', assignment ? [assignment] : []),
    ...section('Other messages of this request', batch.map(quoted)),
    ...section('Messages waiting for you', inputs),
    ...section('Earlier attempts of this Ticket were given', earlier),
    ...section('Retried', k > 1 && previous?.endedReason === 'retried' ? [RETRIED] : []),
  ]
  return fillTemplate(promptTemplate('brief'), { title: ticket.title, ticket: ticket.id, attempt: String(k),
    goal: origin ? quoted(origin) : ticket.title, more: more.length ? `\n${more.join('\n\n')}\n` : '', directory, done: doneMeans(origin?.text) })
}
