// Derived from devswha/ovis@741a7f1d (MIT), shared/attention.ts
// Changed (X1): the rules themselves (the seen label, the done-by-turn rule, the roll-up order, the harness names) are
// @factory-floor/hc-client's, the one home of the Ovis rips (orchestrator resolution 14). Kept here: chat's own word set
// over them (no `waiting`, a Herdr v1 word hc never reports, so it shows as unknown; null reads as no word) and the
// worker-index groups (agentGroup, AGENT_GROUPS), which hc-client left out with the other list orderings.
import {
  type KnownStatus as HcKnownStatus,
  knownStatus as hcKnownStatus,
  rollupStatus as hcRollupStatus,
  shownStatusOfWord as hcShownStatusOfWord,
} from '@factory-floor/hc-client'

export { AGENT_BINARIES, paneAgent, processAgent, reportedAgent, SEEN_LABEL, seenTurnOf, type PaneFacts } from '@factory-floor/hc-client'

/** The 7501 words chat shows as themselves; every other word (error, waiting, a word nobody knows, none) is unknown. */
export type KnownStatus = Exclude<HcKnownStatus, 'waiting'>

const chatWord = (known: HcKnownStatus): KnownStatus => (known === 'waiting' ? 'unknown' : known)

/**
 * A program's 7501 word in the words chat knows. `error` says nothing about the turn having finished, so it shows as
 * unknown, never as done (Ovis lesson, 21 Nov; S1 §4.2).
 */
export function knownStatus(word?: string | null): KnownStatus {
  return chatWord(hcKnownStatus(word ?? undefined))
}

/** One state for a row that stands for several workers (hc-client's order: blocked, done, working, idle). */
export function rollupStatus(statuses: ReadonlyArray<string | null | undefined>): KnownStatus {
  return chatWord(hcRollupStatus(statuses.map((status) => knownStatus(status))))
}

/**
 * The state a terminal shows: hc-client's `herdr.seen` and first-turn rule over the program's word as chat knows it,
 * so a word chat does not know stays unknown whatever the turn and the label say.
 */
export function shownStatusOfWord(
  word: string | null | undefined,
  turn: number | undefined,
  labels: Readonly<Record<string, string>> | undefined,
  firstTurn?: number,
): KnownStatus {
  return knownStatus(hcShownStatusOfWord(knownStatus(word), turn, labels, firstTurn))
}

/** The groups a worker index draws, in order. */
export const AGENT_GROUPS = ['blocked', 'working', 'done', 'idle'] as const
export type AgentGroup = (typeof AGENT_GROUPS)[number]

/** The group a shown state files a worker under: a state nobody knows rests with the idle ones. */
export function agentGroup(status: string | null | undefined): AgentGroup {
  const known = knownStatus(status)
  return known === 'unknown' ? 'idle' : known
}
