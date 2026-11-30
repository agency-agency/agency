// Donors: deepseek-ai/deepseek-harness@841f76d3 packages/boot/plugin-manager/tests/manager.spec.ts (the manager's own results are what the verbs return: its `ChangeResult` and `PluginUpdateResult` shapes) and agency-agency/agency@0c1631b (nov-spike) packages/agency/commands/test/commands.spec.ts (registering on a Context with `Commands` and dispatching with a call).
// Changed: no donor tests the verbs; the plugin manager is a stand-in with its method signatures (`Pick<PluginManager, ...>`, type-level import of the real types), because the real manager needs a profile and pnpm: every case asserts the arguments the manager receives and that its result comes back unchanged.
import { afterEach, describe, expect, it, vi } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import Commands, { CommandError, type CommandCall } from '@agency-agency/commands'
import type { ChangeResult, PluginUpdateResult, PluginVersionList } from '@agency-agency/plugin-manager/types'
import * as PluginCommands from '../src/index.ts'

const contexts: Context[] = []

afterEach(async () => {
  for (const ctx of contexts.splice(0).reverse()) await ctx.fiber.dispose()
})

const call = (signal: AbortSignal = AbortSignal.timeout(5000)): CommandCall => ({ signal, notify: () => false })

const applied = (target: string): ChangeResult => ({ changed: true, application: 'applied', stage: 'install', target })

function standIn() {
  return {
    installBundle: vi.fn(async (spec: string) => applied(spec)),
    setPluginEnabled: vi.fn(async (id: string) => applied(id)),
    setBundleEnabled: vi.fn(async (name: string) => applied(name)),
    removeBundle: vi.fn(async (name: string) => ({ ...applied(name), stage: 'remove' as const })),
    listVersions: vi.fn(async (): Promise<PluginVersionList> => ({
      status: 'listed', installed: '1.0.0', registry: 'https://registry.example/', attempts: [], omitted: 0,
      versions: [{ version: '1.2.0', tags: ['latest'], prerelease: false, bundle: true }, { version: '1.1.0', tags: [], prerelease: false, bundle: true }],
    })),
    updateBundle: vi.fn(async (_name: string, version: string): Promise<PluginUpdateResult> =>
      ({ from: '1.0.0', to: version, step: 'install', result: applied('x') })),
    inspect: vi.fn(async (spec: string) => ({ status: 'ok', spec })),
    listPlugins: vi.fn(async () => [{ entryId: 'a1', moduleName: 'p', enabled: true, fiberPhase: 'active', patchId: 'a', meta: { title: { en: 'P' } } }]),
    listBundles: vi.fn(async () => [{
      name: 'b', official: false, availability: 'profile', enabled: true, installed: true, optional: false, removable: true,
      meta: { title: { en: 'B' } }, update: 'registry', listedByDefault: true, overrides: [],
      rows: [{ rowId: 'r', moduleName: 'm', meta: { title: { en: 'R' } } }],
    }]),
  }
}

async function core(manager = standIn(), editor?: unknown) {
  const ctx = new Context()
  contexts.push(ctx)
  await ctx.plugin(Commands)
  const managerFiber = ctx.plugin({ name: 'stand-in-manager', apply(inner: Context) { inner.provide('pluginManager', manager as never) } })
  await managerFiber
  if (editor !== undefined) ctx.provide('configEditor', editor as never)
  const verbs = ctx.plugin(PluginCommands)
  await verbs
  return { ctx, manager, managerFiber, verbs }
}

const run = (ctx: Context, name: string, params: Record<string, unknown>, signal?: AbortSignal) => ctx.commands.dispatch(name, params, call(signal))

