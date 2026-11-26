// Derived from devswha/ovis@741a7f1d (MIT), shared/attention.ts
// Changed: only the status words, the roll-up, the `herdr.seen` rule and nestRows; the Agents-list orderings and seq memories (UI) left out.
/**
 * The rules that say which worker needs a look: the state a terminal shows, one state for several
 * terminals, and the shared "read" bit with the Herdr app and Imagine (`herdr.seen`).
 */

/** A status word as a client shows it: the program's own word, or `unknown`. Open-ended: a newer core's word still flows. */
export type AgentStatus = 'idle' | 'working' | 'blocked' | 'done' | 'unknown' | (string & {})

export type KnownStatus = 'idle' | 'working' | 'blocked' | 'done' | 'waiting' | 'unknown'

const KNOWN: Readonly<Record<string, KnownStatus>> = { idle: 'idle', working: 'working', blocked: 'blocked', done: 'done', waiting: 'waiting' }

/** The words a client knows; the rest is filed under unknown. */
export function knownStatus(status?: AgentStatus): KnownStatus {
  return (status !== undefined && Object.hasOwn(KNOWN, status) && KNOWN[status]) || 'unknown'
}

/**
 * The roll-up order: a blocked worker colours the whole group, then one that finished and was not
 * looked at yet, then a working one, then one waiting on its turn's background work, then idle.
 */
export const ROLLUP: readonly KnownStatus[] = ['blocked', 'done', 'working', 'waiting', 'idle']

/** One state for a row that stands for several terminals; unknown only when none says more. */
export function rollupStatus(statuses: ReadonlyArray<AgentStatus | undefined>): KnownStatus {
  const known = statuses.map((status) => knownStatus(status))
  return ROLLUP.find((state) => known.includes(state)) ?? 'unknown'
}

/**
 * The last turn a person looked at, shared by every Herdr client (herdr-app docs/labels.md): an
 * agent at rest whose turn is past it is done, one at or below it idle. The floor writes it too.
 */
export const SEEN_LABEL = 'herdr.seen'

/** The turn a terminal's `herdr.seen` names; null when it has none, or none a client wrote as a turn. */
export function seenTurnOf(labels: Readonly<Record<string, string>> | undefined): number | null {
  const value = labels?.[SEEN_LABEL]
  if (value === undefined || !/^\d{1,15}$/.test(value)) return null
  return Number(value)
}

/**
 * The status a terminal shows: its program's word, except that an agent at rest (`idle`, `done`)
 * whose terminal carries `herdr.seen` is done while a turn ended after the one last looked at, and
 * idle once someone looked. Without the label: a turn that ended since this process first saw the
 * terminal (`firstTurn`) is done, as the program's word is otherwise.
 */
export function shownStatusOfWord(word: AgentStatus, turn: number | undefined, labels: Readonly<Record<string, string>> | undefined, firstTurn?: number): AgentStatus {
  if (word !== 'idle' && word !== 'done') return word
  const seen = seenTurnOf(labels)
  if (seen !== null) return (turn ?? 0) > seen ? 'done' : 'idle'
  return firstTurn !== undefined && (turn ?? 0) > firstTurn ? 'done' : word
}

/** Rows ordered so each one's helpers (hc `parent`) follow it; a loop keeps its rows where they are. */
export function nestRows<T>(entries: readonly T[], idOf: (entry: T) => string, parentIdOf: (entry: T) => string | undefined): T[] {
  const byId = new Map(entries.map((entry) => [idOf(entry), entry]))
  const parentOf = (entry: T): T | undefined => {
    const parent = parentIdOf(entry)
    return parent === undefined || parent === idOf(entry) ? undefined : byId.get(parent)
  }
  const helpers = new Map<T, T[]>()
  for (const entry of entries) {
    const parent = parentOf(entry)
    if (parent) helpers.set(parent, [...(helpers.get(parent) ?? []), entry])
  }
  /** the agent at the top of a row's helpers chain; in a loop (no top), the row itself */
  const rootOf = (entry: T): T => {
    const passed = new Set<T>([entry])
    let root = entry
    for (let up = parentOf(root); up; up = parentOf(up)) {
      if (passed.has(up)) return entry
      passed.add(up)
      root = up
    }
    return root
  }
  const ordered: T[] = []
  const seen = new Set<T>()
  const add = (entry: T): void => {
    if (seen.has(entry)) return
    seen.add(entry)
    ordered.push(entry)
    for (const helper of helpers.get(entry) ?? []) add(helper)
  }
  for (const entry of entries) add(rootOf(entry))
  // a loop's rows not reached from the row that stood for it keep their place
  for (const entry of entries) add(entry)
  return ordered
}
