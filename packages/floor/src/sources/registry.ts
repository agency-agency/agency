// Derived from mecattaf/dsh-superagent-prototype@27e244b (MIT), src/sources/registry.ts
// Changed: instances are kept by ID, so one kind registers several named copies (an unnamed one has the kind's own ID); channel links take no deployment input and thread context has no images; lists the kinds' tools (`tools()`); `claim()` binds a report's pull request through the enabled instance it belongs to; imports re-pointed.
/** Registry of installed Source kinds, their configured instances, and the Engine's SourceScope implementation. */
import type { ChannelRef, OutboundMessage, ScopeResult, SourceScope, Ticket, Trigger } from '@factory-floor/core'
import type { Commands } from '../infra/commands.ts'
import { HealthBoard, type HealthEntry } from '@factory-floor/store'
import { AdmissionTableSchema, type Settings } from '../policy.ts'
import { ClaimRefused, kindOfId, sourceId, type ChannelLink, type ClaimCheck, type SourceInstance, type SourceKind, type SourceTool, type TriggerContext, type VariableSpec } from './kind.ts'

/**
 * Manages registered SourceKind plugins, validates their instance and policy configurations, and implements SourceScope for the Engine.
 * Claims each registered kind's health entries on HealthBoard and mediates access to source channels, links, environment variables, and thread context readers for Runtime, Settings, Outbox, and the assessor.
 */
export class SourceRegistry implements SourceScope {
  /** The registered instances by ID: a kind with one unnamed copy is under its own ID, a named copy under `<kind>.<name>`. */
  private readonly kinds = new Map<string, SourceKind>()
  private readonly health = new Map<string, HealthEntry>()
  constructor(private readonly settings: () => Settings, private readonly board: Pick<HealthBoard, 'claim'> = new HealthBoard(),
    private readonly registered: (kind: SourceKind) => () => void = () => () => {}) {}

