import { describe, expect, it, beforeEach, afterEach } from 'vitest'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import Commands from '@agency/commands'
import type { CommandCall, TableResult } from '@agency/commands'
import { readInventoryFrom } from '../src/read.ts'
import type { EntryLike } from '../src/read.ts'
import * as inventoryPlugin from '../src/index.ts'

function entry(overrides: Partial<EntryLike> & { name: string }): EntryLike {
  return {
    id: overrides.id ?? overrides.name,
    disabled: overrides.disabled,
    options: {
      id: overrides.options?.id,
      name: overrides.name,
      group: overrides.options?.group,
    },
    fiber: overrides.fiber,
  }
}

function fiberOf(state: number, rejection?: unknown): EntryLike['fiber'] {
  return {
    state,
    async await() {
      if (rejection !== undefined) throw rejection
    },
  }
}

function makeCall(role = 'person'): CommandCall {
  return {
    caller: { role },
    signal: AbortSignal.timeout(5000),
    notify: () => false,
  }
}

describe('readInventoryFrom', () => {
  it('maps fiber state 0 to pending', async () => {
    const entries = await readInventoryFrom([entry({ name: 'a', fiber: fiberOf(0) })])
    expect(entries).toHaveLength(1)
    expect(entries[0]!.phase).toBe('pending')
  })

  it('maps fiber state 1 to loading', async () => {
    const entries = await readInventoryFrom([entry({ name: 'a', fiber: fiberOf(1) })])
    expect(entries).toHaveLength(1)
    expect(entries[0]!.phase).toBe('loading')
  })

  it('maps fiber state 2 to active and enabled', async () => {
    const entries = await readInventoryFrom([entry({ name: 'a', fiber: fiberOf(2) })])
    expect(entries).toHaveLength(1)
    expect(entries[0]!.phase).toBe('active')
    expect(entries[0]!.enabled).toBe(true)
  })

  it('maps fiber state 3 to failed and extracts the error', async () => {
    const entries = await readInventoryFrom([
      entry({ name: 'a', fiber: fiberOf(3, new Error('boom')) }),
    ])
    expect(entries).toHaveLength(1)
    expect(entries[0]!.phase).toBe('failed')
    expect(entries[0]!.error).toBe('boom')
  })

  it('maps fiber state 4 to disposed', async () => {
    const entries = await readInventoryFrom([entry({ name: 'a', fiber: fiberOf(4) })])
    expect(entries).toHaveLength(1)
    expect(entries[0]!.phase).toBe('disposed')
  })

  it('maps a missing fiber to disposed', async () => {
    const entries = await readInventoryFrom([entry({ name: 'a', fiber: undefined })])
    expect(entries).toHaveLength(1)
    expect(entries[0]!.phase).toBe('disposed')
  })

  it('maps fiber state 5 to unloading', async () => {
    const entries = await readInventoryFrom([entry({ name: 'a', fiber: fiberOf(5) })])
    expect(entries).toHaveLength(1)
    expect(entries[0]!.phase).toBe('unloading')
  })

  it('maps an unknown fiber state to unknown', async () => {
    const entries = await readInventoryFrom([entry({ name: 'a', fiber: fiberOf(99) })])
    expect(entries).toHaveLength(1)
    expect(entries[0]!.phase).toBe('unknown')
  })

  it('skips group entries', async () => {
    const group: EntryLike = {
      id: 'g',
      options: { name: 'grp', group: true },
      fiber: fiberOf(2),
    }
    const entries = await readInventoryFrom([group, entry({ name: 'b', fiber: fiberOf(2) })])
    expect(entries).toHaveLength(1)
    expect(entries[0]!.name).toBe('b')
  })

  it('reports disabled entries as enabled: false', async () => {
    const entries = await readInventoryFrom([
      entry({ name: 'x', disabled: true, fiber: fiberOf(2) }),
    ])
    expect(entries).toHaveLength(1)
    expect(entries[0]!.enabled).toBe(false)
  })

  it('extracts a string error from a rejected fiber', async () => {
    const entries = await readInventoryFrom([
      entry({ name: 'a', fiber: fiberOf(3, 'string-error') }),
    ])
    expect(entries).toHaveLength(1)
    expect(entries[0]!.error).toBe('string-error')
  })

  it('uses options.id when present, falling back to entry.id', async () => {
    const withOptionsId = await readInventoryFrom([
      entry({ name: 'a', id: 'raw', options: { id: 'opt', name: 'a' }, fiber: fiberOf(2) }),
    ])
    expect(withOptionsId).toHaveLength(1)
    expect(withOptionsId[0]!.id).toBe('opt')

    const withoutOptionsId = await readInventoryFrom([
      entry({ name: 'a', id: 'raw', fiber: fiberOf(2) }),
    ])
    expect(withoutOptionsId).toHaveLength(1)
    expect(withoutOptionsId[0]!.id).toBe('raw')
  })
})

describe('tree command', () => {
  let tmpDir: string
  let ctx: Context
  let loaderEntries: EntryLike[]

  beforeEach(async () => {
    tmpDir = await mkdtemp(join(tmpdir(), 'inv-'))
    ctx = new Context()
    new Commands(ctx)
    loaderEntries = []
    void ctx.provide('loader' as string, { entries: () => loaderEntries })
  })

  afterEach(async () => {
    await rm(tmpDir, { recursive: true, force: true })
  })

  it('registers tree command returning TableResult and disposes cleanly', async () => {
    loaderEntries.push(
      entry({ name: 'alpha', fiber: fiberOf(2) }),
      entry({ name: 'beta', disabled: true, fiber: fiberOf(3, new Error('fail')) }),
    )

    const fiber = ctx.plugin(inventoryPlugin)
    await fiber

    expect(ctx.commands.has('tree')).toBe(true)

    const result = (await ctx.commands.dispatch('tree', {}, makeCall('person'))) as TableResult
    expect(result.columns).toEqual(['id', 'name', 'enabled', 'phase', 'error'])
    expect(result.rows).toHaveLength(2)
    expect(result.rows[0]!).toEqual(['alpha', 'alpha', true, 'active', ''])
    expect(result.rows[1]!).toEqual(['beta', 'beta', false, 'failed', 'fail'])

    const byRole = ctx.commands.list({ role: 'person' })
    const tree = byRole.find(d => d.name === 'tree')
    expect(tree).toBeDefined()
    expect(tree!.roles).toContain('person')

    await fiber.dispose()
    expect(ctx.commands.has('tree')).toBe(false)
  })
})

describe('Config', () => {
  it('is a Schemastery object that takes an empty row config', () => {
    expect(inventoryPlugin.Config({})).toEqual({})
    expect(inventoryPlugin.Config(undefined)).toEqual({})
    expect(() => inventoryPlugin.Config('not an object' as never)).toThrow()
  })
})
