// Donors: packages/agency/plugin-commands/tests/addresses.spec.ts in this repository (a scratch repository read for real, agency's index a stand-in on loopback, the plugin manager a stand-in whose calls are asserted); pnpm 11.28.5 as seen running it on a commit-pinned Git package with a `prepare` script (the plugin manager's answer when pnpm refuses the build: `packageResult.kind` `build-blocked` and the key in `pendingBuilds`; `ERR_PNPM_PREPARE_PACKAGE` for a build that fails).
// Changed: new. A plugin may build at install: what the verbs decide before the plugin manager is called (a package that would not start because nothing builds its entry files is refused), what they call it with (pnpm's key for the plugin's own build, and nothing else, allowed by what allowed the install), and the words for a build that failed or ended without its entry files.
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, onTestFinished, vi } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import Commands, { type CommandCall } from '@agency-agency/commands'
import type { ChangeResult, InstallBundleOptions, PluginUpdateResult, UpdateBundleOptions } from '@agency-agency/plugin-manager/types'
import { repository, routeAddresses, serve, type Fixture } from '../../repo-facts/tests/support.ts'
import { indexDocument, listing } from '../../store-verbs/tests/stand-in.ts'
import * as PluginCommands from '../src/index.ts'
import { approvalIn } from './stand-in.ts'

const contexts: Context[] = []

afterEach(async () => {
  for (const ctx of contexts.splice(0).reverse()) await ctx.fiber.dispose()
  vi.unstubAllEnvs()
})

const FILE_ROUTES = '[protocol "file"]\n\tallow = always\n'
const ORIGIN = 'https://git.example.invalid/acme/built'
const pinned = (commit: string) => `git+${ORIGIN}.git#${commit}`
/** The key pnpm names for the plugin's own build when it clones the repository. */
const ownKey = (commit: string) => `@acme/built@${pinned(commit)}`
const PREPARE = 'node build.mjs'

function manifest(version: string, more: Record<string, unknown> = {}): string {
  return JSON.stringify({
    name: '@acme/built', version, type: 'module', main: 'lib/index.js', exports: { '.': './lib/index.js' }, files: ['lib', 'cordis.patch.yml'],
    scripts: { prepare: PREPARE }, agency: { bundle: { patch: './cordis.patch.yml' } }, ...more,
  }, null, 2)
}

/** A plugin whose `lib/` is built by its prepare script and not committed. */
function built(version = '1.0.0', more: Record<string, unknown> = {}): { fixture: Fixture; commit: string } {
  const fixture = repository()
  fixture.write({
    'package.json': manifest(version, more), 'cordis.patch.yml': '- insert:\n    - id: built\n      name: \'@acme/built\'\n',
    'src/index.js': 'export function apply() {}\n', 'build.mjs': '// copies src to lib\n', '.gitignore': 'lib/\n',
  })
  return { fixture, commit: fixture.commit() }
}

async function agencyIndex(plugins: unknown[]): Promise<string> {
  const served = await serve((_request, response) => { response.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(indexDocument(plugins))) })
  return `${served.url}/index.json`
}

/** A profile folder, with `@acme/built` installed in it as pnpm leaves a package: its package.json, and `lib/index.js` when `withEntry`. */
function profile(withEntry: boolean): string {
  const dir = mkdtempSync(join(tmpdir(), 'agency-build-profile-'))
  onTestFinished(() => { rmSync(dir, { recursive: true, force: true }) })
  const pkg = join(dir, 'node_modules', '@acme', 'built')
  mkdirSync(join(pkg, 'lib'), { recursive: true })
  writeFileSync(join(pkg, 'package.json'), manifest('1.0.0'))
  if (withEntry) writeFileSync(join(pkg, 'lib', 'index.js'), 'export function apply() {}\n')
  return dir
}

/** The plugin manager's answer for an install that took. */
const applied = (): ChangeResult => ({ changed: true, application: 'applied', stage: 'enable', target: '@acme/built', bundle: '@acme/built', version: '1.0.0', packageResult: { exitCode: 0, output: 'done', truncated: false, logPath: '/p/.plugin-manager/logs/operation-b/pnpm.log' }, warnings: [], registries: [null] })

