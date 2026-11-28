/**
 * Admission of workflow nodes without an Eval per node. A run was accepted once, when a person (`agency workflow start`)
 * or a scheduled occurrence's Ticket started it; each node of a running run still becomes a real Ticket with a Mandate, an
 * Assignment, a report and an event trail, and no rule is asked about it.
 *
 * Two pieces, with core unchanged:
 * - `withRunNodes` wraps the Policy: the gate admits a node Trigger of a running run whatever `eval.mode` and the admission
 *   table say, and an accept on the reserved rule `RUN_NODE_RULE` is admitted only while the `node-admit` effect is deciding.
 * - `RunNodeAssessor` wraps the Assessor: a candidate made only of node Triggers queues the durable `node-admit` effect,
 *   whose handler accepts it after the Engine's transaction commits (`Assessor.request` runs inside that transaction, so it
 *   must never call `decide` itself). Every other candidate goes to the inner Assessor.
 */
import { said, type Assessor, type Candidate, type Decision, type Engine, type GateResult, type Mandate, type Policy, type Trigger } from '@factory-floor/core'
import { KV, Later, type Effects, type Store } from '@factory-floor/store'
import type {} from '../store-types.ts'
import type { WorkflowRun } from './workflow-store.ts'
import { SOURCE } from './workflow-trigger.ts'

declare module '@factory-floor/store' {
  interface EffectPayloads {
    /** Accept a candidate made of workflow node Triggers of a running run; the key is the Eval ID. */
    'node-admit': { triggerId: string; evalId: string }
  }
}

/**
 * The rule a node Ticket is accepted under. It is reserved: the Policy admits it only inside the `node-admit` effect.
 */
export const RUN_NODE_RULE = 'run-node'
/** The receiving scope a node Mandate records as its admission row. */
export const RUN_NODE_ROW = 'run'

/** The run a node Trigger belongs to, by its id, or undefined for an unknown run. */
export type RunLookup = (runId: string) => Pick<WorkflowRun, 'state' | 'hold'> | undefined
/** The runs as the Store keeps them: the lookup the composition gives `withRunNodes` and `RunNodeAssessor`. */
export const storedRuns = (store: Pick<Store, 'get'>): RunLookup => runId => store.get(KV.workflow.run(runId))
/** Whether a Trigger is a node of a workflow run, as `nodeTrigger` makes it. */
export const isNodeTrigger = (trigger: Pick<Trigger, 'source' | 'meta'>): boolean =>
  trigger.source === SOURCE && trigger.meta.kind === 'workflow-node' && typeof trigger.meta.run === 'string'
/** Whether `rules` are exactly the reserved node rule, which nothing but the `node-admit` effect names. */
export const namesRunNodeRule = (rules: readonly string[] | undefined): boolean => !!rules?.includes(RUN_NODE_RULE)

/** Whether the `node-admit` effect is deciding a node right now; only then does the Policy admit `RUN_NODE_RULE`. */
export interface NodeAdmissions { admitting(): boolean }

/**
 * The Policy with run nodes: a node Trigger of a running run is admissible as an inferred candidate on the run's row; an
 * accept on `[RUN_NODE_RULE]` is admitted only while `admissions` decides a node; a node Mandate holds while its run runs.
 * Everything else is `base`'s.
 */
export function withRunNodes(base: Policy, runs: RunLookup, admissions: NodeAdmissions): Policy {
  const running = (meta: Record<string, unknown> | undefined): boolean =>
    meta?.kind === 'workflow-node' && typeof meta.run === 'string' && runs(meta.run)?.state === 'running'
  return {
    ...base,
    gate(trigger, thread, tickets): GateResult {
      if (!isNodeTrigger(trigger) || !running(trigger.meta)) return base.gate(trigger, thread, tickets)
      return { admissible: true, strength: 'inferred',
        basis: { source: SOURCE, scope: trigger.meta, row: RUN_NODE_ROW, via: 'admission', cell: 'unlistedUnaddressed' } }
    },
    admitsInferred(rules) {
      if (namesRunNodeRule(rules)) return rules.length === 1 && admissions.admitting()
      return base.admitsInferred(rules)
    },
    revalidate(mandate: Mandate) {
      const { basis } = mandate
      if (basis.source === SOURCE && basis.row === RUN_NODE_ROW && namesRunNodeRule(basis.rules)) return running(basis.scope)
      return base.revalidate(mandate)
    },
  }
}

/** What the node-admit handler needs of the Engine. */
export type NodeEngine = Pick<Engine, 'candidate' | 'decide'>

/** A node's Ticket name: `node-` and up to three words of its label, as the worker name rules want (1–4 kebab-case words, ≤ 32). */
export function nodeTicketName(label: string): string {
  const words = label.toLowerCase().split(/[^a-z0-9]+/).filter(Boolean).slice(0, 3)
  let name = 'node'
  for (const word of words) {
    const next = `${name}-${word}`
    if (next.length > 32) break
    name = next
  }
  return name
}

/**
 * The Assessor in front of the rule assessor: node candidates are accepted by the `node-admit` effect, every other candidate goes
 * to `inner`. A node of a run that no longer runs is ignored instead, so an aborted or failed run starts no new Ticket. A node of
 * a run on hold waits: the effect is tried again until the run is resumed, so no node starts under a hold, not even one whose
 * Trigger came before it. A held run's mandate is untouched (`withRunNodes` revalidates on `state` only), so its running nodes go on.
 */
export class RunNodeAssessor implements Assessor, NodeAdmissions {
  private deciding = false
  constructor(private readonly inner: Assessor, private readonly effects: Pick<Effects, 'enqueue' | 'handle'>,
    private readonly engine: () => NodeEngine, private readonly runs: RunLookup) {
    effects.handle('node-admit', async ({ triggerId, evalId }) => { this.admit(triggerId, evalId) }, { retry: [1000, 30_000] })
  }
  admitting(): boolean { return this.deciding }
  request(candidate: Candidate): void {
    if (candidate.triggers.length && candidate.triggers.every(isNodeTrigger)) {
      this.effects.enqueue('node-admit', candidate.evalId, { triggerId: candidate.triggers[0]!.id, evalId: candidate.evalId })
      return
    }
    this.inner.request(candidate)
  }
  release(evalId: string): void { this.inner.release?.(evalId) }
  /** Decides the node candidate of `evalId`, unless it was decided or expired since the effect was queued. */
  private admit(triggerId: string, evalId: string): Decision | undefined {
    const engine = this.engine()
    const candidate = engine.candidate(triggerId)
    if (!candidate || candidate.evalId !== evalId) return undefined
    const meta = candidate.triggers[0]!.meta
    const run = String(meta.run)
    const found = this.runs(run)
    if (found?.state !== 'running') {
      return engine.decide(triggerId, { kind: 'ignore', evalId, reason: said(`The workflow run ${run} no longer runs, so its node starts no Ticket.`) })
    }
    if (found.hold) throw new Later(`the workflow run ${run} is on hold`)
    const label = String(meta.label ?? meta.node)
    this.deciding = true
    try {
      return engine.decide(triggerId, { kind: 'accept', evalId, rules: [RUN_NODE_RULE], title: `${String(meta.workflow)} · ${label}`,
        scope: `Node ${label} of workflow ${String(meta.workflow)}, run ${run}`, name: nodeTicketName(label),
        reason: said(`A node of the workflow run ${run}, which was accepted when it started; nodes take no Eval of their own.`) })
    } finally { this.deciding = false }
  }
}
