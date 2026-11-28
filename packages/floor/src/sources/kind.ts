// Derived from mecattaf/dsh-superagent-prototype@27e244b (MIT), src/sources/kind.ts
// Changed: a kind may name its instance (`id`), so one kind registers several configured copies, with the instance ID grammar here; `Deployment` is `Machine`; images, the dsh `Agent` and the repository/chat link inputs dropped; imports re-pointed; an optional `agencies` hook for the estate; an optional `claim` lets a worker's report bind an item of the kind, such as its pull request, and refuses an unreadable one (`ClaimRefused`).
/** SourceKind plugin contract: configuration schema, UI form fields, policy integration, channel adapter, and thread context reader. */
import type { z } from 'zod'
import type { OutboundMessage, ScopeResult, Ticket, Trigger } from '@factory-floor/core'
import type { Machine } from '../machine.ts'
import type { Commands } from '../infra/commands.ts'
import type { SourceContext, SourceHost } from './host.ts'

export interface Localized { zh: string; en: string }
/** `advanced` folds a rarely changed field (such as a polling tunable) behind the card's Advanced section. */
interface FieldBase { key: string; label: Localized; hint?: Localized; advanced?: true }
/**
 * Configuration field specification; `rows` edits a list of records keyed by its first column, `choose` picks from
 * resolved source labels, and `fact` displays a read-only value from `facts`.
 */
export type FieldSpec =
  | FieldBase & { type: 'switch' }
  | FieldBase & { type: 'select'; options: { value: string; label: Localized }[] }
  | FieldBase & { type: 'number'; min: number; max: number }
  | FieldBase & { type: 'text'; pattern?: string; readonly?: boolean; choose?: Localized }
  | FieldBase & { type: 'fact'; settings?: 'deployment' }
  | FieldBase & { type: 'rows'; columns: ({ key: string; label: Localized; type: 'text'; pattern?: string; optional?: boolean; choose?: Localized; refresh?: Localized } | { key: string; label: Localized; type: 'select'; options: { value: string; label: Localized }[] })[] }

/** A `ticket` variable describes the ticket a Session works on, so it is listed only where there is one, as the Executor's are. */
export interface VariableSpec { key: string; description: Localized; ticket?: true }
export interface EnvironmentInput<C> { machine: Machine; config: C; trigger?: Trigger }
export interface AdmissionRowView { id: string; label: Localized | string; note: Localized; cells: { listedUnaddressed: boolean; unlistedAddressed: boolean; unlistedUnaddressed: boolean } }
/** Policy extension for a source kind, defining allowed senders, admission table rows, and optional external roster sync. */
export interface SourcePolicyPart<P extends Record<string, unknown>> {
  /** Validates the Source's part of the Policy, including `allowed` (senders who may originate work). */
  schema: z.ZodType<P>
  /** Form fields of the policy part; the first is `allowed`. */
  fields: FieldSpec[]
  /** Describes what the Source marks as addressed to the agent, which an allowed sender's explicit request requires. */
  explicit: Localized
  /** Fallback display labels for unlisted human or bot senders when raw sender IDs are not human-readable. */
  unnamed?: { person: Localized; bot: Localized }
  /** Receiving scopes of the Policy's admission table under `config` (matching `scope().row`); kinds without `rows` use the table's defaults. */
  rows?(config: Record<string, unknown>): AdmissionRowView[]
  /** Optional external roster sync (such as chat members); `ready` reports whether `part` names a target to refresh from. */
  sync?: { label: Localized; ready(part: P): boolean; run(host: SourceHost, part: P, signal: AbortSignal): Promise<P> }
}
/** UI link for a channel address; `triggerId` names the Trigger whose own deep link is preferred when available. */
export interface ChannelLink { url: string; label: Localized; triggerId?: string }
/** Outbound messaging adapter for a source kind's threads. */
export interface SourceChannel<C> {
  /** Whether a reply may still go to `address`; without it, every address may receive replies. */
  allowed?(address: Record<string, string>, config: C): boolean
  /**
   * Sends a message idempotently by ID; returns `'gone'` when the target conversation no longer accepts replies.
   * @throws when delivery failed but may succeed on a later retry.
   */
  send(host: Pick<SourceContext, 'commands'>, message: OutboundMessage): Promise<'sent' | 'gone'>
  /** Returns the URL and label for `address`; `url` is empty when the address has no web page. */
  link(address: Record<string, string>): ChannelLink
}
/** Normalized message returned by thread context readers; `bot` marks a non-human sender whose message can never authorize work on its own (at most an inferred candidate). */
export interface ContextMessage {
  id: string; from: string; at: string; text: string
  bot?: true; deleted?: true; reply_to?: string; url?: string; path?: string; line?: number
}
export type ContextPartName = 'thread' | 'root' | 'parent'
export interface ContextPart { messages: ContextMessage[]; next?: string | undefined; body: Record<string, unknown>; status?: string }
/** Bounded thread context reader used by assessments to inspect messages around a trigger. */
export interface ThreadContext<C> {
  /** The ID of the Trigger's own message among the messages of its Thread. */
  messageId(trigger: Trigger): string
  /** Reads a page of thread messages (`thread`, first page when `cursor` is omitted), the topic root (`root`), or the replied-to message (`parent`). */
  read(commands: Commands, trigger: Trigger, part: ContextPartName, cursor: string | undefined, config: C): Promise<ContextPart>
}
export interface TriggerContext {
  readonly messageId: string
  read(commands: Commands, part: ContextPartName, cursor?: string): Promise<ContextPart>
}
/** One agency a Source reads: its id, its root and the directory of its that the Source reads. */
export interface SourceAgency { agency: string; agencyRoot: string; dir: string }
/** Pluggable source kind descriptor registered with SourceRegistry. */
export interface SourceKind<C extends Record<string, unknown> = Record<string, unknown>> {
  /** Stable ID of the kind; a default instance with the same ID exists when none is stored. */
  kind: string
  /**
   * The ID of this configured copy of the kind, which its Triggers carry as `source`, its Threads as the key's prefix, and its
   * settings, policy and health entries are filed under. Absent, it is `kind`: a kind with one unnamed copy is as it always was.
   */
  id?: string
  title: Localized
  description: Localized
  /** Read-only status facts derived from `machine`, keyed by field key. */
  facts?(machine: Machine): Record<string, Localized | string>
  /** The agencies the kind reads from now, for the estate; kinds that read no agency's folder have none. */
  agencies?(): Promise<readonly SourceAgency[]>
  /** Validates stored and submitted configuration and fills defaults. */
  schema: z.ZodType<C>
  fields: FieldSpec[]
  /** Health entry names owned by this kind under `health[...]`; no other kind or core loop may report them. */
  health: string[]
  /** Listening rule for a trigger (or recorded Mandate basis) of this kind; kinds without `scope` listen to everything they produce and observe none of it. */
  scope?(input: { meta: Record<string, unknown> }, config: C): ScopeResult
  /** Outbound reply adapter; kinds without `channel` produce no replies or channel checks. */
  channel?: SourceChannel<C>
  /** Bounded context reader for assessments; assessments of a kind without `threadContext` read none. */
  threadContext?: ThreadContext<C>
  /** Maps a search query to candidate Thread keys (such as `intent:<slug>`) and Trigger search terms. */
  find?(query: string): { threads: string[]; terms: string[] }
  /** Returns the ID of the Trigger whose message this Trigger replies to, when derivable without a network read. */
  repliesTo?(trigger: Trigger): string | undefined
  /** Policy section for kinds whose senders have their own identity. */
  policy?: SourcePolicyPart<Record<string, unknown> & { allowed: { id: string; name?: string }[] }>
  /** Rereads display names for row keys (such as channel names), stores the resolved names in `KV.sources.labels(kind)`, and returns them. */
  refreshLabels?(host: SourceHost, signal?: AbortSignal): Promise<Record<string, string>>
  /** Variables the kind registers with the execution environment and how their values are computed. */
  environment?: { variables: readonly VariableSpec[]; values(input: EnvironmentInput<C>): Record<string, string> }
  /** Tools the kind adds while it is registered, which the control socket's methods of that kind call; each name starts with `orchestrator_<kind>_`. */
  tools?: readonly SourceTool[]
  /**
   * Lets a worker's report name an item of this kind, such as its pull request, that its Ticket then follows. Called before the
   * report's transaction, it reads the item over the network and returns the check that transaction runs. Present only while
   * the kind can read (a GitHub Source with no repository has none).
   * @throws ClaimRefused when the item cannot be read: `not_found` for a number the kind has no item of, `unavailable` otherwise.
   */
  claim?(number: number, signal?: AbortSignal): Promise<ClaimCheck>
  /** Hears that a Ticket ended, once the transaction that ended it commits; an end that a rollback undid is never heard. */
  ticketEnded?(ticket: Ticket): void
}
/**
 * The claim of a read item, run inside the report's transaction: it binds the Ticket to the item (an item that is no longer
 * open is not bound) and returns undefined, or returns why the item is not the Ticket's to claim.
 * @throws ClaimRefused `unavailable` when it cannot tell, because an instance that may hold the item could not read it.
 */