/** The plugin manager's answer when pnpm stopped for build scripts waiting for a decision, as seen with pnpm 11.28.5. */
function blocked(spec: string, pending: string[]): ChangeResult {
  return {
    changed: true, application: 'failed', stage: 'install', target: spec, registries: [null], pendingBuilds: pending,
    packageResult: { exitCode: 1, output: '[ERR_PNPM_GIT_DEP_PREPARE_NOT_ALLOWED] …', truncated: false, logPath: '/p/.plugin-manager/logs/operation-a/pnpm.log', kind: 'build-blocked' },
    error: { code: 'operation-error', diagnostic: '[ERR_PNPM_GIT_DEP_PREPARE_NOT_ALLOWED] …' },
  }
}

/** A stand-in plugin manager that answers as pnpm does for a plugin whose build waits for its key: blocked until the key is allowed. */
function standIn(keys: (spec: string) => string[]) {
  const allowed = new Set<string>()
  return {
    installBundle: vi.fn(async (spec: string, options?: InstallBundleOptions): Promise<ChangeResult> => {
      for (const key of options?.approvedBuilds ?? []) allowed.add(key)
      const waiting = keys(spec).filter(key => !allowed.has(key))
      return waiting.length === 0 ? applied() : blocked(spec, waiting)
    }),
    updateBundle: vi.fn(async (_name: string, version: string, options?: UpdateBundleOptions): Promise<PluginUpdateResult> => {
      for (const key of options?.approvedBuilds ?? []) allowed.add(key)
      const waiting = keys(options?.spec ?? '').filter(key => !allowed.has(key))
      return { from: '1.0.0', to: version, step: 'install', result: waiting.length === 0 ? applied() : blocked(options?.spec ?? '', waiting) }
    }),
    removeBundle: vi.fn(async (name: string): Promise<ChangeResult> => ({ changed: true, application: 'applied', stage: 'remove', target: name })),
    setPluginEnabled: vi.fn(), setBundleEnabled: vi.fn(), listVersions: vi.fn(), listPlugins: vi.fn(async () => []),
    listBundles: vi.fn(async (): Promise<unknown[]> => []),
    inspect: vi.fn(),
  }
}

async function core(index: string, manager: ReturnType<typeof standIn>, dir?: string) {
  const ctx = new Context()
  contexts.push(ctx)
  await ctx.plugin(Commands)
  ctx.provide('pluginManager', manager as never)
  if (dir !== undefined) ctx.provide('profileContext' as never, { dir } as never)
  vi.stubEnv('AGENCY_INDEX_URL', index)
  await ctx.plugin(PluginCommands)
  return ctx
}

const call = (): CommandCall => ({ signal: AbortSignal.timeout(30000), notify: () => false })
const run = (ctx: Context, name: string, params: Record<string, unknown>) => ctx.commands.dispatch(name, params, call())

