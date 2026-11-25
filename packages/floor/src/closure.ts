// Closure reasons: any end of a Ticket made by a person or the brain names why it ended. The reason and an
// optional target are stored as `<reason>[:<target>]` in the Ticket's end reason and validated before the
// floor stops the Ticket. Three reasons require a target: superseded, escalation and handed_off_to.

/** The closure reasons, in canonical order. */
export const CLOSURE_REASONS = ['no-follow-on', 'superseded', 'denied', 'canceled', 'escalation', 'handed_off_to'] as const

/** A reason for ending a Ticket. */
export type ClosureReason = (typeof CLOSURE_REASONS)[number]

/** The reasons that must name a target. */
export const TARGET_REQUIRED: ReadonlySet<ClosureReason> = new Set<ClosureReason>(['superseded', 'escalation', 'handed_off_to'])

/** The longest allowed closure target, in characters. */
export const MAX_TARGET_CHARS = 200

/** A validated closure: a reason and an optional target. */
export interface Closure {
  readonly reason: ClosureReason
  readonly target?: string | undefined
}

/** The ways a closure can be refused. */
export type ClosureErrorCode = 'missing_reason' | 'unknown_reason' | 'missing_target' | 'invalid_target'

/** A refused closure, with a stable code. */
export class ClosureError extends Error {
  readonly code: ClosureErrorCode

  constructor(code: ClosureErrorCode, message: string) {
    super(message)
    this.name = 'ClosureError'
    this.code = code
  }
}

const REASON_LIST = CLOSURE_REASONS.join(', ')
const CONTROL_CHARS = /[\u0000-\u001F\u007F-\u009F]/
const TARGET_MEANING: Partial<Record<ClosureReason, string>> = {
  superseded: 'the successor (a ticket id or a name)',
  escalation: 'who it was handed up to',
  handed_off_to: 'the new owner (a worker name or a person)',
}

/** Narrows a string to a known closure reason. */
export function isClosureReason(value: string): value is ClosureReason {
  return (CLOSURE_REASONS as readonly string[]).includes(value)
}

/** Validates a reason and optional target, returning the normalized closure. */
export function validateClosure(reason: string | undefined, target?: string | undefined): Closure {
  if (reason === undefined || reason.trim() === '') {
    throw new ClosureError('missing_reason', `a closure reason is required: ${REASON_LIST}`)
  }
  const trimmedReason = reason.trim()
  if (!isClosureReason(trimmedReason)) {
    throw new ClosureError('unknown_reason', `unknown closure reason "${trimmedReason}": ${REASON_LIST}`)
  }
  const trimmedTarget = target?.trim()
  if (trimmedTarget !== undefined && trimmedTarget !== '') {
    if (trimmedTarget.length > MAX_TARGET_CHARS) {
      throw new ClosureError('invalid_target', `a closure target may be at most ${MAX_TARGET_CHARS} characters`)
    }
    if (CONTROL_CHARS.test(trimmedTarget)) {
      throw new ClosureError('invalid_target', 'a closure target may not contain control characters')
    }
    return { reason: trimmedReason, target: trimmedTarget }
  }
  if (TARGET_REQUIRED.has(trimmedReason)) {
    throw new ClosureError('missing_target', `${trimmedReason} needs a target: ${TARGET_MEANING[trimmedReason] ?? 'a target'}`)
  }
  return { reason: trimmedReason }
}

/** Encodes a closure as `reason` or `reason:target`, validating it first. */
export function encodeClosure(closure: Closure): string {
  const valid = validateClosure(closure.reason, closure.target)
  return valid.target === undefined ? valid.reason : `${valid.reason}:${valid.target}`
}

/** Parses `reason` or `reason:target`, splitting at the first colon only. */
export function parseClosure(text: string): Closure {
  const index = text.indexOf(':')
  if (index === -1) return validateClosure(text)
  return validateClosure(text.slice(0, index), text.slice(index + 1))
}

/** Renders a short human line for a closure. */
export function describeClosure(closure: Closure): string {
  switch (closure.reason) {
    case 'no-follow-on':
      return closure.target === undefined ? 'no follow-on' : `no follow-on: ${closure.target}`
    case 'superseded':
      return `superseded by ${closure.target}`
    case 'denied':
      return closure.target === undefined ? 'denied' : `denied: ${closure.target}`
    case 'canceled':
      return closure.target === undefined ? 'canceled' : `canceled: ${closure.target}`
    case 'escalation':
      return `escalation to ${closure.target}`
    case 'handed_off_to':
      return `handed off to ${closure.target}`
  }
}