  /** Registers a SourceKind (one configured copy of it), claims its health entries on HealthBoard (rejecting `sync:` prefixes owned by Settings), and returns an unregister disposer. */
  register<C extends Record<string, unknown>>(kind: SourceKind<C>): () => void {
    const id = sourceId(kind)
    if (this.kinds.has(id)) throw new Error(`Source ${id} is already registered: each configured copy of the ${kind.kind} Source needs a name of its own`)
    const refused = (name: string) => new Error(`Source kind ${id} declares the health entry ${name}, which another part reports`)
    const synced = kind.health.find(name => name.startsWith('sync:'))
    if (synced) throw refused(synced)
    // The prefix keeps a kind's tools apart from the host's and other kinds', and inside the `orchestrator_` names bridges pass.
    const clash = kind.tools?.find(tool => this.tools().some(other => other.name === tool.name))
    if (clash) throw new Error(`Source kind ${id} adds the tool ${clash.name}, which another instance already adds`)
    const unprefixed = kind.tools?.find(tool => !tool.name.startsWith(`orchestrator_${kind.kind}_`))
    if (unprefixed) throw new Error(`Source kind ${kind.kind} adds the tool ${unprefixed.name}, whose name does not start with orchestrator_${kind.kind}_`)
    const entries = new Map<string, HealthEntry>()
    const release = () => { for (const [name, entry] of entries) { entry.release(); this.health.delete(name) } }
    for (const name of kind.health) {
      try { entries.set(name, this.board.claim(name, { state: 'starting', detail: '' })) }
      catch { release(); throw refused(name) }
    }
    for (const [name, entry] of entries) this.health.set(name, entry)
    this.kinds.set(id, kind as unknown as SourceKind)
    const unregistered = this.registered(kind as unknown as SourceKind)
    return () => { this.kinds.delete(id); release(); unregistered() }
  }
  /**
   * Returns the active health entries for `names`. A Source context writes through the entries it received when built,
   * so reports sent after that registration ended do nothing even if the kind registers again.
   */
  healthEntries(names: readonly string[]): Map<string, HealthEntry> {
    return new Map(names.flatMap(name => { const entry = this.health.get(name); return entry ? [[name, entry] as const] : [] }))
  }
  kind(id: string): SourceKind | undefined { return this.kinds.get(id) }
  /** The tools of every registered kind, which the control socket's methods of that kind call while the kind is registered. */
  tools(): SourceTool[] { return [...this.kinds.values()].flatMap(kind => kind.tools ?? []) }
  /**
   * The claim of the enabled instances that let a report name a pull request, or undefined while none is on. With several, it
   * reads the number from each, `prefer` (the instance the Ticket came from) first, and its check binds through the first
   * instance whose own check accepts: one whose repository has no such pull request, or whose check says it is not this
   * Ticket's, is passed over.
   * @throws ClaimRefused from the claim when no instance could read the number (`unavailable` before `not_found`); from the
   * check, `unavailable`, when no instance that read it accepts and another could not read it, whose it may be.
   */
  claim(prefer?: string, settings = this.settings()): NonNullable<SourceKind['claim']> | undefined {
    const claimers = [...this.kinds.entries()].filter(([id, kind]) => kind.claim && this.resolve(kind, settings.sources[id]).enabled)
      .sort(([a], [b]) => Number(b === prefer) - Number(a === prefer) || a.localeCompare(b))
    if (claimers.length <= 1) return claimers[0]?.[1].claim!.bind(claimers[0][1])
    return async (number, signal) => {
      const checks: ClaimCheck[] = []
      const unread: { id: string; error: ClaimRefused }[] = []
      let missing: ClaimRefused | undefined
      for (const [id, kind] of claimers) {
        try { checks.push(await kind.claim!(number, signal)) }
        catch (error) {
          if (!(error instanceof ClaimRefused)) throw error
          if (error.kind === 'unavailable') unread.push({ id, error }); else missing ??= error
        }
      }
      if (!checks.length) throw unread[0]?.error ?? missing!
      return ticketId => {
        let first: string | undefined
        for (const check of checks) {
          const why = check(ticketId)
          if (why === undefined) return undefined
          first ??= why
        }
        if (!unread.length) return first
        throw new ClaimRefused('unavailable', `${unread[0]!.error.message} (${unread.map(item => item.id).join(', ')}); where it was read: ${first}`)
      }
    }
  }
  /** Every registered instance ordered by ID, followed by stored instances whose kind is not installed (with their config kept as stored). */
  instances(settings = this.settings()): (SourceInstance & { installed: boolean })[] {
    const installed = [...this.kinds.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([id, kind]) => ({ ...this.resolve(kind, settings.sources[id]), installed: true }))
    const orphaned = Object.entries(settings.sources).filter(([id]) => !this.kinds.has(id)).map(([id, stored]) => ({ id, kind: kindOfId(id), enabled: stored.enabled, config: stored.config, installed: false }))
    return [...installed, ...orphaned]
  }
  instance<C extends Record<string, unknown>>(id: string, settings = this.settings()): SourceInstance<C> | undefined {
    const kind = this.kinds.get(id)
    return kind ? this.resolve(kind, settings.sources[id]) as SourceInstance<C> : undefined
  }
  validate(id: string, value: { enabled: boolean; config: unknown }): { enabled: boolean; config: Record<string, unknown> } {
    const kind = this.kinds.get(id)
    if (!kind) throw new Error(`Source kind not installed: ${id}`)
    return { enabled: value.enabled, config: kind.schema.parse(value.config) }
  }
  /** Validates each Source's part of a submitted Policy against its kind; policy parts for uninstalled Source kinds are kept as stored. */
  validatePolicy(parts: Record<string, Record<string, unknown>>): Record<string, Record<string, unknown> & { allowed: { id: string; name?: string }[] }> {
    return Object.fromEntries(Object.entries(parts).map(([id, part]) => {
      const policy = this.kinds.get(id)?.policy
      // `admission` is validated by the Policy's own schema (shared across all kinds), while the kind validates the rest of its part.
      const { admission, ...rest } = part
      return [id, policy ? { ...policy.schema.parse(rest), admission: AdmissionTableSchema.parse(admission ?? {}) } : part as Record<string, unknown> & { allowed: { id: string; name?: string }[] }]
    }))
  }
  policyPart(id: string, settings = this.settings()) {
    const policy = this.kinds.get(id)?.policy
    if (!policy) return undefined
    const { admission, ...rest } = settings.policy.sources[id] ?? {}
    const parsed = policy.schema.safeParse(rest)
    return { ...parsed.success ? parsed.data : policy.schema.parse({}), admission: AdmissionTableSchema.safeParse(admission ?? {}).data ?? {} }
  }
  channelAllowed(channel: { source: string; address: Record<string, string> }, settings = this.settings()): boolean {
    const kind = this.kinds.get(channel.source)
    if (!kind) return false
    const instance = this.resolve(kind, settings.sources[channel.source])
    return instance.enabled && (kind.channel?.allowed?.(channel.address, instance.config) ?? true)
  }
  /** Environment variable declarations for every installed instance, by its ID, whether enabled or disabled. */
  declarations(): { id: string; variables: readonly VariableSpec[] }[] {
    return [...this.kinds.entries()].sort(([a], [b]) => a.localeCompare(b)).flatMap(([id, kind]) => kind.environment ? [{ id, variables: kind.environment.variables }] : [])
  }
  environments(settings = this.settings()) {
    return [...this.kinds.entries()].sort(([a], [b]) => a.localeCompare(b)).flatMap(([id, kind]) => {
      const instance = this.resolve(kind, settings.sources[id])
      return kind.environment && instance.enabled ? [{ kind, environment: kind.environment, config: instance.config }] : []
    })
  }
  /**
   * Sends a message idempotently through its Channel's kind; returns `'waiting'` while the kind is not installed, or
   * `'gone'` when the target (or a kind without channels) can never receive it.
   */
  async send(message: OutboundMessage, commands: Commands): Promise<'sent' | 'gone' | 'waiting'> {
    const kind = this.kinds.get(message.channel.source)
    if (!kind) return 'waiting'
    return kind.channel ? kind.channel.send({ commands }, message) : 'gone'
  }
  link(channel: ChannelRef): ChannelLink {
    const link = this.kinds.get(channel.source)?.channel?.link(channel.address)
    return link ?? { url: '', label: { zh: channel.source, en: channel.source } }
  }
  find(query: string): { threads: string[]; terms: string[] } {
    const found = [...this.kinds.values()].flatMap(kind => kind.find ? [kind.find(query)] : [])
    return { threads: [...new Set(found.flatMap(item => item.threads))], terms: [...new Set(found.flatMap(item => item.terms))] }
  }
  repliesTo(trigger: Trigger): string | undefined { return this.kinds.get(trigger.source)?.repliesTo?.(trigger) }
  /** Tells each registered kind that hears of ended Tickets that `ticket` ended. */
  ticketEnded(ticket: Ticket): void { for (const kind of this.kinds.values()) kind.ticketEnded?.(ticket) }
  threadContext(trigger: Trigger, settings = this.settings()): TriggerContext | undefined {
    const kind = this.kinds.get(trigger.source)
    const context = kind?.threadContext
    if (!kind || !context) return undefined
    const { config } = this.resolve(kind, settings.sources[trigger.source])
    return {
      messageId: context.messageId(trigger),
      read: (commands, part, cursor) => context.read(commands, trigger, part, cursor, config),
    }
  }
  scope(input: { source: string; meta: Record<string, unknown> }, settings = this.settings()): ScopeResult {
    const kind = this.kinds.get(input.source)
    const stored = settings.sources[input.source]
    // Without its kind plugin the stored scope cannot be evaluated, so a configured Source whose plugin is missing listens to nothing.
    if (!kind) return stored ? { listened: false, reason: 'source_not_installed' } : { listened: true, observed: false }
    const instance = this.resolve(kind, stored)
    if (!instance.enabled) return { listened: false, reason: 'source_disabled' }
    return kind.scope ? kind.scope({ meta: input.meta }, instance.config) : { listened: true, observed: false }
  }
  /** Falls back to schema defaults and disables the instance when stored configuration fails validation. */
  private resolve(kind: SourceKind, stored: { enabled: boolean; config: Record<string, unknown> } | undefined): SourceInstance {
    const parsed = kind.schema.safeParse(stored?.config ?? {})
    return { id: sourceId(kind), kind: kind.kind, enabled: parsed.success && (stored?.enabled ?? true), config: parsed.success ? parsed.data : kind.schema.parse({}) }
  }
}