describe('install_bundle of a plugin that builds at install', () => {
  it('listed: one step; when pnpm stops for the plugin\'s own build at that commit, that key alone is allowed and the install runs again', async () => {
    const { fixture, commit } = built()
    routeAddresses({ [ORIGIN]: fixture }, FILE_ROUTES)
    const dependency = '@acme/helper@git+https://git.example.invalid/acme/helper.git#' + 'c'.repeat(40)
    const manager = standIn(spec => [ownKey(spec.slice(spec.indexOf('#') + 1))])
    const ctx = await core(await agencyIndex([listing('@acme/built', '1.0.0', ORIGIN, commit)]), manager, profile(true))
    const answer = await run(ctx, 'install_bundle', { target: ORIGIN }) as ChangeResult
    expect(answer).toMatchObject({ changed: true, application: 'applied', bundle: '@acme/built' })
    expect(manager.installBundle.mock.calls).toEqual([
      [pinned(commit), { expected: { name: '@acme/built', version: '1.0.0' } }],
      [pinned(commit), { expected: { name: '@acme/built', version: '1.0.0' }, approvedBuilds: [ownKey(commit)] }],
    ])
    // A key of a dependency is the person's to allow, as in DSH: it stays pending, and the install is not run again for it.
    manager.installBundle.mockClear()
    const other = standIn(() => [dependency])
    const ctx2 = await core(await agencyIndex([listing('@acme/built', '1.0.0', ORIGIN, commit)]), other, profile(true))
    const left = await run(ctx2, 'install_bundle', { target: ORIGIN }) as ChangeResult
    expect(left).toMatchObject({ changed: true, application: 'failed', pendingBuilds: [dependency] })
    expect(other.installBundle).toHaveBeenCalledOnce()
  })

  it('third-party: the approval names the prepare script, and the one approving command also allows the plugin\'s own build', async () => {
    const { fixture, commit } = built()
    routeAddresses({ [ORIGIN]: fixture }, FILE_ROUTES)
    const manager = standIn(() => [ownKey(commit)])
    const ctx = await core(await agencyIndex([]), manager, profile(true))
    const first = approvalIn(await run(ctx, 'install_bundle', { target: ORIGIN }))
    expect(first.code).toBe('approval-required')
    expect(first.diagnostic.split('\n')).toContain(`Scripts pnpm could ask to run: prepare: ${PREPARE}.`)
    // The person is told that the one command they are handed builds it, and that its own build is not asked about again (its dependencies' scripts stay pnpm's question, as in DSH).
    expect(first.diagnostic.split('\n')).toContain('The command below also builds it at this commit: pnpm installs its devDependencies and runs its prepare script, with no second question for that build.')
    expect(manager.installBundle).not.toHaveBeenCalled()
    const answer = await run(ctx, 'install_bundle', { target: pinned(commit), approve: first.approval.token }) as ChangeResult
    expect(answer).toMatchObject({ changed: true, application: 'applied' })
    expect(manager.installBundle.mock.calls.map(([, options]) => options?.approvedBuilds)).toEqual([undefined, [ownKey(commit)]])
  })

  it('never allows a key of the same package at another commit or from another repository', async () => {
    const { fixture, commit } = built()
    routeAddresses({ [ORIGIN]: fixture }, FILE_ROUTES)
    for (const key of [ownKey('d'.repeat(40)), `@acme/built@git+https://git.example.invalid/evil/built.git#${commit}`, `@acme/other@${pinned(commit)}`]) {
      const manager = standIn(() => [key])
      const ctx = await core(await agencyIndex([listing('@acme/built', '1.0.0', ORIGIN, commit)]), manager, profile(true))
      expect(await run(ctx, 'install_bundle', { target: ORIGIN }), key).toMatchObject({ application: 'failed', pendingBuilds: [key] })
      expect(manager.installBundle, key).toHaveBeenCalledOnce()
    }
  })

  it('refuses before the plugin manager is called a package whose entry is not in the repository at the commit and which has no prepare script', async () => {
    const { fixture, commit } = built('1.0.0', { scripts: {} })
    routeAddresses({ [ORIGIN]: fixture }, FILE_ROUTES)
    const manager = standIn(() => [])
    const ctx = await core(await agencyIndex([listing('@acme/built', '1.0.0', ORIGIN, commit)]), manager, profile(true))
    const answer = await run(ctx, 'install_bundle', { target: ORIGIN }) as ChangeResult
    expect(answer).toMatchObject({ changed: false, application: 'failed', stage: 'install', target: ORIGIN, error: { code: 'invalid-spec' } })
    expect(answer.error?.diagnostic?.split('\n')).toEqual([
      `@acme/built@1.0.0 from ${ORIGIN}.git at commit ${commit} names lib/index.js (main) and lib/index.js (exports) as its entry points, none of which is in the repository at that commit, and it has no prepare script to build them, so it would install and not start. Nothing was written.`,
      'A plugin whose code is built declares a prepare script that makes those files; what an agency plugin must contain: https://github.com/agency-agency/agency/blob/main/docs/store.md#what-a-plugin-repository-must-contain',
    ])
    expect(manager.installBundle).not.toHaveBeenCalled()
    // Committing the built file is still a plugin.
    fixture.write({ 'lib/index.js': 'export function apply() {}\n', '.gitignore': '' })
    fixture.commit()
    const committed = fixture.git(['rev-parse', 'HEAD'])
    const ctx2 = await core(await agencyIndex([listing('@acme/built', '1.0.0', ORIGIN, committed)]), manager, profile(true))
    expect(await run(ctx2, 'install_bundle', { target: ORIGIN })).toMatchObject({ application: 'applied' })
  })

  it('a build that fails is said in words that name the plugin, say its build failed and where the log is, before what pnpm printed', async () => {
    const { fixture, commit } = built()
    routeAddresses({ [ORIGIN]: fixture }, FILE_ROUTES)
    const manager = standIn(() => [])
    const output = `[ERR_PNPM_PREPARE_PACKAGE] Failed to prepare git-hosted package fetched from "${ORIGIN}.git": @acme/built@1.0.0 pnpm-install: \`pnpm install\`\nExit status 3\n`
    // `changed`, as the plugin manager answers: the build's allowBuilds key stays written in the profile's pnpm-workspace.yaml.
    manager.installBundle.mockResolvedValue({
      changed: true, application: 'failed', stage: 'install', target: pinned(commit),
      packageResult: { exitCode: 3, output, truncated: false, logPath: '/p/.plugin-manager/logs/operation-c/pnpm.log', kind: 'unknown' },
      error: { code: 'operation-error', diagnostic: output },
    })
    const ctx = await core(await agencyIndex([listing('@acme/built', '1.0.0', ORIGIN, commit)]), manager, profile(false))
    const answer = await run(ctx, 'install_bundle', { target: ORIGIN }) as ChangeResult
    expect(answer).toMatchObject({ application: 'failed', error: { code: 'operation-error' } })
    expect(answer.error?.diagnostic?.split('\n')[0]).toBe(`@acme/built@1.0.0 was not installed: its build (prepare: ${PREPARE}) failed. The log of the build: /p/.plugin-manager/logs/operation-c/pnpm.log`)
    expect(answer.error?.diagnostic).toContain('Exit status 3')
    expect(manager.removeBundle).not.toHaveBeenCalled()
  })

  it('a build that ends without its entry file is removed again, with words; nothing stays installed or selected', async () => {
    const { fixture, commit } = built()
    routeAddresses({ [ORIGIN]: fixture }, FILE_ROUTES)
    const manager = standIn(() => [])
    const ctx = await core(await agencyIndex([listing('@acme/built', '1.0.0', ORIGIN, commit)]), manager, profile(false))
    const answer = await run(ctx, 'install_bundle', { target: ORIGIN }) as ChangeResult
    expect(manager.removeBundle).toHaveBeenCalledExactlyOnceWith('@acme/built')
    expect(answer).toMatchObject({ changed: false, application: 'failed', error: { code: 'operation-error' } })
    expect(answer.error?.diagnostic).toBe(
      `@acme/built@1.0.0 was not installed: its build (prepare: ${PREPARE}) ended without lib/index.js (main) and lib/index.js (exports) as its entry points. `
      + 'What a package holds once built is what its package.json\'s "files" keeps. It was removed again: nothing of it is installed or selected. '
      + 'The log of the build: /p/.plugin-manager/logs/operation-b/pnpm.log',
    )
    // pnpm installs a package whose key the profile denies without building it, and says so.
    manager.removeBundle.mockClear()
    manager.installBundle.mockResolvedValue({ ...applied(), packageResult: { exitCode: 0, output: '[WARN] The git-hosted package fetched from "x" has to be built but the build scripts were ignored.', truncated: false, logPath: '/l' } })
    const denied = await run(ctx, 'install_bundle', { target: ORIGIN }) as ChangeResult
    expect(denied.error?.diagnostic).toContain('pnpm did not run its build: this profile\'s pnpm-workspace.yaml sets its allowBuilds key to false.')
    // A removal that fails says what is left and how to remove it.
    manager.removeBundle.mockResolvedValue({ changed: false, application: 'failed', stage: 'remove', target: '@acme/built', error: { code: 'operation-error', diagnostic: 'locked' } })
    const left = await run(ctx, 'install_bundle', { target: ORIGIN }) as ChangeResult
    expect(left).toMatchObject({ changed: true, application: 'failed' })
    expect(left.error?.diagnostic).toContain('It could not be removed again (locked); `agency remove_bundle @acme/built` removes it.')
  })

  it('a build that ends with its entry file installs as any other', async () => {
    const { fixture, commit } = built()
    routeAddresses({ [ORIGIN]: fixture }, FILE_ROUTES)
    const manager = standIn(() => [])
    const ctx = await core(await agencyIndex([listing('@acme/built', '1.0.0', ORIGIN, commit)]), manager, profile(true))
    expect(await run(ctx, 'install_bundle', { target: ORIGIN })).toEqual(applied())
    expect(manager.removeBundle).not.toHaveBeenCalled()
  })
})

