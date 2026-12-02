// Donors: deepseek-ai/deepseek-harness@841f76d3 packages/boot/plugin-manager/tests/manager.spec.ts (the manager's own results are what the verbs return: its `ChangeResult` and `PluginUpdateResult` shapes) and agency-agency/agency@0c1631b (nov-spike) packages/agency/commands/test/commands.spec.ts (registering on a Context with `Commands` and dispatching with a call).
// Changed: no donor tests the verbs; the plugin manager is a stand-in with its method signatures (`Pick<PluginManager, ...>`, type-level import of the real types), because the real manager needs a profile and pnpm, and `settings` is a stand-in with DSH's `update(ns, patch)`: every case asserts the arguments the service receives and that its result comes back unchanged. A registry package is third-party, so its install is asked twice, the second time with the token the first answer gave (tests/stand-in.ts), and the profile's `pnpm view` is a stand-in.
import { lstatSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import Commands, { type CommandCall } from '@agency-agency/commands'
import type { ChangeResult, PluginUpdateResult, PluginVersionList } from '@agency-agency/plugin-manager/types'
import * as PluginCommands from '../src/index.ts'
import { approved, approvalIn, pluginFolder, profileWithView } from './stand-in.ts'

const contexts: Context[] = []

afterEach(async () => {
  for (const ctx of contexts.splice(0).reverse()) await ctx.fiber.dispose()
  vi.unstubAllEnvs()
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
    listPlugins: vi.fn(async () => [{ entryId: 'a1', moduleName: 'p', enabled: true, fiberPhase: 'active', patchId: 'a', meta: { title: { en: 'P' } } }]),
    listBundles: vi.fn(async () => [{
      name: 'b', official: false, availability: 'profile', enabled: true, installed: true, optional: false, removable: true,
      meta: { title: { en: 'B' } }, update: 'registry', listedByDefault: true, overrides: [],
      rows: [{ rowId: 'r', moduleName: 'm', meta: { title: { en: 'R' } } }],
    }]),
    inspect: vi.fn(async () => ({ status: 'accepted' as const, kind: 'registry' as const, name: 'pkg', version: '1.0.0', bundle: true, registry: 'https://registry.example/' })),
  }
}

/** The profile's `pnpm view` answering for the stand-in manager's registry package. */
const viewed = () => profileWithView(tmpdir(), { 'pkg@1.0.0': { name: 'pkg', version: '1.0.0', agency: { bundle: { patch: './cordis.patch.yml' } } } })

async function core(manager = standIn(), settings?: unknown, services: Record<string, unknown> = {}) {
  const ctx = new Context()
  contexts.push(ctx)
  await ctx.plugin(Commands)
  const managerFiber = ctx.plugin({ name: 'stand-in-manager', apply(inner: Context) { inner.provide('pluginManager', manager as never) } })
  await managerFiber
  if (settings !== undefined) ctx.provide('settings', settings as never)
  for (const [key, service] of Object.entries(services)) ctx.provide(key as never, service as never)
  // agency's index is read for a registry package too: a loopback port nothing answers, so no test reads the real one.
  vi.stubEnv('AGENCY_INDEX_URL', 'http://127.0.0.1:9/index.json')
  const verbs = ctx.plugin(PluginCommands)
  await verbs
  return { ctx, manager, managerFiber, verbs }
}

const run = (ctx: Context, name: string, params: Record<string, unknown>, signal?: AbortSignal) => ctx.commands.dispatch(name, params, call(signal))

describe('plugin verbs', () => {
  it('registers every verb, and they leave the table with the plugin', async () => {
    const { ctx, verbs } = await core()
    const names = ['install_bundle', 'list_bundles', 'list_plugins', 'remove_bundle', 'set_bundle', 'set_plugin', 'settings.update', 'update_bundle']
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
    const { ctx, manager } = await core(standIn(), undefined, { profileContext: viewed() })
    const checkout = pluginFolder()
    // A folder is also watched by hot reload, which this core lacks, so the result carries a warning beside the change.
    expect(await run(ctx, 'install_bundle', { target: checkout })).toMatchObject(applied(checkout))
    expect(manager.installBundle).toHaveBeenLastCalledWith(checkout, {})
    const { first } = await approved(ctx, 'install_bundle', {
      target: 'pkg@1', enabled: false, registry: 'https://registry.example/', approvedBuilds: ['esbuild', 'sharp'],
      expected: { name: 'pkg', version: '1.0.0' },
    })
    // The second command carries the same options, as words.
    expect(first.approval.next).toEqual([
      'install_bundle', 'pkg@1.0.0', '--no-enabled', '--registry', 'https://registry.example/', '--approvedBuilds', 'esbuild', '--approvedBuilds', 'sharp',
      '--expected', '{"name":"pkg","version":"1.0.0"}', '--approve', first.approval.token,
    ])
    expect(manager.installBundle).toHaveBeenCalledTimes(2)
    // A registry package is installed as the version read, saved exact.
    expect(manager.installBundle).toHaveBeenLastCalledWith('pkg@1.0.0', {
      enabled: false, registry: 'https://registry.example/', approvedBuilds: ['esbuild', 'sharp'], saveExact: true, expected: { name: 'pkg', version: '1.0.0' },
    })
  })

  it('install_bundle refuses an expected that is not {name, version}, before calling the manager', async () => {
    const { ctx, manager } = await core()
    await expect(run(ctx, 'install_bundle', { target: 'pkg', expected: { name: 'pkg' } })).rejects.toMatchObject({ code: 'invalid_params' })
    await expect(run(ctx, 'install_bundle', { target: 'pkg', expected: 'pkg@1' })).rejects.toThrow(/expected/)
    expect(manager.installBundle).not.toHaveBeenCalled()
  })

  it('a failed result comes back as the manager gave it', async () => {
    const { ctx, manager } = await core(standIn(), undefined, { profileContext: viewed() })
    const failed: ChangeResult = { changed: false, application: 'failed', stage: 'install', target: 'pkg', error: { code: 'unexpected-package', message: 'no' } as never }
    manager.installBundle.mockResolvedValueOnce(failed)
    expect((await approved(ctx, 'install_bundle', { target: 'pkg' })).answer).toBe(failed)
  })

  it('a registry package is installed only on the second call, with the token the first answer gave', async () => {
    const { ctx, manager } = await core(standIn(), undefined, { profileContext: viewed() })
    const first = approvalIn(await run(ctx, 'install_bundle', { target: 'pkg' }))
    expect(first).toMatchObject({ code: 'approval-required', approval: { kind: 'registry', name: 'pkg', version: '1.0.0', registry: 'https://registry.example/' } })
    expect(manager.inspect).toHaveBeenCalledWith('pkg', {}, expect.any(AbortSignal))
    expect(manager.installBundle).not.toHaveBeenCalled()
    expect(approvalIn(await run(ctx, 'install_bundle', { target: 'pkg', approve: 'ap1-00000000000000000000000000000000' })).code).toBe('stale-approval')
    // A token mistyped is not called stale: the words say it is not a token, and the command that carries the right one follows.
    for (const typed of ['ap1-deadbeef', first.approval.token.toUpperCase(), `${first.approval.token}0`, 'ap1-\u001b[2J']) {
      const answer = approvalIn(await run(ctx, 'install_bundle', { target: 'pkg', approve: typed }))
      expect(answer.code, typed).toBe('stale-approval')
      expect(answer.diagnostic.split('\n')[0], typed).toMatch(/ is not an approval agency gives \(ap1- and 32 hexadecimal digits\); the one for pkg@1\.0\.0 is in the command below\. Nothing was written\.$/u)
      expect(answer.diagnostic, typed).toContain(`--approve ${first.approval.token}`)
      expect(answer.diagnostic, typed).not.toContain('\u001b')
    }
    expect(manager.installBundle).not.toHaveBeenCalled()
    await run(ctx, 'install_bundle', { target: 'pkg', approve: first.approval.token })
    expect(manager.installBundle).toHaveBeenCalledWith('pkg@1.0.0', { saveExact: true, expected: { name: 'pkg', version: '1.0.0' } })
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

  it('set_plugin and set_bundle say what they take: the entry id tree prints, the package name list_bundles prints', async () => {
    const { ctx } = await core()
    const summary = (name: string) => ctx.commands.list().find(descriptor => descriptor.name === name)?.summary
    expect(summary('set_plugin')).toContain('by its entry id, as `tree` prints it')
    expect(summary('set_bundle')).toContain('by its package name, as `list_bundles` prints it')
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

  it('a refusal the manager gives as a bare code is given words: already installed, not installed, shipped, needed', async () => {
    const { ctx, manager } = await core(standIn(), undefined, { profileContext: viewed() })
    const refused = <S extends ChangeResult['stage']>(stage: S, target: string, code: string): ChangeResult & { stage: S } => ({ changed: false, application: 'failed', stage, target, error: { code } as never })
    const said = async (name: string, params: Record<string, unknown>) => ((await run(ctx, name, params)) as ChangeResult).error?.diagnostic
    manager.installBundle.mockResolvedValueOnce(refused('install', 'pkg', 'already-installed'))
    expect(((await approved(ctx, 'install_bundle', { target: 'pkg' })).answer as ChangeResult).error?.diagnostic).toBe('pkg is already installed in this profile: update_bundle changes its version, remove_bundle removes it.')
    manager.removeBundle.mockResolvedValueOnce(refused('remove', 'nothing', 'not-removable'))
    expect(await said('remove_bundle', { target: 'nothing' })).toBe('nothing is not installed in this profile; list_bundles lists the bundles there are.')
    manager.removeBundle.mockResolvedValueOnce(refused('remove', 'b', 'not-removable'))
    expect(await said('remove_bundle', { target: 'b' })).toBe('b is part of the profile agency ships and cannot be removed.')
    manager.setPluginEnabled.mockResolvedValueOnce(refused('enable', 'include:plugin-manager', 'management-required'))
    expect(await said('set_plugin', { target: 'include:plugin-manager', enabled: false })).toBe('include:plugin-manager cannot be switched off or removed: agency needs it to manage its plugins.')
    manager.setBundleEnabled.mockResolvedValueOnce(refused('enable', '@agency-agency/bundle', 'management-required'))
    expect(await said('set_bundle', { target: '@agency-agency/bundle', enabled: false })).toBe('@agency-agency/bundle cannot be switched off or removed: agency needs it to manage its plugins.')
    // Words the manager gave, and a code with no words here, stay as they were.
    const own = { ...refused('remove', 'b', 'not-removable'), error: { code: 'not-removable' as const, diagnostic: 'its own words' } }
    manager.removeBundle.mockResolvedValueOnce(own)
    expect(await run(ctx, 'remove_bundle', { target: 'b' })).toEqual(own)
    manager.removeBundle.mockResolvedValueOnce(refused('remove', 'b', 'stop-profile'))
    expect(await said('remove_bundle', { target: 'b' })).toBeUndefined()
  })

  it('an install written whose plugin did not start says it stays installed and how to remove it, after the manager\'s words', async () => {
    const { ctx, manager } = await core()
    const checkout = pluginFolder()
    const throws: ChangeResult = { changed: true, application: 'failed', stage: 'enable', target: checkout, bundle: 'pkg', error: { code: 'operation-error', diagnostic: 'agency: warning: 1 entry did not activate\npkg: it throws\n' } }
    manager.installBundle.mockResolvedValueOnce(throws)
    expect(((await run(ctx, 'install_bundle', { target: checkout })) as ChangeResult).error?.diagnostic)
      .toBe('agency: warning: 1 entry did not activate\npkg: it throws\npkg is installed but did not start; `agency remove_bundle pkg` removes it.')
    // A refusal that wrote nothing is left as it was.
    const refused: ChangeResult = { changed: false, application: 'failed', stage: 'install', target: checkout, error: { code: 'operation-error', diagnostic: 'no' } }
    manager.installBundle.mockResolvedValueOnce(refused)
    expect(((await run(ctx, 'install_bundle', { target: checkout })) as ChangeResult).error?.diagnostic).toBe('no')
  })

  it('list_plugins and list_bundles leave out the display metadata, as DSH tool does', async () => {
    const { ctx } = await core()
    expect(await run(ctx, 'list_plugins', {})).toEqual([{ entryId: 'a1', moduleName: 'p', enabled: true, fiberPhase: 'active', patchId: 'a' }])
    expect(await run(ctx, 'list_bundles', {})).toEqual([{
      name: 'b', official: false, availability: 'profile', enabled: true, installed: true, optional: false, removable: true,
      overrides: [], rows: [{ rowId: 'r', moduleName: 'm' }],
    }])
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

    it('throws the listing refusal, and answers up to date, not as a failure, when nothing is newer, without updating', async () => {
      const { ctx, manager } = await core()
      manager.listVersions.mockResolvedValueOnce({ status: 'refused', problem: 'not-updatable', reason: 'not a registry dependency', attempts: [] })
      await expect(run(ctx, 'update_bundle', { target: 'pkg' })).rejects.toMatchObject({ code: 'not-updatable', message: 'not a registry dependency' })
      manager.listVersions.mockResolvedValueOnce({ status: 'listed', installed: '1.0.0', registry: null, attempts: [], versions: [], omitted: 0 })
      expect(await run(ctx, 'update_bundle', { target: 'pkg' })).toEqual({ name: 'pkg', installed: '1.0.0', upToDate: true, message: 'pkg is up to date at 1.0.0: no version of pkg is newer than 1.0.0' })
      expect(manager.updateBundle).not.toHaveBeenCalled()
    })
  })

  describe('settings.update', () => {
    it('hands the row id and the patch to DSH\'s settings service, and answers nothing', async () => {
      const settings = { update: vi.fn(async () => {}) }
      const { ctx } = await core(standIn(), settings)
      expect(await run(ctx, 'settings.update', { ns: 'row-1', patch: { change: 'new', added: true } })).toBeUndefined()
      expect(settings.update).toHaveBeenCalledWith('row-1', { change: 'new', added: true })
    })

    it('refuses a patch that is not an object, passes on the service\'s own refusal, and says when there is no service', async () => {
      const settings = { update: vi.fn(async (ns: string) => { throw new Error(`settings namespace "${ns}" is not a profile entry`) }) }
      const { ctx } = await core(standIn(), settings)
      await expect(run(ctx, 'settings.update', { ns: 'row-1', patch: [1] })).rejects.toMatchObject({ code: 'invalid_params' })
      expect(settings.update).not.toHaveBeenCalled()
      await expect(run(ctx, 'settings.update', { ns: 'nope', patch: {} })).rejects.toThrow(/nope/)
      const { ctx: bare } = await core()
      await expect(run(bare, 'settings.update', { ns: 'row-1', patch: {} })).rejects.toMatchObject({ code: 'unavailable' })
    })
  })
})

/** A stand-in for DSH's `configEditor` holding the hot reload row's config, with `ConfigEditor.entries` and `edit` as the plugin calls them. */
function editorStandIn(initial: Record<string, unknown> = { root: [] }) {
  const state = { config: initial }
  return {
    state,
    entries: () => [{ options: { id: 'hmr' } }],
    edit: vi.fn(async (_entry: unknown, change: (current: Record<string, unknown>, inherited: Record<string, unknown>) => Record<string, unknown>) => {
      state.config = change(structuredClone(state.config), { root: [] })
    }),
  }
}

describe('a folder install is also watched by hot reload', () => {
  const folders: string[] = []
  afterEach(() => { for (const folder of folders.splice(0)) rmSync(folder, { recursive: true, force: true }) })
  const scratch = (): string => { const folder = mkdtempSync(join(tmpdir(), 'agency-plugin-commands-')); folders.push(folder); return folder }

  it('install_bundle of a folder adds it to the hot reload row\'s roots, once, and keeps the roots that were there', async () => {
    const folder = pluginFolder()
    const editor = editorStandIn({ root: ['/elsewhere'], debounce: 50 })
    const { ctx } = await core(standIn(), undefined, { configEditor: editor })
    await run(ctx, 'install_bundle', { target: folder })
    expect(editor.state.config).toEqual({ root: ['/elsewhere', folder], debounce: 50 })
    await run(ctx, 'install_bundle', { target: folder })
    expect(editor.state.config).toEqual({ root: ['/elsewhere', folder], debounce: 50 })
  })

  it('watches nothing for a spec that is not a folder, or an install that changed nothing or failed', async () => {
    const folder = pluginFolder()
    const editor = editorStandIn()
    const manager = standIn()
    const { ctx } = await core(manager, undefined, { configEditor: editor, profileContext: viewed() })
    await approved(ctx, 'install_bundle', { target: 'pkg@1' })
    await run(ctx, 'install_bundle', { target: join(folder, 'missing') })
    manager.installBundle.mockResolvedValueOnce({ changed: false, application: 'failed', stage: 'install', target: folder })
    await run(ctx, 'install_bundle', { target: folder })
    expect(editor.edit).not.toHaveBeenCalled()
  })

  it('a folder that cannot be watched leaves the install\'s result as it was, with a warning', async () => {
    const folder = pluginFolder()
    const { ctx } = await core()
    const result = await run(ctx, 'install_bundle', { target: folder }) as ChangeResult
    expect(result).toMatchObject({ changed: true, application: 'applied' })
    expect(result.warnings).toEqual([`${folder} is installed but not watched for edits: the hot reload row is not in the profile`])
  })

  it('a path that is not a plugin folder is refused in words before the manager is called, so pnpm links nothing', async () => {
    const { ctx, manager } = await core()
    const empty = scratch()
    const plain = scratch()
    writeFileSync(join(plain, 'package.json'), JSON.stringify({ name: 'plain', version: '1.0.0' }))
    const dsh = scratch()
    writeFileSync(join(dsh, 'package.json'), JSON.stringify({ name: 'old', version: '2.0.0', dsh: { bundle: {} }, peerDependencies: { '@deepseek-ai/dsh-plugin-manager': '*' } }))
    const broken = scratch()
    writeFileSync(join(broken, 'package.json'), '{ no')
    const file = join(empty, 'notes.txt')
    writeFileSync(file, 'x')
    const said = async (target: string) => (await run(ctx, 'install_bundle', { target }) as ChangeResult)
    expect(await said(join(empty, 'missing'))).toMatchObject({ changed: false, application: 'failed', error: { code: 'invalid-spec', diagnostic: `Nothing is at ${join(empty, 'missing')}: a plugin folder is given by its absolute path. Nothing was written.` } })
    expect((await said(file)).error).toEqual({ code: 'invalid-spec', diagnostic: `${file} is not a folder: a plugin folder is given by its absolute path. Nothing was written.` })
    expect((await said(empty)).error).toEqual({ code: 'not-bundle', diagnostic: `${empty} holds no package.json, so it is not a plugin: a plugin folder's package.json declares agency.bundle. Nothing was written.` })
    expect((await said(`file:${plain}`)).error).toEqual({ code: 'not-bundle', diagnostic: 'plain declares no agency.bundle. Nothing was written.' })
    expect((await said(dsh)).error).toMatchObject({ code: 'not-bundle', diagnostic: expect.stringMatching(/^old@2\.0\.0 is a DSH plugin: it declares dsh\.bundle and no agency\.bundle, so agency does not install it\. Nothing was written\.\nThe DSH packages its peers and dependencies name: @deepseek-ai\/dsh-plugin-manager \(agency has it as @agency-agency\/plugin-manager\)\./u) })
    expect((await said(broken)).error).toMatchObject({ code: 'invalid-spec', diagnostic: expect.stringMatching(/^\S+: package\.json is not JSON: .*\. Nothing was written\.$/u) })
    expect(manager.installBundle).not.toHaveBeenCalled()
    // A plugin folder reaches the manager, whose already-installed is said with the folder's package name.
    const folder = pluginFolder()
    manager.installBundle.mockResolvedValueOnce({ changed: false, application: 'failed', stage: 'install', target: folder, error: { code: 'already-installed' } })
    expect((await said(folder)).error?.diagnostic).toBe('pkg is already installed in this profile: update_bundle changes its version, remove_bundle removes it.')
    expect(manager.installBundle).toHaveBeenCalledWith(folder, {})
  })

  it('remove_bundle of a plugin installed from a folder takes the folder out of the roots and removes the link, not the folder', async () => {
    const folder = scratch()
    const profile = scratch()
    mkdirSync(join(profile, 'node_modules'))
    symlinkSync(folder, join(profile, 'node_modules', 'pkg'))
    const manager = standIn()
    manager.listBundles.mockResolvedValue([{ name: 'pkg', source: `link:${folder}` }] as never)
    const editor = editorStandIn({ root: ['/elsewhere', folder] })
    const { ctx } = await core(manager, undefined, { configEditor: editor, profileContext: { dir: profile } })
    const result = await run(ctx, 'remove_bundle', { target: 'pkg' }) as ChangeResult
    expect(result.warnings).toBeUndefined()
    expect(editor.state.config).toEqual({ root: ['/elsewhere'] })
    expect(lstatSync(join(profile, 'node_modules', 'pkg'), { throwIfNoEntry: false })).toBeUndefined()
    expect(lstatSync(folder).isDirectory()).toBe(true)
  })

  it('remove_bundle of a scoped plugin installed from a folder removes the empty scope folder with the link, and keeps one that holds another link', async () => {
    const folder = scratch()
    const other = scratch()
    const profile = scratch()
    mkdirSync(join(profile, 'node_modules', '@scope'), { recursive: true })
    symlinkSync(folder, join(profile, 'node_modules', '@scope', 'pkg'))
    symlinkSync(other, join(profile, 'node_modules', '@scope', 'other'))
    const manager = standIn()
    manager.listBundles.mockResolvedValue([{ name: '@scope/pkg', source: `link:${folder}` }] as never)
    const { ctx } = await core(manager, undefined, { configEditor: editorStandIn({ root: [folder] }), profileContext: { dir: profile } })
    await run(ctx, 'remove_bundle', { target: '@scope/pkg' })
    expect(lstatSync(join(profile, 'node_modules', '@scope', 'pkg'), { throwIfNoEntry: false })).toBeUndefined()
    expect(lstatSync(join(profile, 'node_modules', '@scope')).isDirectory()).toBe(true)
    manager.listBundles.mockResolvedValue([{ name: '@scope/other', source: `link:${other}` }] as never)
    await run(ctx, 'remove_bundle', { target: '@scope/other' })
    expect(lstatSync(join(profile, 'node_modules', '@scope'), { throwIfNoEntry: false })).toBeUndefined()
    expect(lstatSync(join(profile, 'node_modules')).isDirectory()).toBe(true)
    expect(lstatSync(other).isDirectory()).toBe(true)
  })

  it('a folder spelled with a trailing slash is one root: listed once without it, and taken out whichever way its path is spelled', async () => {
    const folder = pluginFolder()
    const editor = editorStandIn({ root: ['/elsewhere'] })
    const manager = standIn()
    const profile = scratch()
    const { ctx } = await core(manager, undefined, { configEditor: editor, profileContext: { dir: profile } })
    await run(ctx, 'install_bundle', { target: `${folder}/` })
    await run(ctx, 'install_bundle', { target: folder })
    expect(editor.state.config).toEqual({ root: ['/elsewhere', folder] })
    // A root written by hand with the slash, and a source the manager names without it.
    editor.state.config = { root: ['/elsewhere', `${folder}/`] }
    manager.listBundles.mockResolvedValue([{ name: 'pkg', source: `link:${folder}` }] as never)
    await run(ctx, 'remove_bundle', { target: 'pkg' })
    expect(editor.state.config).toEqual({ root: ['/elsewhere'] })
    // And a source with the slash against a root without it.
    editor.state.config = { root: ['/elsewhere', folder] }
    manager.listBundles.mockResolvedValue([{ name: 'pkg', source: `link:${folder}/` }] as never)
    await run(ctx, 'remove_bundle', { target: 'pkg' })
    expect(editor.state.config).toEqual({ root: ['/elsewhere'] })
  })

  it('remove_bundle does not repeat the warnings the manager gives of rows that were not running before it; what the removal left waiting, and any other warning, stays', async () => {
    const manager = standIn()
    // Before the removal, as `list_plugins` names the rows (the entry id, which begins with the Include's): a row whose disabled expression throws, a row that waits for a service nothing provides, and a consumer of the removed bundle that runs.
    manager.listPlugins.mockResolvedValue([
      { entryId: 'include:unrelated-row', moduleName: 'file:///x/loose.mjs', enabled: false, fiberPhase: 'failed', diagnostic: 'it throws', patchId: 'a' },
      { entryId: 'include:waits', moduleName: 'waits', enabled: true, fiberPhase: 'pending', patchId: 'b' },
      { entryId: 'include:consumer', moduleName: 'consumer', enabled: true, fiberPhase: 'active', patchId: 'c' },
      { entryId: 'include:off', moduleName: 'off', enabled: false, fiberPhase: null, patchId: 'd' },
    ] as never)
    const unrelated = 'unrelated-row (file:///x/loose.mjs): disabled expression failed: Error: it throws'
    const waiting = 'waits (waits): pending (waiting for service: nothing)'
    const left = 'consumer (consumer): pending (waiting for service: greeter)'
    manager.removeBundle.mockResolvedValueOnce({ ...applied('pkg'), stage: 'remove', warnings: [unrelated, waiting, left, 'pkg: could not be stopped'] } as never)
    const { ctx } = await core(manager)
    expect((await run(ctx, 'remove_bundle', { target: 'pkg' }) as ChangeResult).warnings).toEqual([left, 'pkg: could not be stopped'])
    manager.removeBundle.mockResolvedValueOnce({ ...applied('pkg'), stage: 'remove', warnings: [unrelated, waiting] } as never)
    expect((await run(ctx, 'remove_bundle', { target: 'pkg' }) as ChangeResult).warnings).toEqual([])
    // A row that was switched off before and fails after is news; and when the rows cannot be read, every warning stays.
    manager.removeBundle.mockResolvedValueOnce({ ...applied('pkg'), stage: 'remove', warnings: ['off (off): failed to import'] } as never)
    expect((await run(ctx, 'remove_bundle', { target: 'pkg' }) as ChangeResult).warnings).toEqual(['off (off): failed to import'])
    manager.listPlugins.mockRejectedValueOnce(new Error('no rows'))
    manager.removeBundle.mockResolvedValueOnce({ ...applied('pkg'), stage: 'remove', warnings: [unrelated] } as never)
    expect((await run(ctx, 'remove_bundle', { target: 'pkg' }) as ChangeResult).warnings).toEqual([unrelated])
  })

  it('remove_bundle leaves a registry install alone, and a removal that failed leaves the roots and the link', async () => {
    const folder = scratch()
    const profile = scratch()
    mkdirSync(join(profile, 'node_modules'))
    symlinkSync(folder, join(profile, 'node_modules', 'pkg'))
    const manager = standIn()
    const editor = editorStandIn({ root: [folder] })
    const { ctx } = await core(manager, undefined, { configEditor: editor, profileContext: { dir: profile } })
    manager.listBundles.mockResolvedValue([{ name: 'pkg', source: 'pkg@1.0.0' }] as never)
    await run(ctx, 'remove_bundle', { target: 'pkg' })
    manager.listBundles.mockResolvedValue([{ name: 'pkg', source: `link:${folder}` }] as never)
    manager.removeBundle.mockResolvedValueOnce({ changed: false, application: 'failed', stage: 'remove', target: 'pkg' })
    await run(ctx, 'remove_bundle', { target: 'pkg' })
    expect(editor.edit).not.toHaveBeenCalled()
    expect(lstatSync(join(profile, 'node_modules', 'pkg')).isSymbolicLink()).toBe(true)
  })
})

it('the row has no config: agency\'s index is AGENCY_INDEX_URL of the environment, not a setting', () => {
  expect(PluginCommands).not.toHaveProperty('Config')
})
