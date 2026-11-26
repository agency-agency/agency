import { describe, expect, it } from 'vitest'
import { scoreTable, wfcAccept } from '@factory-floor/wfc-harness'
import { runner } from '../src/wfc-runner.ts'

describe('wfc-v5 against the wfc-harness yardstick', () => {
  it('passes all five fixtures', async () => {
    const report = await wfcAccept(runner, { timeoutMs: 10_000 })
    expect(report.passed, scoreTable(report)).toBe(report.total)
    expect(report.total).toBe(5)
  })
})