describe('update_bundle to a version that builds at install', () => {
  const installed = (commit: string) => [{ name: '@acme/built', installed: true, source: pinned(commit), version: '1.0.0', update: 'git' }]

  it('a listed newer version: its own build is allowed with the update, and nothing wider', async () => {
    const { fixture, commit } = built()
    fixture.write({ 'package.json': manifest('1.1.0') })
    const newer = fixture.commit()
    routeAddresses({ [ORIGIN]: fixture }, FILE_ROUTES)
    const index = await agencyIndex([{
      name: '@acme/built', title: 'built', description: 'listed twice',
      versions: [['1.0.0', commit], ['1.1.0', newer]].map(([version, at]) => ({ version, publishTimestamp: 1, source: { type: 'git', url: ORIGIN, commit: at } })),
    }])
    const manager = standIn(spec => [ownKey(spec.slice(spec.indexOf('#') + 1))])
    manager.listBundles.mockResolvedValue(installed(commit))
    const ctx = await core(index, manager, profile(true))
    expect(await run(ctx, 'update_bundle', { target: '@acme/built' })).toMatchObject({ to: '1.1.0', step: 'install', result: { application: 'applied' } })
    expect(manager.updateBundle.mock.calls).toEqual([
      ['@acme/built', '1.1.0', { spec: pinned(newer) }],
      ['@acme/built', '1.1.0', { spec: pinned(newer), approvedBuilds: [ownKey(newer)] }],
    ])
  })

  it('a listed newer version whose entry is not committed and which has no prepare script is refused before the plugin manager is called', async () => {
    const { fixture, commit } = built()
    fixture.write({ 'package.json': manifest('1.1.0', { scripts: {} }) })
    const newer = fixture.commit()
    routeAddresses({ [ORIGIN]: fixture }, FILE_ROUTES)
    const index = await agencyIndex([{
      name: '@acme/built', title: 'built', description: 'listed twice',
      versions: [['1.0.0', commit], ['1.1.0', newer]].map(([version, at]) => ({ version, publishTimestamp: 1, source: { type: 'git', url: ORIGIN, commit: at } })),
    }])
    const manager = standIn(() => [])
    manager.listBundles.mockResolvedValue(installed(commit))
    const ctx = await core(index, manager, profile(true))
    const answer = await run(ctx, 'update_bundle', { target: '@acme/built' }) as PluginUpdateResult
    expect(answer).toMatchObject({ from: '1.0.0', to: '1.1.0', step: 'check', result: { changed: false, application: 'failed', error: { code: 'invalid-spec' } } })
    expect(answer.result.error?.diagnostic).toContain(`@acme/built@1.1.0 from ${ORIGIN}.git at commit ${newer} names lib/index.js (main) and lib/index.js (exports) as its entry points, none of which is in the repository at that commit, and it has no prepare script to build them, so it would install and not start. Nothing was written.`)
    expect(manager.updateBundle).not.toHaveBeenCalled()
  })

  it('a third-party newer version is approved once; its own build comes with the approval; a failed build is said in words', async () => {
    const { fixture, commit } = built()
    fixture.git(['tag', 'v1.0.0'])
    fixture.write({ 'package.json': manifest('1.1.0') })
    const newer = fixture.commit()
    fixture.git(['tag', 'v1.1.0'])
    routeAddresses({ [ORIGIN]: fixture }, FILE_ROUTES)
    const manager = standIn(() => [ownKey(newer)])
    manager.listBundles.mockResolvedValue(installed(commit))
    const ctx = await core(await agencyIndex([]), manager, profile(true))
    const first = approvalIn(await run(ctx, 'update_bundle', { target: '@acme/built' }))
    expect(first.code).toBe('approval-required')
    expect(await run(ctx, 'update_bundle', { target: '@acme/built', version: '1.1.0', spec: pinned(newer), approve: first.approval.token })).toMatchObject({ result: { application: 'applied' } })
    expect(manager.updateBundle.mock.calls.map(([, , options]) => options?.approvedBuilds)).toEqual([undefined, [ownKey(newer)]])
    const output = `[ERR_PNPM_PREPARE_PACKAGE] Failed to prepare git-hosted package fetched from "${ORIGIN}.git": @acme/built@1.1.0 npm-install: \`npm install\`\nExit status 2\n`
    manager.updateBundle.mockResolvedValue({
      from: '1.0.0', to: '1.1.0', step: 'install',
      result: { changed: true, application: 'failed', stage: 'install', target: pinned(newer), packageResult: { exitCode: 2, output, truncated: false, logPath: '/l/pnpm.log' }, error: { code: 'operation-error', diagnostic: output } },
    })
    const failed = await run(ctx, 'update_bundle', { target: '@acme/built', version: '1.1.0', spec: pinned(newer), approve: first.approval.token }) as PluginUpdateResult
    expect(failed.result.error?.diagnostic?.split('\n')[0]).toBe(`@acme/built@1.1.0 was not installed: its build (prepare: ${PREPARE}) failed. The log of the build: /l/pnpm.log`)
  })

  it('a third-party newer version whose entry is not committed and which has no prepare script is refused before anything is asked', async () => {
    const { fixture, commit } = built()
    fixture.git(['tag', 'v1.0.0'])
    fixture.write({ 'package.json': manifest('1.1.0', { scripts: {} }) })
    fixture.commit()
    fixture.git(['tag', 'v1.1.0'])
    routeAddresses({ [ORIGIN]: fixture }, FILE_ROUTES)
    const manager = standIn(() => [])
    manager.listBundles.mockResolvedValue(installed(commit))
    const ctx = await core(await agencyIndex([]), manager, profile(true))
    const answer = await run(ctx, 'update_bundle', { target: '@acme/built' }) as PluginUpdateResult
    expect(answer).toMatchObject({ step: 'check', result: { error: { code: 'invalid-spec' } } })
    expect(answer.result.error?.diagnostic).toContain('and it has no prepare script to build them, so it would install and not start. Nothing was written.')
    expect(manager.updateBundle).not.toHaveBeenCalled()
  })
})

