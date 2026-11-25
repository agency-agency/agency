// Derived from mecattaf/dsh-superagent-prototype@27e244b (MIT), src/executor/dshd.ts
// Changed: unitName became workerName for hc's 32-character name rule; isIdShaped and isValidName port herdr-core v0.1.22 check_name and id_shaped.

/** The longest hc terminal name, in bytes. */
export const NAME_MAX = 32

/** The prefix of every floor worker name; it keeps the name from being id-shaped. */
export const NAME_PREFIX = 'fl'

const ID_SHAPED = /^t[1-9][0-9bcdfghjkmnpqrstvwxyz]*$/
const VALID_NAME = /^[a-z0-9][a-z0-9._-]*$/
const EXECUTION_NAME = /^[a-z0-9][a-z0-9._-]*$/
const SEPARATORS = /[-_.]+$/

/** hc's id rule: `t`, a digit 1-9, then only id symbols. */
export function isIdShaped(name: string): boolean {
  return ID_SHAPED.test(name)
}

/** hc's name rule (check_name): 1-32 of a-z 0-9 - _ ., first a letter or digit, not id-shaped. */
export function isValidName(name: string): boolean {
  return name.length >= 1 && name.length <= NAME_MAX && VALID_NAME.test(name) && !isIdShaped(name)
}

/** The hc terminal name of the kth Assignment of a Ticket. */
export function workerName(executionName: string | undefined, ticketId: string, k: number): string {
  if (!Number.isSafeInteger(k) || k <= 0) {
    throw new RangeError(`assignment number must be a positive safe integer, not ${String(k)}`)
  }
  const ticket = sanitiseTicketId(ticketId)
  const suffix = `-a${k}`
  if (executionName !== undefined && EXECUTION_NAME.test(executionName)) {
    const preferred = `${NAME_PREFIX}-${executionName}${suffix}`
    if (preferred.length <= NAME_MAX) return requireName(preferred)
    const ticket8 = ticket.slice(0, 8)
    const tail = `-${ticket8}${suffix}`
    const head = cutHead(executionName, NAME_MAX - NAME_PREFIX.length - 1 - tail.length)
    if (head !== '') return requireName(`${NAME_PREFIX}-${head}${tail}`)
  }
  const fallback = `${NAME_PREFIX}-${ticket.slice(0, 12)}${suffix}`
  if (fallback.length > NAME_MAX) {
    throw new RangeError(`worker name ${JSON.stringify(fallback)} exceeds ${NAME_MAX} characters`)
  }
  return requireName(fallback)
}

/** The ticket id in hc's alphabet: lowercase, other characters as `-`, no leading or trailing `-`. */
function sanitiseTicketId(ticketId: string): string {
  const ticket = ticketId.toLowerCase().replace(/[^a-z0-9]/g, '-').replace(/^-+|-+$/g, '')
  if (ticket === '') throw new RangeError(`ticket id ${JSON.stringify(ticketId)} has no usable characters`)
  return ticket
}

/** The longest prefix of `executionName` within `headRoom` characters, without trailing separators. */
function cutHead(executionName: string, headRoom: number): string {
  return headRoom <= 0 ? '' : executionName.slice(0, headRoom).replace(SEPARATORS, '')
}

/** The name itself, asserted against hc's rule (a failure here is a bug in this module). */
function requireName(name: string): string {
  if (!isValidName(name)) throw new Error(`invalid worker name ${JSON.stringify(name)}`)
  return name
}
