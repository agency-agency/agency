/**
 * Admission by rule: a request becomes work with no agent and no person in front of it, and no number in the decision.
 * Three kinds of request are admitted, and anything else is ignored with the reason why:
 * - a typed request from the owner (`agency say`, the direct Source) and a scoped Intent the owner wrote (the intent Source
 *   marks a version `meta.scoped` when its file says what Done means; an unscoped one waits for its owner to scope it);
 * - a scheduled occurrence, which the owner's own schedule produced.
 * A message the owner said to a Ticket (`agency say --to`, a block's or a resolve's) is that Ticket's, never a new request: the
 * Ticket lets it go to Eval when it ends before its worker took it up, and the rule then ignores it.
 * Each is admitted only as an explicit request, as the Policy's gate judged it: the Engine refuses an accept of an inferred one.
 * The recipe is the Trigger's own (`meta.recipe`), else the floor's `defaultRecipe`: the executor reads it when the Assignment
 * launches (`HcExecutor.recipeOf`). Order is first come, first served: the Engine hands candidates over as Triggers arrive.
 * Whether a launch waits is the executor's: only an unreachable hc holds one, and the hold says so.
 *
 * Two pieces, with core unchanged and beside `workflow-admission.ts`, whose shape they follow:
 * - `withScheduled` wraps the Policy: a scheduled occurrence has no sender and does not address the agent, the cell the
 *   admission table ignores, so the gate admits it as an explicit request while its Source listens, whatever `eval.mode` says.
 * - `RuleAssessor` is the Assessor: a candidate that `admitByRule` accepts queues the durable `rule-admit` effect, whose handler
 *   decides it after the Engine's transaction commits (`Assessor.request` runs inside that transaction, so it must never call
 *   `decide` itself); every other candidate is ignored in the same way, with its reason.
 */
import { said, threadKey, type Assessor, type AssessmentOutcome, type Candidate, type Engine, type GateResult, type Mandate,
  type Policy, type SourceScope, type Trigger } from '@factory-floor/core'
import type { Effects } from '@factory-floor/store'
import type { Owner } from '../machine.ts'
import { ownedBy } from './direct.ts'
import { intentTitle, SOURCE as INTENT } from './intent.ts'
import { SOURCE as SCHEDULED } from './scheduled.ts'

declare module '@factory-floor/store' {
  interface EffectPayloads {
    /** Decide a candidate by rule: accept it as a Ticket, or ignore it with the reason; the key is the Eval ID. */
    'rule-admit': { triggerId: string; evalId: string }
  }
}

/**
 * The worktree name of a Ticket a rule admitted: up to four words of its title, the first all letters, within 32 characters
 * (`WorktreeNameSchema`); `work` when the title has no such word.
 */
export function requestTicketName(title: string): string {
  const words = title.toLowerCase().split(/[^a-z0-9]+/).filter(Boolean)
  const first = words.findIndex(word => /^[a-z]+$/.test(word))
  let name = first < 0 ? 'work' : words[first]!.slice(0, 32)
  for (const word of first < 0 ? [] : words.slice(first + 1, first + 4)) {
    if (name.length + 1 + word.length > 32) break
    name = `${name}-${word}`
  }
  return name
}

/** The receiving row a scheduled occurrence's Mandate records. */
export const OCCURRENCE_ROW = 'occurrence'
/** The longest Ticket title and scope an admitted request is given. */
const TITLE_CHARS = 160, SCOPE_CHARS = 1500

/** Whether a person's Trigger is the owner's own words, on one of the owner's own Sources. */
const typedByOwner = (owner: Owner, trigger: Pick<Trigger, 'source' | 'actor' | 'human'>): boolean =>
  trigger.human && ownedBy(owner, trigger.source, trigger.actor)
/** Whether a Trigger is a due scheduled occurrence: no sender, from the scheduled Source. */
const isOccurrence = (trigger: Pick<Trigger, 'source' | 'human'>): boolean => trigger.source === SCHEDULED && !trigger.human
/** Whether a Trigger is an Intent version its Source did not mark scoped: it does not yet say what Done means. */
const unscopedIntent = (trigger: Pick<Trigger, 'source' | 'meta'>): boolean => trigger.source === INTENT && trigger.meta.scoped !== true
/** The Ticket a message was said to (the direct Source's `meta.to`), if any. */
const saidTo = (trigger: Pick<Trigger, 'meta'>): string | undefined => typeof trigger.meta.to === 'string' ? trigger.meta.to : undefined
/**
 * Whether a Trigger is a request the rule admits: the owner's own words (an Intent only once scoped, and not a message said
 * to a Ticket), or a due occurrence.
 */
const admissible = (owner: Owner, trigger: Trigger): boolean =>
  (typedByOwner(owner, trigger) && !unscopedIntent(trigger) && saidTo(trigger) === undefined) || isOccurrence(trigger)

const clip = (text: string, chars: number): string => text.length > chars ? `${text.slice(0, chars - 1)}…` : text
/**
 * The Ticket title of a request: a scheduled item's `namespace:item`; an Intent's first heading, as its estate row is titled,
 * else its slug; else the first line of what was said, without Markdown heading marks.
 */
