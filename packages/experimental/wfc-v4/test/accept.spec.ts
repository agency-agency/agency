import { describe, expect, it } from 'vitest'
import { scoreTable, wfcAccept } from '@factory-floor/wfc-harness'
import { runner } from '../src/wfc-runner.ts'

describe('wfc-v4 on the wfc-harness yardstick', () => {
  it('passes all five fixtures', async () => {
    const report = await wfcAccept(runner)
    expect(report.passed, scoreTable(report)).toBe(report.total)
  })
})
