import { describe, expect, it } from 'vitest'

import {
  CLOSURE_REASONS,
  ClosureError,
  MAX_TARGET_CHARS,
  TARGET_REQUIRED,
  describeClosure,
  encodeClosure,
  isClosureReason,
  parseClosure,
  validateClosure,
} from '../src/closure.ts'
import type { Closure } from '../src/closure.ts'

function codeOf(fn: () => unknown): ClosureError['code'] {
  try {
    fn()
  } catch (error) {
    expect(error).toBeInstanceOf(ClosureError)
    return (error as ClosureError).code
  }
  throw new Error('expected the call to throw')
}

describe('closure reasons', () => {
  it('lists the six reasons and the three that need a target', () => {
    expect(CLOSURE_REASONS).toEqual(['no-follow-on', 'superseded', 'denied', 'canceled', 'escalation', 'handed_off_to'])
    expect([...TARGET_REQUIRED]).toEqual(['superseded', 'escalation', 'handed_off_to'])
    expect(isClosureReason('denied')).toBe(true)
    expect(isClosureReason('done')).toBe(false)
  })

  it('encodes and parses back every reason', () => {
    const cases: Array<[Closure, string]> = [
      [{ reason: 'no-follow-on' }, 'no-follow-on'],
      [{ reason: 'superseded', target: 't-123' }, 'superseded:t-123'],
      [{ reason: 'denied', target: 'out of scope' }, 'denied:out of scope'],
      [{ reason: 'denied' }, 'denied'],
      [{ reason: 'canceled', target: 'withdrawn' }, 'canceled:withdrawn'],
      [{ reason: 'canceled' }, 'canceled'],
      [{ reason: 'escalation', target: 'tom' }, 'escalation:tom'],
      [{ reason: 'handed_off_to', target: 'reviewer' }, 'handed_off_to:reviewer'],
    ]
    for (const [closure, text] of cases) {
      expect(encodeClosure(closure)).toBe(text)
      expect(parseClosure(text)).toEqual(closure)
      expect(validateClosure(closure.reason, closure.target)).toEqual(closure)
    }
  })

  it('refuses a missing reason', () => {
    for (const reason of [undefined, '', '   ']) {
      expect(codeOf(() => validateClosure(reason))).toBe('missing_reason')
    }
  })

  it('refuses an unknown reason', () => {
    for (const reason of ['done', 'Superseded', 'blocked_on']) {
      expect(codeOf(() => validateClosure(reason))).toBe('unknown_reason')
    }
  })

  it('refuses a missing target', () => {
    for (const reason of ['superseded', 'escalation', 'handed_off_to'] as const) {
      expect(codeOf(() => validateClosure(reason))).toBe('missing_target')
      expect(codeOf(() => validateClosure(reason, ''))).toBe('missing_target')
      expect(codeOf(() => validateClosure(reason, '  '))).toBe('missing_target')
    }
    expect(codeOf(() => parseClosure('superseded:'))).toBe('missing_target')
    expect(codeOf(() => parseClosure('escalation:  '))).toBe('missing_target')
  })

  it('refuses an invalid target', () => {
    const tooLong = 'x'.repeat(MAX_TARGET_CHARS + 1)
    for (const target of [tooLong, 'a\nb', 'a\tb', 'a\u0085b']) {
      expect(codeOf(() => validateClosure('superseded', target))).toBe('invalid_target')
    }
    const max = 'x'.repeat(MAX_TARGET_CHARS)
    expect(validateClosure('superseded', max)).toEqual({ reason: 'superseded', target: max })
  })

  it('keeps colons in a target', () => {
    expect(parseClosure('handed_off_to:floor:abc')).toEqual({ reason: 'handed_off_to', target: 'floor:abc' })
  })

  it('encodeClosure refuses an invalid closure', () => {
    expect(codeOf(() => encodeClosure({ reason: 'superseded' }))).toBe('missing_target')
  })

  it('allows an optional target on every reason', () => {
    expect(encodeClosure({ reason: 'no-follow-on', target: 'note' })).toBe('no-follow-on:note')
    expect(parseClosure('no-follow-on:note')).toEqual({ reason: 'no-follow-on', target: 'note' })
  })

  it('describes a closure', () => {
    expect(describeClosure({ reason: 'superseded', target: 't-123' })).toBe('superseded by t-123')
    expect(describeClosure({ reason: 'handed_off_to', target: 'reviewer' })).toBe('handed off to reviewer')
    expect(describeClosure({ reason: 'escalation', target: 'tom' })).toBe('escalation to tom')
    expect(describeClosure({ reason: 'denied', target: 'out of scope' })).toBe('denied: out of scope')
    expect(describeClosure({ reason: 'canceled' })).toBe('canceled')
    expect(describeClosure({ reason: 'no-follow-on' })).toBe('no follow-on')
  })

  it('raises ClosureError with a code', () => {
    try {
      validateClosure('done')
    } catch (error) {
      expect(error).toBeInstanceOf(ClosureError)
      expect((error as ClosureError).code).toBe('unknown_reason')
      return
    }
    throw new Error('expected validateClosure to throw')
  })
})
