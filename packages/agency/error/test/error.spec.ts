import { describe, expect, it } from 'vitest'
import { AgencyError } from '../src/index.ts'

class SampleError extends AgencyError {}

describe('AgencyError', () => {
  it('keeps the code property', () => {
    const error = new AgencyError('failed', 'FAILED')
    expect(error.code).toBe('FAILED')
    expect(error.message).toBe('failed')
    expect(error.name).toBe('AgencyError')
  })

  it('keeps the cause property', () => {
    const cause = new Error('underlying failure')
    const error = new SampleError('operation failed', 'SAMPLE_FAILED', { cause })
    expect(error.cause).toBe(cause)
    expect(error.code).toBe('SAMPLE_FAILED')
  })

  it('is an instanceof Error and sets name to the subclass', () => {
    const error = new SampleError('operation failed', 'SAMPLE_FAILED')
    expect(error).toBeInstanceOf(Error)
    expect(error).toBeInstanceOf(AgencyError)
    expect(error).toBeInstanceOf(SampleError)
    expect(error.name).toBe('SampleError')
  })
})
