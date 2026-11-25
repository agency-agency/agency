// Derived from devswha/ovis@741a7f1d (MIT), shared/attention.ts
// Port (C4): kept knownStatus, rollupStatus, seenTurnOf, shownStatusOfWord and agentGroup over hc's OSC 7501 words; the
// Herdr v1 pane, seq-memory, sidebar and group-ordering helpers are dropped, and so is `waiting` (a Herdr v1 word that
// hc never reports): any word but idle, working, blocked and done is `unknown`.
//
// The rules that say which worker needs a look. Pure code, so the service, the page and a terminal screen draw the same
// state by one rule.
import { SEEN_LABEL } from '@factory-floor/chat-model/api'

export { SEEN_LABEL }

/** The 7501 words chat shows as themselves; every other word (error, a word nobody knows, none) is unknown. */
export type KnownStatus = 'idle' | 'working' | 'blocked' | 'done' | 'unknown'

const KNOWN: Readonly<Record<string, KnownStatus>> = { idle: 'idle', working: 'working', blocked: 'blocked', done: 'done' }

/**
 * A program's 7501 word in the words chat knows. `error` says nothing about the turn having finished, so it shows as
 * unknown, never as done (Ovis lesson, 21 Nov; S1 §4.2).
 */
export function knownStatus(word?: string | null): KnownStatus {
  return (typeof word === 'string' && Object.hasOwn(KNOWN, word) && KNOWN[word]) || 'unknown'
}

/** The roll-up order: a blocked worker colours the whole group, then one that finished unseen, then a working one. */
const ROLLUP: readonly KnownStatus[] = ['blocked', 'done', 'working', 'idle']

/** One state for a row that stands for several workers; unknown only when no worker says more. */
export function rollupStatus(statuses: ReadonlyArray<string | null | undefined>): KnownStatus {
  const known = statuses.map((status) => knownStatus(status))
  return ROLLUP.find((state) => known.includes(state)) ?? 'unknown'
}

/**
 * The turn a terminal's `herdr.seen` label names (the read bit every Herdr client shares, herdr-app docs/labels.md);
 * null when it has none, or none a client wrote as a turn.
 */
export function seenTurnOf(labels: Readonly<Record<string, string>> | undefined): number | null {
  const value = labels?.[SEEN_LABEL]
  if (value === undefined || !/^\d{1,15}$/.test(value)) return null
  return Number(value)
}

/**
 * The state a terminal shows: its program's word, except that a worker at rest (`idle`, `done`) whose terminal carries
 * `herdr.seen` is done while a turn ended after the one last looked at, and idle once someone looked, on any client.
 * Without the label, a turn that ended since this process first saw the terminal (`firstTurn`) is done; otherwise the
 * program's own word stands (so a `done` it reported before we started stays done).
 */
export function shownStatusOfWord(
  word: string | null | undefined,
  turn: number | undefined,
  labels: Readonly<Record<string, string>> | undefined,
  firstTurn?: number,
): KnownStatus {
  const known = knownStatus(word)
  if (known !== 'idle' && known !== 'done') return known
  const seen = seenTurnOf(labels)
  if (seen !== null) return (turn ?? 0) > seen ? 'done' : 'idle'
  return firstTurn !== undefined && (turn ?? 0) > firstTurn ? 'done' : known
}

/** The groups a worker index draws, in order. */
export const AGENT_GROUPS = ['blocked', 'working', 'done', 'idle'] as const
export type AgentGroup = (typeof AGENT_GROUPS)[number]

/** The group a shown state files a worker under: a state nobody knows rests with the idle ones. */
export function agentGroup(status: string | null | undefined): AgentGroup {
  const known = knownStatus(status)
  return known === 'unknown' ? 'idle' : known
}