function titleOf(trigger: Trigger): string {
  const meta = trigger.meta
  if (isOccurrence(trigger)) {
    if (typeof meta.namespace === 'string' && typeof meta.item === 'string') return clip(`${meta.namespace}:${meta.item}`, TITLE_CHARS)
  }
  if (trigger.source === INTENT) {
    const title = intentTitle(trigger.text) ?? (typeof meta.slug === 'string' ? meta.slug : undefined)
    if (title) return clip(title, TITLE_CHARS)
  }
  const line = trigger.text.split('\n').map(text => text.replace(/^#+\s*/, '').trim()).find(Boolean)
  return clip(line ?? 'Request', TITLE_CHARS)
}

/**
 * The rule: an explicit candidate holding a typed request from the owner, or a scheduled occurrence, is accepted on the
 * latest such Trigger; any other candidate is ignored, and the reason says what was not recognized. No count, no allowance
 * and no agent enter the decision.
 */
export function admitByRule(candidate: Pick<Candidate, 'triggers' | 'strength'>, owner: Owner): AssessmentOutcome {
  const sources = [...new Set(candidate.triggers.map(item => item.source))].join(', ') || 'no Trigger'
  const ignore = (why: string): AssessmentOutcome => ({ kind: 'ignore', reason: said(`Not admitted by rule: ${why}; this came from ${sources}.`) })
  const trigger = candidate.triggers.findLast(item => admissible(owner, item))
  if (!trigger) {
    const addressed = candidate.triggers.findLast(item => typedByOwner(owner, item) && saidTo(item) !== undefined)
    if (addressed) {
      return ignore(`a message said to Ticket ${saidTo(addressed)} is that Ticket's, not a new request (the Ticket ended before its `
        + 'worker took it up); say it again without --to to start new work')
    }
    return ignore(candidate.triggers.some(item => typedByOwner(owner, item) && unscopedIntent(item))
      ? 'an Intent is admitted once it is scoped, with a "Done means" section'
      : 'a request is admitted when the owner typed it or a scheduled occurrence is due')
  }
  if (candidate.strength !== 'explicit') return ignore('the Policy judged this request inferred, and a rule admits only an explicit one')
  const title = titleOf(trigger)
  const why = isOccurrence(trigger)
    ? `A scheduled occurrence is due (${threadKey(trigger.threads[0]!)}); the owner's schedule admits it.`
    : `Typed by the owner ${trigger.actor.id} on ${trigger.source}; the owner's own requests are admitted.`
  return { kind: 'accept', title, scope: clip(trigger.text.trim() || title, SCOPE_CHARS), name: requestTicketName(title), reason: said(why) }
}

/**
 * The Policy with scheduled occurrences: a due occurrence of a Source that listens is an explicit request on the
 * `occurrence` row, and a Mandate it gave holds while that Source listens. Everything else is `base`'s.
 */
export function withScheduled(base: Policy, sources: SourceScope): Policy {
  const listening = (source: string, meta: Record<string, unknown>) => sources.scope({ source, meta }).listened
  return {
    ...base,
    gate(trigger, thread, tickets): GateResult {
      if (!isOccurrence(trigger) || !listening(trigger.source, trigger.meta)) return base.gate(trigger, thread, tickets)
      return { admissible: true, strength: 'explicit',
        basis: { source: trigger.source, scope: trigger.meta, row: OCCURRENCE_ROW, via: 'admission', cell: 'unlistedUnaddressed' } }
    },
    revalidate(mandate: Mandate) {
      const { basis } = mandate
      if (basis.source === SCHEDULED && basis.via === 'admission' && basis.row === OCCURRENCE_ROW) return listening(SCHEDULED, basis.scope ?? {})
      return base.revalidate(mandate)
    },
  }
}

/** What the rule handler needs of the Engine. */
export type RuleEngine = Pick<Engine, 'candidate' | 'decide'>

/** The Assessor of the floor: rules decide every candidate, after the Engine's transaction commits. */
export class RuleAssessor implements Assessor {
  constructor(private readonly effects: Pick<Effects, 'enqueue' | 'handle'>, private readonly engine: () => RuleEngine, private readonly owner: Owner) {
    effects.handle('rule-admit', async ({ triggerId, evalId }) => { this.decide(triggerId, evalId) }, { retry: [1000, 30_000] })
  }
  request(candidate: Candidate): void {
    this.effects.enqueue('rule-admit', candidate.evalId, { triggerId: candidate.triggers[0]!.id, evalId: candidate.evalId })
  }
  /** Decides the candidate of `evalId`, unless it was decided or expired since the effect was queued. */
  private decide(triggerId: string, evalId: string): void {
    const engine = this.engine()
    const candidate = engine.candidate(triggerId)
    if (!candidate || candidate.evalId !== evalId) return
    engine.decide(triggerId, { ...admitByRule(candidate, this.owner), evalId })
  }
}
