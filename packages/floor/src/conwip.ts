// Derived from agency-agency/substrate@6e6a722 (own), packages/planning/src/heuristics/conwip.ts
// Changed: effect Option replaced by undefined; the axes are floor, recipe and namespace instead of level, namespace and family.
/**
 * CONWIP for the floor: a worker launch is admitted only when every declared
 * cap it is charged against has slack. Queued work never expires; it waits.
 * Caps are data, read from config, and nothing here computes one.
 *
 * The gate names the single binding cap, so a held launch says which cap holds it.
 */

/** The three axes an item can be charged against on the floor. */
export type ConwipAxis = 'floor' | 'recipe' | 'namespace'

/** The one subject of the floor axis: every item is charged to it. */
export const FLOOR_SUBJECT = 'floor'

/** A declared work-in-process cap on one axis. */
export interface ConwipCap {
  /** Which axis this cap runs on. */
  readonly axis: ConwipAxis
  /** The name of the floor, recipe or namespace capped. */
  readonly subject: string
  /** The cap itself, read from config. */
  readonly cap: number
}

/** An item asking to be admitted. */
export interface ConwipItem {
  /** The recipe that will run it. */
  readonly recipe: string
  /** The namespace it belongs to, when it has one. */
  readonly namespace?: string | undefined
}

/** A current released-or-in-flight count on one recipe and namespace. */
export interface WipCount {
  /** The recipe the count is charged to. */
  readonly recipe: string
  /** The namespace the count is charged to, when it has one. */
  readonly namespace?: string | undefined
  /** How many items are held. */
  readonly count: number
}

/** The three counts an item is charged against. */
export interface ConwipContext {
  /** Declared caps on every axis. */
  readonly caps: ReadonlyArray<ConwipCap>
  /** Current released-or-in-flight counts. */
  readonly wip: ReadonlyArray<WipCount>
}

/** Whether an item fits under every cap it is charged against. */
export interface ConwipVerdict {
  /** True when every cap has slack. */
  readonly admissible: boolean
  /** The single binding cap, when one binds. */
  readonly binding?: ConwipCap | undefined
  /** Slack remaining on the tightest cap, floored at zero. */
  readonly slack: number
}

/** The subject an entry is charged to on one axis, or undefined when it has none. */
const subjectOf = (axis: ConwipAxis, entry: ConwipItem | WipCount): string | undefined => {
  if (axis === 'floor') return FLOOR_SUBJECT
  if (axis === 'recipe') return entry.recipe
  return entry.namespace
}

/** The first declared cap for an axis and subject, like the donor. */
const capFor = (caps: ReadonlyArray<ConwipCap>, axis: ConwipAxis, subject: string): ConwipCap | undefined => {
  for (const cap of caps) {
    if (cap.axis === axis && cap.subject === subject) return cap
  }
  return undefined
}

/**
 * Counts current work in process against one axis.
 *
 * @param wip - Per-recipe and per-namespace counts as the floor maintains them.
 * @param axis - Which of the three axes to sum over.
 * @param subject - The floor, recipe or namespace name.
 * @returns The number of released or in-flight items charged to that subject.
 */
export const wipOn = (wip: ReadonlyArray<WipCount>, axis: ConwipAxis, subject: string): number => {
  let total = 0
  for (const entry of wip) {
    if (subjectOf(axis, entry) === subject) total += entry.count
  }
  return total
}

/**
 * Tests one item against every cap it is charged against.
 *
 * Charges are additive along three axes at once: the floor, the item's recipe,
 * and its namespace. An undeclared cap does not block; a declared cap with no
 * slack does, and the verdict names it.
 *
 * @param item - The candidate.
 * @param context - Declared caps and current counts.
 * @param pendingAdmits - Admits already proposed in this same pass, so a single
 *   evaluation cannot release past a cap by counting only what the floor holds.
 * @returns Whether the item fits, the binding cap when it does not, and the
 *   slack on the tightest cap.
 */
export const conwipVerdict = (
  item: ConwipItem,
  context: ConwipContext,
  pendingAdmits: ReadonlyArray<ConwipItem>,
): ConwipVerdict => {
  const axes: ReadonlyArray<ConwipAxis> = ['floor', 'recipe', 'namespace']

  let tightest = Number.POSITIVE_INFINITY
  let binding: ConwipCap | undefined

  for (const axis of axes) {
    const subject = subjectOf(axis, item)
    if (subject === undefined) continue

    const declared = capFor(context.caps, axis, subject)
    if (declared === undefined) continue

    const pending = pendingAdmits.filter((candidate) => subjectOf(axis, candidate) === subject).length
    const used = wipOn(context.wip, axis, subject) + pending
    const slack = declared.cap - used
    if (slack < tightest) {
      tightest = slack
      if (slack <= 0) binding = declared
    }
  }

  const slack = Number.isFinite(tightest) ? Math.max(0, tightest) : Number.POSITIVE_INFINITY
  return { admissible: binding === undefined, binding, slack }
}

/**
 * Derives the cap list from a floor cap and a set of recipe and namespace caps.
 *
 * @param floorCap - The single floor-wide cap, when one is declared.
 * @param recipeCaps - Per-recipe caps, from config.
 * @param namespaceCaps - Per-namespace caps, where a namespace declares one.
 * @returns One flat cap list for `conwipVerdict`.
 */
export const conwipCaps = (
  floorCap: number | undefined,
  recipeCaps: ReadonlyArray<readonly [string, number]>,
  namespaceCaps: ReadonlyArray<readonly [string, number]>,
): ReadonlyArray<ConwipCap> => {
  const caps: ConwipCap[] = []
  if (floorCap !== undefined) caps.push({ axis: 'floor', subject: FLOOR_SUBJECT, cap: floorCap })
  for (const [subject, cap] of recipeCaps) caps.push({ axis: 'recipe', subject, cap })
  for (const [subject, cap] of namespaceCaps) caps.push({ axis: 'namespace', subject, cap })
  return caps
}

/** The text the executor puts in its Later error and status prints. */
export const heldBy = (cap: ConwipCap): string => `held by cap ${cap.axis}:${cap.subject} ${cap.cap}`
