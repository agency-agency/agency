// Derived from mecattaf/dsh-superagent-prototype@27e244b (MIT), src/app/assessment.ts
// Changed: the main Session is the brain, reached through an injected `deliver` that waits (`Later`) while no brain is attached; a person decides through `decideFromPerson`; neither may name the reserved node rule; no repository or image reads.
/**
 * The floor's Assessor: every candidate the Engine asks about waits in the durable `assessment` effect until the brain
 * (a worker with role `brain`) is there to receive its card. Without a brain the effect waits (`Later`): no failure is
 * counted and no deadline runs, since an Eval's deadline starts only when its candidate is delivered. A person decides a
 * candidate with `decideFromPerson` (`agency eval decide`); the brain assesses with `context`, `read` and `decide` (the
 * `orchestrator_eval*` tools). Workflow nodes never get here: `RunNodeAssessor` (`sources/workflow-admission.ts`) wraps
 * this one and admits them itself.
 */
import { z } from 'zod'
import { reasonText, threadKey, type Assessor, type AssessmentOutcome, type Candidate, type Decision, type EngineForMainSession,
  type Trigger } from '@factory-floor/core'
import { checkedImText, Later, type Effects, type Store } from '@factory-floor/store'
import { AdmissionDirectionSchema, RuleAssessmentSchema, assessmentOutcome, directionAllowed } from '../policy.ts'
import type { Commands } from '../infra/commands.ts'
import type { Machine } from '../machine.ts'
import { WorktreeNameSchema } from '../executor/brief.ts'
import { admissionContext } from '../sources/admission-context.ts'
import type { TriggerContext } from '../sources/kind.ts'
import type { SourceRegistry } from '../sources/registry.ts'
import { namesRunNodeRule, RUN_NODE_RULE } from '../sources/workflow-admission.ts'
import { relatedTickets, textPage } from './cards.ts'
import { candidateCard } from './links.ts'
import { AcknowledgementSchema } from './tools/tool.ts'

/** Schema for the brain's proactive candidate assessment decision (`orchestrator_eval_decide`). */
export const AssessmentSchema = z.object({
  decision: z.enum(['accept', 'ignore', 'unavailable']),
  rule_assessments: z.array(RuleAssessmentSchema)
    .refine(assessments => new Set(assessments.map(assessment => assessment.rule_id)).size === assessments.length,
      'Duplicate rule assessment IDs').describe('One per enabled rule.'),
  direction: AdmissionDirectionSchema.describe('Required for every decision.'),
  title: z.string().min(1).max(160),
  worktree_name: WorktreeNameSchema.optional(),
  scope: z.string().max(1500),
  intent_evidence: z.string().trim().min(1).max(700).nullish().describe('For acceptance: the quotes that establish the three facts.'),
  acknowledgement: AcknowledgementSchema.nullish().describe('For acceptance: one sentence in the source language, posted as a reply to the trigger; omit only when a matched rule asks for silence.'),
  reason: z.string().min(1).max(500),
}).strict().refine(value => value.decision !== 'accept' || !directionAllowed(value.direction) || !value.rule_assessments.some(rule => rule.matched)
  || !!value.worktree_name, { message: 'Accepted work requires a short English worktree_name', path: ['worktree_name'] })
export type AssessmentResult = z.infer<typeof AssessmentSchema>

const Reason = z.string().trim().min(1).max(500)
/**
 * A person's decision on a candidate (`agency eval decide`, control `eval.decide`): accept it as a Ticket, ignore it, record
 * it unavailable, or stop the Ticket it names. A person needs no rule assessment; `recipe` names the recipe the Ticket's
 * worker runs under and travels to `executor.prepare` as `audit.recipe` of the accept.
 */
export const PersonOutcomeSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('accept'), title: z.string().trim().min(1).max(160), scope: z.string().trim().min(1).max(1500), reason: Reason,
    name: WorktreeNameSchema.optional(), acknowledgement: AcknowledgementSchema.optional(), note: z.string().trim().min(1).max(1500).optional(),
    rules: z.array(z.string().min(1)).optional(), recipe: z.string().trim().min(1).optional() }).strict(),
  z.object({ kind: z.literal('ignore'), reason: Reason }).strict(),
  z.object({ kind: z.literal('unavailable'), reason: Reason }).strict(),
  z.object({ kind: z.literal('stop'), ticketId: z.string().trim().min(1), reason: Reason }).strict(),
])
export type PersonOutcome = z.infer<typeof PersonOutcomeSchema>

/**
 * The worktree name of a Ticket a person accepted without naming it: up to four words of its title, the first all letters,
 * within 32 characters (`WorktreeNameSchema`); `work` when the title has no such word.
 */
