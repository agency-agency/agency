import { afterEach, describe, expect, it } from 'vitest'
import { lstatSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { Context, type Plugin } from '@deepseek-ai/cordis'
import { PluginPackages, readPluginMeta, type RuntimeResolution } from '@agency-agency/app-boot'
import Loader from '@deepseek-ai/cordis-plugin-loader'
import { remoteMethods } from '@agency-agency/typert-protocol'
import PluginInventoryGateway from '../src/index.ts'

const contexts: Context[] = []
const roots: string[] = []

afterEach(async () => {
  for (const ctx of contexts.splice(0).reverse()) await ctx.fiber.dispose()
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
})

const activePlugin: Plugin.Function = () => {}
const pendingPlugin: Plugin.Object = {
  inject: ['neverReady'],
  apply() {},
}

async function harness(baseUrl?: string): Promise<{
  ctx: Context
  inventory: PluginInventoryGateway
}> {
  const ctx = new Context()
  contexts.push(ctx)
  if (baseUrl !== undefined) ctx.baseUrl = baseUrl
  await ctx.plugin(Loader)
  ctx.loader.builtins.active = activePlugin
  ctx.loader.builtins.pending = pendingPlugin
  await ctx.plugin(PluginInventoryGateway)
  const inventory = ctx.get('pluginInventory') as PluginInventoryGateway
  return { ctx, inventory }
}

function metadataFixture(mode: 'native' | 'runtime') {
  const root = mkdtempSync(join(tmpdir(), 'dsh-inventory-meta-'))
  roots.push(root)
  const profilesDir = join(root, 'profiles')
  const profileDir = join(profilesDir, 'test')
  const baseDir = mode === 'runtime' ? profileDir : root
  mkdirSync(baseDir, { recursive: true })
  const baseUrl = pathToFileURL(join(baseDir, 'entry.mjs')).href
  const dir = mode === 'runtime'
    ? join(root, 'installation', 'node_modules', 'local-plugin')
    : join(root, 'node_modules', 'local-plugin')
  const resolution: RuntimeResolution = {
    profilesDir, profileDir, localPackageNames: [], linkedRoots: [],
    entries: [{ name: 'local-plugin', packageDir: dir, version: undefined,
      declarer: join(dir, 'package.json'), scope: 'installation' }],
  }
  const expectUnlinked = () => {
    expect(lstatSync(dir).isDirectory()).toBe(true)
    for (const path of [
      join(profileDir, 'node_modules'), join(profilesDir, 'node_modules'),
      join(root, 'node_modules'), join(profileDir, '.agency-module-fallback'),
    ]) expect(lstatSync(path, { throwIfNoEntry: false }), path).toBeUndefined()
  }
  return { dir, baseUrl, resolution, expectUnlinked }
}

describe('PluginInventoryGateway', () => {
  it.each(['native', 'runtime'] as const)('reads local metadata while the package entry remains disabled with %s resolution', async (mode) => {
    const { dir, baseUrl, resolution, expectUnlinked } = metadataFixture(mode)
    mkdirSync(join(dir, 'locale'), { recursive: true })
    writeFileSync(join(dir, 'package.json'), JSON.stringify({
      name: 'local-plugin', exports: { './feature': './index.js', './feature/locale/*.json': './locale/*.json' },
    }))
    writeFileSync(join(dir, 'index.js'), 'throw new Error("metadata must not execute the plugin")\n')
    writeFileSync(join(dir, 'locale', 'en.json'), '{"meta":{"title":"Local plugin","description":"Local description"}}')
    if (mode === 'runtime') {
      expectUnlinked()
      expect(readPluginMeta('local-plugin/feature', baseUrl)).toBeUndefined()
    }
    const { ctx, inventory } = await harness(baseUrl)
    await ctx.plugin(PluginPackages, mode === 'runtime' ? { resolution } : {})
    await ctx.loader.create({ name: 'local-plugin/feature', disabled: true })
    expect((await inventory.list()).entries).toMatchObject([{
      enabled: false, fiberPhase: null, meta: { title: { en: 'Local plugin' }, description: { en: 'Local description' } },
    }])
    if (mode === 'runtime') {
      expectUnlinked()
      await ctx.fiber.dispose()
      expect(readPluginMeta('local-plugin/feature', baseUrl)).toBeUndefined()
      expectUnlinked()
    }
  })

  it('publishes one direct list method under the pluginInventory namespace', async () => {
    const { inventory } = await harness()
    expect(inventory.typertRemote).toMatchObject({
      serviceKey: 'pluginInventory',
      namespace: 'pluginInventory',
    })
    expect(remoteMethods(inventory)).toEqual([
      { method: 'list', invocation: { kind: 'direct' } },
    ])
  })

  it.each(['error', 'stack object'] as const)('reads %s startup diagnostics from failed fibers and clears them after recovery', async (kind) => {
    const { ctx, inventory } = await harness()
    const failure: unknown = kind === 'error' ? new Error('native preparation unavailable')
      : { stack: 'plugin startup failure', toString: () => 'native preparation unavailable' }
    ctx.loader.builtins.failing = {
      async apply(_ctx: Context, config: { fail: boolean }) {
        if (config.fail) throw failure
      },
    }
    const entry = ctx.loader.resolve(await ctx.loader.create({ name: 'cordis:failing', config: { fail: true } }))
    await expect(entry.fiber!.await()).rejects.toBe(failure)
    for (let index = 0; index < 2; index++) {
      expect((await inventory.list()).entries).toContainEqual({
        entryId: entry.id, moduleName: 'cordis:failing', enabled: true,
        fiberPhase: 'failed', diagnostic: 'native preparation unavailable',
      })
    }
    await entry.update({ config: { fail: false } })
    await entry.fiber!.await()
    expect((await inventory.list()).entries).toContainEqual({
      entryId: entry.id, moduleName: 'cordis:failing', enabled: true, fiberPhase: 'active',
    })
  })

  it('reads no agent-preset roster even when a service of that name is provided', async () => {
    const { ctx, inventory } = await harness()
    ctx.provide('agentPresets' as never, {
      compositionInventory: async () => [{ id: 'local', isDefault: true, rows: [] }],
    } as never)
    expect(await inventory.list()).toEqual({ entries: [] })
  })

  it('projects current non-group Loader entries without a second cache', async () => {
    const { ctx, inventory } = await harness()
    const activeId = await ctx.loader.create({ name: 'cordis:active' })
    const pendingId = await ctx.loader.create({ name: 'cordis:pending' })
    const disabledId = await ctx.loader.create({
      name: 'cordis:not-installed',
      disabled: true,
    })
    await ctx.loader.create({ name: 'cordis:active', group: true, config: [] })

    const snapshot = await inventory.list()
    expect(snapshot.entries).toHaveLength(3)
    expect(snapshot.entries).toEqual(expect.arrayContaining([
      {
        entryId: activeId,
        moduleName: 'cordis:active',
        enabled: true,
        fiberPhase: 'active',
      },
      {
        entryId: pendingId,
        moduleName: 'cordis:pending',
        enabled: true,
        fiberPhase: 'pending',
      },
      {
        entryId: disabledId,
        moduleName: 'cordis:not-installed',
        enabled: false,
        fiberPhase: null,
      },
    ]))

    await ctx.loader.update(activeId, { disabled: true })
    expect((await inventory.list()).entries.find(entry => entry.entryId === activeId)).toEqual({
      entryId: activeId,
      moduleName: 'cordis:active',
      enabled: false,
      fiberPhase: null,
    })

    ctx.loader.remove(pendingId)
    expect((await inventory.list()).entries.some(entry => entry.entryId === pendingId)).toBe(false)
  })

  it('shows a row whose disabled expression throws as failed with the expression\'s message, and the other rows as they are', async () => {
    const { ctx, inventory } = await harness()
    const activeId = await ctx.loader.create({ name: 'cordis:active' })
    const brokenId = await ctx.loader.create({
      name: 'cordis:active',
      disabled: { __jsExpr: "globalThis.disabledExpressionBoom ? (() => { throw new Error('disabled expression boom') })() : false" } as never,
    })
    // The expression is read at creation, so it throws only from now on.
    Object.assign(globalThis, { disabledExpressionBoom: true })
    let entries: Awaited<ReturnType<typeof inventory.list>>['entries']
    try { ({ entries } = await inventory.list()) } finally { Reflect.deleteProperty(globalThis, 'disabledExpressionBoom') }
    expect(entries.find(entry => entry.entryId === activeId)).toEqual({
      entryId: activeId, moduleName: 'cordis:active', enabled: true, fiberPhase: 'active',
    })
    expect(entries.find(entry => entry.entryId === brokenId)).toEqual({
      entryId: brokenId, moduleName: 'cordis:active', enabled: false, fiberPhase: 'failed', diagnostic: 'disabled expression boom',
    })
  })
})
