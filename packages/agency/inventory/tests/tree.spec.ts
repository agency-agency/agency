// Donors: agency-agency/agency@0c1631b (nov-spike) packages/agency/inventory/test/inventory.spec.ts ("registers tree ... and disposes cleanly" (154) and the Config case (181)); deepseek-ai/deepseek-harness@841f76d3 packages/host/plugin-inventory/tests/inventory.spec.ts (a real Loader with `cordis:<builtin>` entries, a disabled entry, a failed fiber and its message).
// Changed: the prototype's fake loader entries are real Loader entries; the columns are DSH's field names; new: a plugin whose module throws when imported is shown as `failed to import` with its message, a missing module likewise, a plugin whose apply throws as `failed`, and `tree` still answers afterwards (the core keeps running).
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { afterEach, describe, expect, it } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import Loader from '@deepseek-ai/cordis-plugin-loader'
import Commands, { type CommandCall, type TableResult } from '@agency-agency/commands'
import * as Inventory from '../src/index.ts'

const contexts: Context[] = []
const directories: string[] = []

afterEach(async () => {
  for (const ctx of contexts.splice(0).reverse()) await ctx.fiber.dispose()
  for (const directory of directories.splice(0)) rmSync(directory, { recursive: true, force: true })
})

const call = (): CommandCall => ({ signal: AbortSignal.timeout(5000), notify: () => false })

/** A core with the Loader, the command table and the tree, in a directory that holds the plugin files. */
async function core(): Promise<{ ctx: Context; directory: string; fiber: ReturnType<Context['plugin']> }> {
  const directory = mkdtempSync('/tmp/agency-inventory-')
  directories.push(directory)
  const ctx = new Context()
  contexts.push(ctx)
  ctx.baseUrl = pathToFileURL(join(directory, 'entry.mjs')).href
  await ctx.plugin(Loader)
  await ctx.plugin(Commands)
  const fiber = ctx.plugin(Inventory)
  await fiber
  return { ctx, directory, fiber }
}

async function tree(ctx: Context): Promise<TableResult> {
  return await ctx.commands.dispatch('tree', {}, call()) as TableResult
}

function rowOf(result: TableResult, moduleName: string): unknown[] {
  const row = result.rows.find(candidate => candidate[1] === moduleName)
  if (row === undefined) throw new Error(`no row for ${moduleName}`)
  return row
}

describe('tree', () => {
  it('registers tree, with DSH field names as columns, and leaves the table when disposed', async () => {
    const { ctx, fiber } = await core()
    expect(ctx.commands.has('tree')).toBe(true)
    expect((await tree(ctx)).columns).toEqual(['entryId', 'moduleName', 'enabled', 'fiberPhase', 'diagnostic'])
    await fiber.dispose()
    expect(ctx.commands.has('tree')).toBe(false)
  })

  it('shows what is loaded: active, pending and switched off', async () => {
    const { ctx } = await core()
    ctx.loader.builtins.active = () => {}
    ctx.loader.builtins.pending = { inject: ['neverReady'], apply() {} }
    const activeId = await ctx.loader.create({ name: 'cordis:active' })
    await ctx.loader.create({ name: 'cordis:pending' })
    await ctx.loader.create({ name: 'cordis:off', disabled: true })
    const result = await tree(ctx)
    expect(rowOf(result, 'cordis:active')).toEqual([activeId, 'cordis:active', true, 'active', ''])
    expect(rowOf(result, 'cordis:pending').slice(2)).toEqual([true, 'pending', ''])
    expect(rowOf(result, 'cordis:off').slice(2)).toEqual([false, null, ''])
  })

  it('shows a plugin that fails to load as failed, with its cause, and the core keeps answering', async () => {
    const { ctx, directory } = await core()
    writeFileSync(join(directory, 'throws-at-import.mjs'), 'throw new Error("boom at import")\n')
    ctx.loader.builtins.active = () => {}
    ctx.loader.builtins.failing = { apply() { throw new Error('apply threw') } }
    await ctx.loader.create({ name: 'cordis:active' })
    await ctx.loader.create({ name: 'cordis:failing' })
    await ctx.loader.create({ name: './throws-at-import.mjs' })
    await ctx.loader.create({ name: './missing.mjs' })
    for (let again = 0; again < 2; again++) {
      const result = await tree(ctx)
      expect(rowOf(result, 'cordis:active').slice(2)).toEqual([true, 'active', ''])
      expect(rowOf(result, 'cordis:failing').slice(2)).toEqual([true, 'failed', 'apply threw'])
      expect(rowOf(result, './throws-at-import.mjs').slice(2)).toEqual([true, 'failed to import', 'boom at import'])
      const missing = rowOf(result, './missing.mjs')
      expect(missing[3]).toBe('failed to import')
      expect(String(missing[4])).toMatch(/missing\.mjs/)
    }
    expect(ctx.commands.has('tree')).toBe(true)
  })

  it('does not import a switched-off plugin to look for a failure', async () => {
    const { ctx, directory } = await core()
    writeFileSync(join(directory, 'would-throw.mjs'), 'throw new Error("must not run")\n')
    await ctx.loader.create({ name: './would-throw.mjs', disabled: true })
    expect(rowOf(await tree(ctx), './would-throw.mjs').slice(2)).toEqual([false, null, ''])
  })

  it('shows a plugin that was removed after it failed no more', async () => {
    const { ctx, directory } = await core()
    writeFileSync(join(directory, 'later.mjs'), 'throw new Error("not yet")\n')
    const id = await ctx.loader.create({ name: './later.mjs' })
    expect(rowOf(await tree(ctx), './later.mjs').slice(3)).toEqual(['failed to import', 'not yet'])
    ctx.loader.remove(id)
    expect((await tree(ctx)).rows).toEqual([])
  })
})

describe('Config', () => {
  it('is a Schemastery object that takes an empty row config', () => {
    expect(Inventory.Config({})).toEqual({})
    expect(Inventory.Config(undefined)).toEqual({})
    expect(() => Inventory.Config('not an object' as never)).toThrow()
  })
})