describe('plugin verbs', () => {
  it('registers every verb, and they leave the table with the plugin', async () => {
    const { ctx, verbs } = await core()
    const names = ['inspect', 'install_bundle', 'list_bundles', 'list_plugins', 'remove_bundle', 'set_bundle', 'set_plugin', 'settings.update', 'update_bundle']
    for (const name of names) expect(ctx.commands.has(name), name).toBe(true)
    await verbs.dispose()
    for (const name of names) expect(ctx.commands.has(name), name).toBe(false)
  })

  it('the verbs are gone while the plugin manager is off', async () => {
    const { ctx, managerFiber } = await core()
    expect(ctx.commands.has('set_plugin')).toBe(true)
    await managerFiber.dispose()
    expect(ctx.commands.has('set_plugin')).toBe(false)
  })

  it('install_bundle hands the spec and only the options given to installBundle, and returns its result', async () => {
    const { ctx, manager } = await core()
    expect(await run(ctx, 'install_bundle', { target: '/abs/checkout' })).toEqual(applied('/abs/checkout'))
    expect(manager.installBundle).toHaveBeenLastCalledWith('/abs/checkout', {})
    await run(ctx, 'install_bundle', {
      target: 'pkg@1', enabled: false, registry: 'https://registry.example/', approvedBuilds: ['esbuild', 'sharp'],
      expected: { name: 'pkg', version: '1.0.0' },
    })
    expect(manager.installBundle).toHaveBeenLastCalledWith('pkg@1', {
      enabled: false, registry: 'https://registry.example/', approvedBuilds: ['esbuild', 'sharp'], expected: { name: 'pkg', version: '1.0.0' },
    })
  })

  it('install_bundle refuses an expected that is not {name, version}, before calling the manager', async () => {
    const { ctx, manager } = await core()
    await expect(run(ctx, 'install_bundle', { target: 'pkg', expected: { name: 'pkg' } })).rejects.toBeInstanceOf(CommandError)
    await expect(run(ctx, 'install_bundle', { target: 'pkg', expected: 'pkg@1' })).rejects.toThrow(/expected/)
    expect(manager.installBundle).not.toHaveBeenCalled()
  })

  it('a failed result comes back as the manager gave it', async () => {
    const { ctx, manager } = await core()
    const failed: ChangeResult = { changed: false, application: 'failed', stage: 'install', target: 'pkg', error: { code: 'unexpected-package', message: 'no' } as never }
    manager.installBundle.mockResolvedValueOnce(failed)
    expect(await run(ctx, 'install_bundle', { target: 'pkg' })).toBe(failed)
  })

  it('set_plugin and set_bundle pass the target and the switch', async () => {
    const { ctx, manager } = await core()
    await run(ctx, 'set_plugin', { target: 'row-1', enabled: false })
    expect(manager.setPluginEnabled).toHaveBeenLastCalledWith('row-1', false)
    await run(ctx, 'set_plugin', { target: 'row-1', enabled: true })
    expect(manager.setPluginEnabled).toHaveBeenLastCalledWith('row-1', true)
    await run(ctx, 'set_bundle', { target: '@scope/bundle', enabled: false })
    expect(manager.setBundleEnabled).toHaveBeenLastCalledWith('@scope/bundle', false)
  })

  it('set_plugin and set_bundle need the switch', async () => {
    const { ctx, manager } = await core()
    await expect(run(ctx, 'set_plugin', { target: 'row-1' })).rejects.toThrow(/enabled/)
    await expect(run(ctx, 'set_bundle', { target: 'b' })).rejects.toThrow(/enabled/)
    expect(manager.setPluginEnabled).not.toHaveBeenCalled()
  })

  it('remove_bundle passes the package name', async () => {
    const { ctx, manager } = await core()
    expect(await run(ctx, 'remove_bundle', { target: 'pkg' })).toMatchObject({ stage: 'remove', target: 'pkg' })
    expect(manager.removeBundle).toHaveBeenCalledWith('pkg')
  })

  it('list_plugins and list_bundles leave out the display metadata, as DSH tool does', async () => {
    const { ctx } = await core()
    expect(await run(ctx, 'list_plugins', {})).toEqual([{ entryId: 'a1', moduleName: 'p', enabled: true, fiberPhase: 'active', patchId: 'a' }])
    expect(await run(ctx, 'list_bundles', {})).toEqual([{
      name: 'b', official: false, availability: 'profile', enabled: true, installed: true, optional: false, removable: true,
      overrides: [], rows: [{ rowId: 'r', moduleName: 'm' }],
    }])
  })

  it('inspect passes the spec, the registry and the call signal', async () => {
    const { ctx, manager } = await core()
    const abort = new AbortController()
    expect(await run(ctx, 'inspect', { target: 'pkg', registry: 'https://registry.example/' }, abort.signal)).toEqual({ status: 'ok', spec: 'pkg' })
    expect(manager.inspect).toHaveBeenCalledWith('pkg', { registry: 'https://registry.example/' }, abort.signal)
    await run(ctx, 'inspect', { target: 'pkg' })
    expect(manager.inspect).toHaveBeenLastCalledWith('pkg', {}, expect.any(AbortSignal))
  })

  describe('update_bundle', () => {
    it('with a version, calls updateBundle at once', async () => {
      const { ctx, manager } = await core()
      const result = await run(ctx, 'update_bundle', { target: 'pkg', version: '1.1.0', registry: 'https://r.example/', approvedBuilds: ['x'] })
      expect(result).toMatchObject({ from: '1.0.0', to: '1.1.0', step: 'install' })
      expect(manager.listVersions).not.toHaveBeenCalled()
      expect(manager.updateBundle).toHaveBeenCalledWith('pkg', '1.1.0', { registry: 'https://r.example/', approvedBuilds: ['x'] })
    })

    it('without one, lists the versions and installs the newest from the registry that answered', async () => {
      const { ctx, manager } = await core()
      await run(ctx, 'update_bundle', { target: 'pkg' })
      expect(manager.listVersions).toHaveBeenCalledWith('pkg', {}, expect.any(AbortSignal))
      expect(manager.updateBundle).toHaveBeenCalledWith('pkg', '1.2.0', { registry: 'https://registry.example/' })
    })

    it('passes the git spec', async () => {
      const { ctx, manager } = await core()
      await run(ctx, 'update_bundle', { target: 'pkg', version: '2.0.0', spec: 'github:o/r#abc' })
      expect(manager.updateBundle).toHaveBeenCalledWith('pkg', '2.0.0', { spec: 'github:o/r#abc' })
    })

    it('throws the listing refusal, and says when nothing is newer, without updating', async () => {
      const { ctx, manager } = await core()
      manager.listVersions.mockResolvedValueOnce({ status: 'refused', problem: 'not-updatable', reason: 'not a registry dependency', attempts: [] })
      await expect(run(ctx, 'update_bundle', { target: 'pkg' })).rejects.toMatchObject({ code: 'not-updatable', message: 'not a registry dependency' })
      manager.listVersions.mockResolvedValueOnce({ status: 'listed', installed: '1.0.0', registry: null, attempts: [], versions: [], omitted: 0 })
      await expect(run(ctx, 'update_bundle', { target: 'pkg' })).rejects.toThrow(/no version of pkg is newer than 1\.0\.0/)
      expect(manager.updateBundle).not.toHaveBeenCalled()
    })
  })

  describe('settings.update', () => {
    function editor(current: Record<string, unknown>) {
      const entries = [{ options: { id: 'row-1' } }, { options: { id: 'row-2' } }]
      const stored: Array<Record<string, unknown>> = []
      return {
        stored,
        entries: () => entries,
        editRow: vi.fn(async (entry: unknown, change: (current: Record<string, unknown>, inherited: Record<string, unknown>) => Record<string, unknown>) => {
          expect(entry).toBe(entries[0])
          stored.push(change(current, {}))
        }),
      }
    }

    it('merges the patch over the row\'s config through the editor', async () => {
      const fake = editor({ keep: 1, change: 'old' })
      const { ctx } = await core(standIn(), fake)
      expect(await run(ctx, 'settings.update', { ns: 'row-1', patch: { change: 'new', added: true } })).toEqual({
        ns: 'row-1', config: { keep: 1, change: 'new', added: true },
      })
      expect(fake.stored).toEqual([{ keep: 1, change: 'new', added: true }])
    })

    it('refuses an unknown row, a patch that is not an object, and a missing editor', async () => {
      const fake = editor({})
      const { ctx } = await core(standIn(), fake)
      await expect(run(ctx, 'settings.update', { ns: 'nope', patch: {} })).rejects.toMatchObject({ code: 'not_found' })
      await expect(run(ctx, 'settings.update', { ns: 'row-1', patch: [1] })).rejects.toMatchObject({ code: 'invalid_params' })
      expect(fake.editRow).not.toHaveBeenCalled()
      const { ctx: bare } = await core()
      await expect(run(bare, 'settings.update', { ns: 'row-1', patch: {} })).rejects.toMatchObject({ code: 'unavailable' })
    })
  })
})

describe('Config', () => {
  it('is a Schemastery object that takes an empty row config', () => {
    expect(PluginCommands.Config({})).toEqual({})
    expect(() => PluginCommands.Config('x' as never)).toThrow()
  })
})
