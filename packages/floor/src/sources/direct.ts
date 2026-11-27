/**
 * The direct Source: what the floor's owner says to it (`agency say`, the control socket's `say`). Each message is a person's
 * Trigger from the owner, addressed to the floor, on a Thread of its own; with `to`, it goes to that Ticket instead, as a
 * message the Ticket's worker decides. The owner is trusted as the control socket is (mode 0600, the owner's uid only), so
 * `withOwner` makes the owner's own words, here and in the intent directory, explicit requests whatever the settings list.
 */
import type { Context } from '@deepseek-ai/cordis'
import s from '@deepseek-ai/schemastery'
import { randomBytes } from 'node:crypto'
import { z } from 'zod'
import { threadKey, UserError, type ActorRef, type GateResult, type Mandate, type Policy, type ReceiveResult, type SourceScope, type Trigger } from '@factory-floor/core'
import type { Owner } from '../machine.ts'
import type { FloorRuntime } from '../runtime-types.ts'
import { SOURCE as INTENT } from './intent.ts'
import type { SourceKind } from './kind.ts'
import { orchestratorOf, SOURCE_INJECT } from './plugin.ts'

export const SOURCE = 'direct'
/** The Sources whose Triggers carry the owner's own words. */
export const OWNER_SOURCES: readonly string[] = [SOURCE, INTENT]
/** The longest message `say` takes, as a scheduled occurrence's text. */
export const SAY_MAX_CHARS = 32_768

/** A message for the floor: its text, the Ticket it is for, who sent it on the owner's behalf, and an id that makes it idempotent. */
export const SayRequestSchema = z.object({
  text: z.string().trim().min(1).max(SAY_MAX_CHARS),
  to: z.string().min(1).optional(),
  /** Who typed it for the owner: `person` (the default) or the worker name of the brain. */
  by: z.string().min(1).max(64).optional(),
  /** The recipe the work runs under, when it is not the floor's default: the Trigger's own, which the executor reads from `meta.recipe`. */
  recipe: z.string().regex(/^[a-z0-9]([a-z0-9-]{0,38}[a-z0-9])?$/).optional(),
  /** A caller's own id for this message; saying it again with the same id is answered `duplicate`. */
  id: z.string().regex(/^[A-Za-z0-9._-]{1,64}$/).optional(),
}).strict()
export type SayRequest = z.infer<typeof SayRequestSchema>
export interface SayResult { trigger: string; thread: string; received: ReceiveResult; ticket?: string }

/** Whether `actor` is the owner speaking through one of the owner's own Sources. */
export const ownedBy = (owner: Owner, source: string | undefined, actor: ActorRef): boolean =>
  source !== undefined && OWNER_SOURCES.includes(source) && actor.source === source && actor.id === owner.id

/**
 * The Policy with the owner: a person's Trigger from the owner on the direct or the intent Source is an explicit request
 * while that Source listens, and a Mandate it gave holds while it listens. Everything else is `base`'s.
 */
export function withOwner(base: Policy, owner: Owner, sources: SourceScope): Policy {
  const listening = (source: string, meta: Record<string, unknown>) => sources.scope({ source, meta }).listened
  return {
    ...base,
    gate(trigger, thread, tickets): GateResult {
      if (!trigger.human || !ownedBy(owner, trigger.source, trigger.actor) || !listening(trigger.source, trigger.meta)) {
        return base.gate(trigger, thread, tickets)
      }
      return { admissible: true, strength: 'explicit',
        basis: { source: trigger.source, scope: trigger.meta, sender: owner.name ?? owner.id, via: 'addressed', addressed: 'direct' } }
    },
    revalidate(mandate: Mandate) {
      const { basis } = mandate
      if (basis.via === 'addressed' && ownedBy(owner, basis.source, mandate.actor)) return listening(basis.source!, basis.scope ?? {})
      return base.revalidate(mandate)
    },
  }
}

/** The direct kind: no settings, no channel; each message's Thread is its own, named `direct:<id>`. */
export const directKind = (): SourceKind<Record<string, never>> => ({
  kind: SOURCE,
  title: { zh: '直接消息', en: 'Direct messages' },
  description: { zh: '主人通过 agency say 对工厂说的话；每条消息一个触发。', en: 'What the owner tells the floor with agency say; one Trigger per message.' },
  schema: z.object({}).strict(),
  fields: [],
  health: [],
  scope: () => ({ listened: true, observed: false, row: SOURCE }),
  find: query => ({ threads: /^direct:[A-Za-z0-9._-]{1,64}$/.test(query.trim()) ? [query.trim()] : [], terms: query.trim() ? [query.trim()] : [] }),
})

/** The Trigger of one message the owner says. */
export function sayTrigger(owner: Owner, request: SayRequest, at = new Date().toISOString()): Trigger {
  const id = request.id ?? randomBytes(8).toString('hex')
  return {
    id: `${SOURCE}:${id}`,
    source: SOURCE,
    threads: [{ source: SOURCE, id }],
    actor: { source: SOURCE, id: owner.id },
    human: true,
    addressed: 'direct',
    at,
    text: request.text.trim(),
    meta: { by: request.by ?? 'person', ...request.to !== undefined && { to: request.to }, ...request.recipe !== undefined && { recipe: request.recipe } },
  }
}

/**
 * Says one message to the floor: a Trigger from the owner, handed to the Engine; with `to`, attached to that Ticket, whose
 * worker then decides it (an ended Ticket resumes under its Mandate).
 * @throws UserError when the direct Source is not registered or `to` names no Ticket; a ZodError for a malformed request.
 */
export function say(floor: Pick<FloorRuntime, 'sources' | 'machine' | 'receive' | 'engine' | 'store'>, request: SayRequest): SayResult {
  const parsed = SayRequestSchema.parse(request)
  if (!floor.sources.kind(SOURCE)) throw new UserError('sourceNotRunning', { source: SOURCE })
  if (parsed.to !== undefined && !floor.store.tickets.get(parsed.to)) throw new UserError('unknownTicket')
  const trigger = sayTrigger(floor.machine.owner, parsed)
  const received = floor.receive(trigger)
  if (parsed.to !== undefined && received !== 'filtered') floor.engine.attach(parsed.to, trigger.id)
  return { trigger: trigger.id, thread: threadKey(trigger.threads[0]!), received, ...parsed.to !== undefined && { ticket: parsed.to } }
}

export const name = 'source-direct'
export const inject = SOURCE_INJECT
/** The direct Source has no configuration. */
export const Config = s.object({})
export function apply(ctx: Context): void {
  ctx.effect(() => orchestratorOf(ctx).sources.register(directKind()), 'direct: source kind')
}
