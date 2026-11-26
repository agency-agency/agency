// The coverage yardstick, enforced at runtime against `HcService`: every hc method has an entry in `HC_COVERAGE`,
// every entry names a real hc method, exactly 27 entries resolve to a function member of the service, and the 9
// raw-only methods carry a non-empty reason. The service is booted without a core: it stays active and not
// connected and starts none, which is enough -- the members exist whether or not a core answers.
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Fiber } from '@deepseek-ai/cordis'
import { Context } from '@deepseek-ai/cordis'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { HC_METHODS } from '@factory-floor/hc-client'
import { HC_COVERAGE } from '../src/coverage.ts'
import HcService from '../src/service.ts'

let directory = ''
let fiber: Fiber | undefined
let ctx: Context

beforeEach(async () => {
  directory = mkdtempSync(join(tmpdir(), 'hc-coverage-'))
  ctx = new Context()
  // no core is running: the service stays active, not connected, and starts none
  fiber = await ctx.plugin(HcService, { socket: join(directory, 'hc.sock') })
})

afterEach(async () => {
  await fiber?.dispose()
  rmSync(directory, { recursive: true, force: true })
})

it('covers every hc method exactly once: 27 via members of the service, 9 rawOnly with reasons', () => {
  const hc = ctx.get('hc')!
  expect(hc).toBeInstanceOf(HcService)

  expect(Object.keys(HC_COVERAGE).sort()).toEqual([...HC_METHODS].sort())

  const via = Object.values(HC_COVERAGE).filter((entry): entry is { via: string } => 'via' in entry)
  const rawOnly = Object.values(HC_COVERAGE).filter((entry): entry is { rawOnly: string } => 'rawOnly' in entry)
  expect(via).toHaveLength(27)
  expect(rawOnly).toHaveLength(9)
  for (const entry of rawOnly) {
    expect(entry.rawOnly.length).toBeGreaterThan(0)
  }

  for (const entry of via) {
    let resolved: unknown = hc
    for (const part of entry.via.split('.')) {
      resolved = (resolved as Record<string, unknown>)[part]
    }
    expect(typeof resolved).toBe('function')
  }
})