export type ClaimCheck = (ticketId: string) => string | undefined
/** A claim whose item could not be read, by the control error kind the worker's report is refused with. */
export class ClaimRefused extends Error {
  constructor(readonly kind: 'not_found' | 'unavailable', message: string) { super(message) }
}
/** A tool of a Source kind: its arguments are parsed with `schema` before `execute` runs. */
export interface SourceTool { name: string; description: string; schema: z.ZodType; execute(args: unknown, signal: AbortSignal): Promise<unknown> }
/** Types a kind's tool by its schema, as the host's own tools are typed. */
export const sourceTool = <S extends z.ZodType>(tool: { name: string; description: string; schema: S; execute(args: z.infer<S>, signal: AbortSignal): Promise<unknown> }):
  SourceTool => tool as unknown as SourceTool

/**
 * The name of a configured copy of a kind: lower-case letters and digits in words joined by single hyphens, so it never holds
 * the `.` of an instance ID, the `:` of a Thread key or the `@` of a store key. Empty is the kind's one unnamed copy.
 */
export const INSTANCE_NAME = /^([a-z0-9]+(-[a-z0-9]+)*)?$/
/** A Source instance ID, as settings and the Policy file it: the kind, then `.<name>` for a named copy (`github.docs`). */
export const SOURCE_ID = /^[a-z][a-z0-9-]*(\.[a-z0-9]+(-[a-z0-9]+)*)?$/
/** The ID of the copy of `kind` named `name`: the kind's own for the unnamed copy, else `<kind>.<name>`. */
export const instanceId = (kind: string, name = ''): string => name ? `${kind}.${name}` : kind
/** The ID of the instance a kind registers: its own `id` when it is one of several copies, else the kind's. */
export const sourceId = (kind: { kind: string; id?: string | undefined }): string => kind.id ?? kind.kind
/** The kind an instance ID belongs to: the part before the first `.`, which an instance name never contains. */
export const kindOfId = (id: string): string => id.split('.')[0]!

export interface SourceInstance<C extends Record<string, unknown> = Record<string, unknown>> { id: string; kind: string; enabled: boolean; config: C }