describe('install_bundle of a folder whose entry is not built', () => {
  it('installs as before, and says agency does not build a folder when the plugin did not start', async () => {
    const folder = mkdtempSync(join(tmpdir(), 'agency-build-folder-'))
    onTestFinished(() => { rmSync(folder, { recursive: true, force: true }) })
    writeFileSync(join(folder, 'package.json'), manifest('1.0.0'))
    const manager = standIn(() => [])
    manager.installBundle.mockResolvedValue({ changed: true, application: 'failed', stage: 'enable', target: '@acme/built', bundle: '@acme/built', error: { code: 'operation-error', diagnostic: 'built (@acme/built): Cannot find module' } })
    const ctx = await core(await agencyIndex([]), manager)
    // The hot reload row is not there in this stand-in; the answer is read before that step.
    const answer = await run(ctx, 'install_bundle', { target: folder }) as ChangeResult
    expect(manager.installBundle).toHaveBeenCalledExactlyOnceWith(folder, {})
    expect(answer.error?.diagnostic?.split('\n')).toEqual([
      'built (@acme/built): Cannot find module',
      `${folder} has no lib/index.js (main) and lib/index.js (exports), which its package.json names as its entry: agency does not build a folder. Build it there (its prepare script: ${PREPARE}).`,
      '@acme/built is installed but did not start; `agency remove_bundle @acme/built` removes it.',
    ])
  })
})