export function personTicketName(title: string): string {
  const words = title.toLowerCase().split(/[^a-z0-9]+/).filter(Boolean)
  const first = words.findIndex(word => /^[a-z]+$/.test(word))
  let name = first < 0 ? 'work' : words[first]!.slice(0, 32)
  for (const word of first < 0 ? [] : words.slice(first + 1, first + 4)) {
    if (name.length + 1 + word.length > 32) break
    name = `${name}-${word}`
  }
  return name
}

/** Schema for bounded context reads during an active evaluation (`orchestrator_eval_read`). */
export const EvalReadSchema = z.object({
  trigger_id: z.string().min(1).describe('Original candidate ID returned by orchestrator_eval; every reference is scoped to this trigger.'),
  resource: z.enum(['message', 'root', 'parent', 'thread']),
  message_id: z.string().optional().describe('Only for message: omit for the trigger, or the id of a window message or stub.'),
  cursor: z.string().optional().describe('Only for thread: omit on the first page, then the next_cursor of the window or the cursor of next_read. Never a thread or message ID.'),
  offset: z.number().int().min(0).default(0).describe('Text pagination: copy next_offset; keep the other arguments unchanged.'),
}).strict().superRefine((read, ctx) => {
  if (read.message_id !== undefined && read.resource !== 'message') ctx.addIssue({ code: 'custom', message: 'message_id is only for message.' })
  if (read.cursor !== undefined && read.resource !== 'thread') ctx.addIssue({ code: 'custom', message: 'cursor is only for thread. First page: {resource:"thread"}.' })
})
export type EvalRead = z.infer<typeof EvalReadSchema>

/** The card a candidate reaches the brain with: `kind: 'candidate'`, its Eval and the candidate's facts (`app/links.ts`). */
export type CandidateCard = Record<string, unknown> & { kind: 'candidate'; eval_id: string }
/** Hands one candidate's card to the brain; resolves once the brain has it, throws `Later` while it cannot take it now. */
export type DeliverCandidate = (candidate: Candidate, card: CandidateCard) => Promise<void>

/** A request the assessor refuses, by the control protocol's error kind. */
export class AssessmentRefused extends Error {
  constructor(readonly kind: 'not_found' | 'invalid_params' | 'forbidden', message: string) { super(message) }
}

/** Character limits in the initial thread window: for the trigger itself, its two nearest neighbours, other window messages, and stub previews. */
const TRIGGER_CHARS = 4000, NEAR_CHARS = 1200, WINDOW_CHARS = 400, STUB_CHARS = 50
const FINISHED = 'This assessment has finished: it was decided, timed out or restarted'
const EXPLICIT = 'This is an explicit request, which is routed instead of assessed: use orchestrator_route with its trigger_id and kind accept, attach, stop or ignore'
const NO_BRAIN = 'No brain is attached to take the candidate; it waits, and its deadline starts once one takes it'
const RESERVED = `The rule ${RUN_NODE_RULE} is reserved for workflow nodes, which the floor admits itself; no person or brain may name it`
type AssessmentContext = Awaited<ReturnType<typeof admissionContext>>
type ReadCache = { snapshots: Map<string, string>; messages: Map<string, string>; cursors: Set<string> }
/** Per-evaluation state kept while an Eval runs: served reads cache, loaded thread context (or error), and any in-flight initial load. */
interface EvalReads { cache: ReadCache; context?: AssessmentContext; error?: string; loading?: Promise<void> }
/** Message returned when assessing a Trigger whose Source provides no thread context. */
const NO_CONTEXT = 'This Source gives no Thread context; assess the Trigger\'s own text and the batch.'

/** Host dependencies of `QueueAssessor`. */
export interface QueueAssessorHost {
  /** The Engine, read when the assessor runs (the Engine is built after its Assessor). */
  readonly engine: Pick<EngineForMainSession, 'candidate' | 'candidateDelivered' | 'decide'>
  readonly store: Pick<Store, 'settings' | 'triggers' | 'threads' | 'tickets'>
  readonly sources: SourceRegistry
  /** Durable effect queue through which candidate cards wait for the brain. */
  readonly effects: Pick<Effects, 'enqueue' | 'handle'>
  readonly commands: Commands
  readonly machine: Pick<Machine, 'admissionContextTimeoutMs' | 'admissionContextMaxPages'>
  /** Whether processing is paused, which holds candidate deliveries. */
  paused(): boolean
}

