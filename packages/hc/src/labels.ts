// The hc labels the floor puts on its terminals, and the `caller` it names itself with (plan P2 §2.6). The floor
// types only into terminals that carry its own `floor.id`; every boot sweep and subscription filters on it.

export const LABEL = {
  /** The store's master id: which floor owns the terminal. */
  id: 'floor.id',
  ticket: 'floor.ticket',
  assignment: 'floor.assignment',
  recipe: 'floor.recipe',
  /** The worker's name on the floor (for standing workers and the brain, the `worker-binding:` key). */
  worker: 'floor.worker',
  /** `worker` or `brain`. */
  role: 'floor.role',
  /** The agency the worker's Ticket came from, by its id (`master` for the home directory's). */
  agency: 'floor.agency',
  /** A workflow run id, for a node's Ticket. */
  run: 'floor.run',
  /** The node id within that run. */
  node: 'floor.node',
} as const

export type LabelField = keyof typeof LABEL
export type LabelKey = (typeof LABEL)[LabelField]

export const FLOOR_ROLES = ['worker', 'brain'] as const
export type FloorRole = (typeof FLOOR_ROLES)[number]

/** What the floor knows about one of its terminals, as labels carry it. */
export interface FloorLabelValues {
  masterId: string
  ticket?: string
  assignment?: string
  recipe?: string
  worker?: string
  role?: FloorRole
  agency?: string
  run?: string
  node?: string
}

const CALLER_PREFIX = 'floor:'

/** The hc `caller` of every floor call: `floor:<master id>`. It never parses as a terminal id, so runs get no parent. */
export function caller(masterId: string): string {
  requireValue('masterId', masterId)
  return `${CALLER_PREFIX}${masterId}`
}

/** The master id inside a `caller` string, or undefined when it is not a floor's. */
export function callerMasterId(value: string): string | undefined {
  if (!value.startsWith(CALLER_PREFIX)) return undefined
  const id = value.slice(CALLER_PREFIX.length)
  return id === '' ? undefined : id
}

/** The labels for a floor terminal. Absent fields are left out; present ones must be non-empty. */
export function floorLabels(values: FloorLabelValues): Record<string, string> {
  requireValue('masterId', values.masterId)
  const labels: Record<string, string> = { [LABEL.id]: values.masterId }
  for (const field of Object.keys(LABEL) as LabelField[]) {
    if (field === 'id') continue
    const value = values[field]
    if (value === undefined) continue
    requireValue(field, value)
    if (field === 'role' && !(FLOOR_ROLES as readonly string[]).includes(value)) {
      throw new TypeError(`floor label role must be one of ${FLOOR_ROLES.join(', ')}, not ${JSON.stringify(value)}`)
    }
    labels[LABEL[field]] = value
  }
  return labels
}

/** The label filter selecting every terminal of one floor (boot sweep, the one subscription). */
export function floorFilter(masterId: string): Record<string, string> {
  requireValue('masterId', masterId)
  return { [LABEL.id]: masterId }
}

/** Read a terminal's floor labels back; undefined when it carries no `floor.id`. */
export function readFloorLabels(labels: Record<string, string>): FloorLabelValues | undefined {
  const masterId = labels[LABEL.id]
  if (masterId === undefined || masterId === '') return undefined
  const values: FloorLabelValues = { masterId }
  for (const field of Object.keys(LABEL) as LabelField[]) {
    if (field === 'id' || field === 'role') continue
    const value = labels[LABEL[field]]
    if (value !== undefined && value !== '') values[field] = value
  }
  const role = labels[LABEL.role]
  if (role !== undefined && (FLOOR_ROLES as readonly string[]).includes(role)) values.role = role as FloorRole
  return values
}

/** Whether a terminal belongs to this floor (its `floor.id` label is this master id). */
export function isFloorTerminal(terminal: { labels: Record<string, string> }, masterId: string): boolean {
  return terminal.labels[LABEL.id] === masterId
}

function requireValue(field: string, value: unknown): asserts value is string {
  if (typeof value !== 'string' || value === '') {
    throw new TypeError(`floor label ${field} must be a non-empty string`)
  }
}