/**
 * Implements the Engine's `Assessor` port: queues each Eval's candidate for the brain in the durable `assessment` effect,
 * serves bounded `TriggerContext` reads while the Eval runs, and turns the brain's assessment or a person's decision into
 * an `AssessmentOutcome` for `Engine.decide`.
 */
export class QueueAssessor implements Assessor {
  /** Per-evaluation read caches and thread contexts, keyed by `evalId`. */
  private readonly evals = new Map<string, EvalReads>()
  private readonly controller = new AbortController()
  private deliverer?: DeliverCandidate
  /** Registers the handler that hands each Eval's candidate card to the brain once one takes it. */
  constructor(private readonly host: QueueAssessorHost) {
    // The deadline starts only once the brain has the card (`candidateDelivered`), so a missing or busy brain uses no evaluation time.
    host.effects.handle('assessment', async ({ triggerId }, evalId) => {
      const candidate = this.host.engine.candidate(triggerId)
      if (candidate?.evalId !== evalId) return
      const deliver = this.deliverer
      if (!deliver) throw new Later(NO_BRAIN)
      await deliver(candidate, { kind: 'candidate', eval_id: evalId, ...candidateCard(this.host, candidate) })
      this.host.engine.candidateDelivered(evalId)
    }, { limit: () => host.paused() ? 0 : 4, retry: [5000, 60_000] })
  }
  /** Enqueues an `assessment` effect that hands `candidate`'s card to the brain. */
  request(candidate: Candidate): void { this.host.effects.enqueue('assessment', candidate.evalId, { triggerId: candidate.triggers[0]!.id }) }
  /** Drop an Eval's context and reads once it finishes; any running load for it discards its result. */
  release(evalId: string): void { this.evals.delete(evalId) }
  /**
   * Makes `deliver` the way candidates reach the brain (the brain plugin's), until the returned disposer runs. One at a time:
   * a second brain must wait for the first to go.
   */
  useDeliver(deliver: DeliverCandidate): () => void {
    if (this.deliverer) throw new Error('A brain already takes the candidates')
    this.deliverer = deliver
    return () => { if (this.deliverer === deliver) this.deliverer = undefined }
  }
  /** Whether a brain takes candidates now. */
  attached(): boolean { return this.deliverer !== undefined }
  /** The candidates whose Eval runs now, oldest Eval first: what `agency eval ls` shows. */
  pending(): Candidate[] {
    return this.host.store.threads.active().flatMap(thread => {
      const evaluation = thread.evaluating
      const trigger = evaluation && (evaluation.primary ?? evaluation.triggerIds[0])
      const candidate = trigger ? this.host.engine.candidate(trigger) : undefined
      return candidate && candidate.evalId === evaluation!.id ? [{ candidate, startedAt: evaluation!.startedAt }] : []
    }).sort((a, b) => a.startedAt.localeCompare(b.startedAt)).map(item => item.candidate)
  }
  /** The candidate of the Eval `evalId`, while it runs. */
  candidateOf(evalId: string): Candidate | undefined { return this.pending().find(candidate => candidate.evalId === evalId) }
  /**
   * A person's decision on the Eval `evalId`, which the Engine records under the Policy as any decision: an accept of an
   * inferred candidate is refused outside `auto` mode (`notExplicit`), as it is for the brain.
   * @throws AssessmentRefused for an Eval that is not running (`not_found`), an outcome that does not parse (`invalid_params`),
   * or one that names the reserved node rule (`forbidden`).
   */
  decideFromPerson(evalId: string, outcome: unknown): Decision {
    const candidate = this.candidateOf(evalId)
    if (!candidate) throw new AssessmentRefused('not_found', `No Eval ${evalId} is running; it was decided, timed out or never started`)
    const parsed = PersonOutcomeSchema.safeParse(outcome)
    if (!parsed.success) throw new AssessmentRefused('invalid_params', parsed.error.issues.map(issue => `${issue.path.join('.') || 'outcome'}: ${issue.message}`).join('; '))
    const value = parsed.data
    if (value.kind === 'accept' && namesRunNodeRule(value.rules)) throw new AssessmentRefused('forbidden', RESERVED)
    let decided: AssessmentOutcome
    if (value.kind === 'accept') {
      const { recipe, acknowledgement, name, ...accept } = value
      decided = { ...accept, name: name ?? personTicketName(value.title), ...acknowledgement ? { acknowledgement: checkedImText(acknowledgement) } : {},
        audit: { by: 'person', ...recipe ? { recipe } : {} } }
    } else decided = { ...value, audit: { by: 'person' } }
    return this.host.engine.decide(candidate.triggers[0]!.id, { ...decided, evalId })
  }
  /** Whether `evalId` is still the active evaluation for `trigger`. */
  private live(evalId: string, trigger: Trigger): boolean { return this.host.engine.candidate(trigger.id)?.evalId === evalId }
  /** Resolve the active evaluation for a trigger; historical triggers have none, and explicit requests are routed instead. */
  private evalFor(triggerId: string): { candidate: Candidate; trigger: Trigger } {
    const candidate = this.host.engine.candidate(triggerId)
    if (!candidate) throw new Error('No assessment is in progress for this trigger; it was already decided, timed out, or never reached assessment')
    if (candidate.strength === 'explicit') throw new Error(EXPLICIT)
    const trigger = candidate.triggers.find(item => item.id === triggerId)!
    return { candidate, trigger }
  }
  /** Returns or initializes the read cache for `evalId`, seeded with the trigger's own message; throws if `evalId` has finished. */
  private reads(evalId: string, trigger: Trigger): EvalReads {
    let reads = this.evals.get(evalId)
    if (!reads) {
      // Reject reads after the evaluation ends so completed evaluations do not retain cached state.
      if (!this.live(evalId, trigger)) throw new Error(FINISHED)
      const context = this.host.sources.threadContext(trigger)
      reads = { cache: { snapshots: new Map(), messages: new Map([[context?.messageId ?? '', trigger.text]]), cursors: new Set() } }
      this.evals.set(evalId, reads)
    }
    return reads
  }
  /** Loads and caches the initial bounded thread window once per evaluation (including after a host restart). */
  private async seed(evalId: string, trigger: Trigger, caller?: AbortSignal): Promise<void> {
    caller?.throwIfAborted()
    const reads = this.reads(evalId, trigger)
    if (reads.context || reads.error !== undefined) return
    const thread: TriggerContext | undefined = this.host.sources.threadContext(trigger)
    if (!thread) { reads.error = NO_CONTEXT; return }
    let loading = reads.loading
    if (!loading) {
      // Guard against concurrent completion or replacement while async context loading is running.
      const current = () => this.evals.get(evalId)?.loading === loading
      // Defer start until `reads.loading` is assigned below so `current()` holds from the first step.
      loading = Promise.resolve().then(async () => {
        try {
          const timeout = AbortSignal.timeout(this.host.machine.admissionContextTimeoutMs)
          const signal = AbortSignal.any([this.controller.signal, ...(caller ? [caller] : []), timeout])
          const context = await admissionContext(thread, this.host.commands.withSignal(signal), this.host.machine.admissionContextMaxPages)
          if (!current()) return
          reads.context = context
          // Allow pagination to continue from the end of the initial window.
          if (context.next) reads.cache.cursors.add(context.next)
          for (const message of context.messages) if (!message.deleted) reads.cache.messages.set(message.id, message.text)
        } catch (error) {
          caller?.throwIfAborted()
          if (current()) reads.error = `Thread context unavailable: ${String(error).slice(0, 300)}. Use orchestrator_eval_read before deciding based on missing context.`
        }
      }).finally(() => { if (current()) delete reads.loading })
      reads.loading = loading
    }
    await loading
    caller?.throwIfAborted()
    if (!this.live(evalId, trigger)) throw new Error(FINISHED)
  }
  /**
   * Returns the `orchestrator_eval` payload: the trigger's text once (up to `TRIGGER_CHARS`), batch peers, related tickets
   * on the thread, the Policy version its Eval was built from, and the initial thread window (first five messages and five
   * on either side of the trigger, truncated to `WINDOW_CHARS` or `NEAR_CHARS` for its two nearest neighbours, plus other
   * loaded messages as `STUB_CHARS` previews; `orchestrator_eval_read` reads any message in full by ID).
   */
  async context(triggerId: string, signal?: AbortSignal) {
    const { candidate, trigger } = this.evalFor(triggerId)
    await this.seed(candidate.evalId, trigger, signal)
    const { context, error } = this.evals.get(candidate.evalId) ?? {}
    const source = this.host.sources.threadContext(trigger)
    const cut = (text: string, limit: number) => text.length <= limit ? { text } : { text: `${text.slice(0, limit)}…`, chars: text.length }
    const thread = context ? (() => {
      const shown = new Map(context.window.entries.map(entry => [entry.message.id, entry]))
      const at = context.messages.findIndex(message => message.id === source?.messageId)
      const messages = context.messages.map((message, index) => {
        const author = { id: message.id, from: message.from, ...message.bot ? { bot: true } : {} }
        if (message.deleted) return { ...author, deleted: true }
        if (!shown.has(message.id)) return { ...author, preview: message.text.replace(/\s+/g, ' ').slice(0, STUB_CHARS) }
        // The trigger's own text is already included once at the top level.
        if (index === at) return { ...author, at: message.at, trigger: true }
        const near = at >= 0 && Math.abs(index - at) <= 2
        return { ...author, at: message.at, ...cut(message.text, near ? NEAR_CHARS : WINDOW_CHARS) }
      })
      return { complete: context.complete, loaded_messages: context.messages.length, source_found: context.window.source_found,
        ...context.next ? { next_cursor: context.next } : {}, messages }
    })() : { error: error ?? 'Call orchestrator_eval to load initial context', complete: false }
    const settings = this.host.store.settings()
    const others = candidate.triggers.filter(item => item.id !== trigger.id)
    return { trigger_id: trigger.id, strength: candidate.strength, mode: settings.eval.mode,
      source: { kind: trigger.source, actor: trigger.actor.id, thread: threadKey(trigger.threads[0]!), ...(trigger.url ? { url: trigger.url } : {}) },
      ...cut(trigger.text, TRIGGER_CHARS),
      ...others.length ? { batch: others.map(item => {
        const text = cut(item.text, WINDOW_CHARS)
        return { trigger_id: item.id, actor: item.actor.id, at: item.at, ...text, ...'chars' in text ? { read: `trigger/${item.id}` } : {} }
      }) } : {},
      // The rules are in the brain's Policy section, which names the version the candidate's Eval was built from.
      ...relatedTickets(candidate.tickets), policy_version: candidate.policyVersion,
      thread }
  }
  /** Serves bounded paginated text from the evaluation's thread context for `orchestrator_eval_read`. */
  async read(read: EvalRead, signal: AbortSignal) {
    const { candidate, trigger } = this.evalFor(read.trigger_id)
    await this.seed(candidate.evalId, trigger, signal)
    const { cache } = this.reads(candidate.evalId, trigger)
    const { snapshots, messages, cursors } = cache
    const cacheKey = JSON.stringify([read.resource, read.cursor, read.message_id])
    if (read.offset > 0) {
      const cached = snapshots.get(cacheKey)
      if (cached === undefined) throw new Error('Read this resource at offset 0 first')
      return textPage(read.resource, cached, read.offset, 4000)
    }
    let body: string
    const source = this.host.sources.threadContext(trigger)
    if (read.resource === 'message') {
      const message = messages.get(read.message_id ?? source?.messageId ?? '')
      if (message === undefined) throw new Error('Unknown message reference. Use resource=root/parent or read the thread first; copy a returned message read call.')
      body = message
    } else {
      if (!source) throw new Error(NO_CONTEXT)
      if (read.cursor !== undefined && !cursors.has(read.cursor)) throw new Error('Unknown thread cursor. First call {resource:"thread"}; then copy the returned next_read exactly.')
      const commands = this.host.commands.withSignal(AbortSignal.any([this.controller.signal, signal]))
      const result = await source.read(commands, read.resource, read.cursor)
      for (const message of result.messages) if (!message.deleted) messages.set(message.id, message.text)
      if (result.next) cursors.add(result.next)
      const next = result.next ? { trigger_id: trigger.id, resource: 'thread', cursor: result.next } : null
      body = JSON.stringify({ next_read: next, ...result.body })
    }
    snapshots.set(cacheKey, body)
    return textPage(read.resource, body, read.offset, 4000)
  }
  /**
   * Converts the brain's assessment into an outcome under current settings and passes it to `Engine.decide` for policy
   * verification. An assessment that names the reserved node rule is refused before anything is recorded.
   */
  async decide(triggerId: string, result: AssessmentResult, signal?: AbortSignal): Promise<{ state: string; ticket_id?: string; reason: string }> {
    if (namesRunNodeRule(result.rule_assessments.map(rule => rule.rule_id))) throw new AssessmentRefused('forbidden', RESERVED)
    const { candidate } = this.evalFor(triggerId)
    signal?.throwIfAborted()
    let outcome: AssessmentOutcome = assessmentOutcome(result, this.host.store.settings(), candidate.strength)
    if (outcome.kind === 'accept' && outcome.acknowledgement) outcome = { ...outcome, acknowledgement: checkedImText(outcome.acknowledgement) }
    const decision = this.host.engine.decide(triggerId, { ...outcome, evalId: candidate.evalId })
    return { state: decision.kind, ...(decision.ticketId ? { ticket_id: decision.ticketId } : {}), reason: reasonText(decision.reason) }
  }
  /** Aborts any in-flight thread context reads when the floor stops. */
  stop(): void { this.controller.abort() }
}
