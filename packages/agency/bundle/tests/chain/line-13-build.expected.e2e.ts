// Donors: packages/agency/bundle/tests/chain/line-13-store.expected.e2e.ts in this repository (the built launcher in a scratch home, Git packages in scratch repositories reached through `insteadOf`, agency's index a stand-in on loopback, the profile read after each call); pnpm 11.28.5 as seen running it on a commit-pinned Git package with a `prepare` script (it refuses with `ERR_PNPM_GIT_DEP_PREPARE_NOT_ALLOWED` and names the `allowBuilds` key; allowed, it installs the package's dev dependencies with the package manager its lockfile names, runs `prepare` in a copy of the commit and keeps what `files` names; a build that fails is `ERR_PNPM_PREPARE_PACKAGE`); deepseek-ai/deepseek-harness@841f76d3 packages/boot/plugin-manager/README.md ("When pnpm 11 blocks dependency scripts": `pendingBuilds`, `approvedBuilds`, the key pinned to the commit in the profile's `pnpm-workspace.yaml`).
// Changed: new. Proof line 13, a plugin that builds at install: listed, it installs and starts in one step; third-party, in the two steps of any third-party plugin, the approving command allowing its build; an update to a newer listed version builds it with the update; a package whose entry file is not at the commit and which has no `prepare` is refused before pnpm runs; a build that fails, or ends without its entry file, is undone with words that name the plugin and the log, the core keeps running and nothing stays selected.
// The plugins are written by this suite into scratch repositories: their `prepare` needs no package from the network (its one dev dependency is a folder of the repository, and its lockfile makes pnpm the package manager of the build), so the network guard holds.
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { indexDocument, serveIndex, type IndexServer } from '../../../store-verbs/tests/stand-in.ts'
import { alive, ask, routeGit, sandbox, startCore, stopCore, tree, useIndex, verb, type Core } from '../helper.ts'

const box = sandbox()
Object.assign(box.env, { GIT_CONFIG_NOSYSTEM: '1' })

const HOST = 'https://git.example.invalid'
/** Each plugin of the suite: its repository address and its package name, which is also the first word of its command. */
const PLUGINS = {
  listed: { address: `${HOST}/agency-agency/built-plugin`, name: 'agency-built-plugin' },
  third: { address: `${HOST}/acme/built-addon`, name: 'acme-built-addon' },
  failing: { address: `${HOST}/acme/failing-build`, name: 'acme-failing-build' },
  empty: { address: `${HOST}/acme/empty-build`, name: 'acme-empty-build' },
  unbuilt: { address: `${HOST}/acme/unbuilt`, name: 'acme-unbuilt' },
} as const
type Plugin = keyof typeof PLUGINS
const folder = (plugin: Plugin): string => join(box.work, plugin)
routeGit(box, Object.fromEntries(Object.keys(PLUGINS).flatMap((plugin) => {
  const { address } = PLUGINS[plugin as Plugin]
  return [[address, folder(plugin as Plugin)], [`${address}.git`, folder(plugin as Plugin)]]
})))
const pinned = (plugin: Plugin, commit: string): string => `git+${PLUGINS[plugin].address}.git#${commit}`
/** The key pnpm names for a plugin's own build when it clones the repository. */
const ownKey = (plugin: Plugin, commit: string): string => `${PLUGINS[plugin].name}@${pinned(plugin, commit)}`

/** The lockfile pnpm 11.28.5 writes for the one dev dependency, a folder of the repository (`pnpm install --lockfile-only`). */
const LOCKFILE = `lockfileVersion: '9.0'

settings:
  autoInstallPeers: true
  excludeLinksFromLockfile: false

importers:

  .:
    devDependencies:
      build-helper:
        specifier: file:./tools/build-helper
        version: file:tools/build-helper

packages:

  build-helper@file:tools/build-helper:
    resolution: {directory: tools/build-helper, type: directory}

snapshots:

  build-helper@file:tools/build-helper: {}
`

/**
 * Write a plugin whose code is built at install into a repository: `src/index.js` is the source, `prepare` (by default `node build.mjs`)
 * writes `lib/index.js` from it with what its dev dependency gives, `lib/` is not committed, and `files` keeps `lib` and the patch.
 * @returns what commits the repository as it is now, and what changes its package.json.
 */
function repository(plugin: Plugin, version: string, scripts: Record<string, string> = { prepare: 'node build.mjs' }) {
  const dir = folder(plugin)
  const { name } = PLUGINS[plugin]
  const write = (files: Record<string, string>): void => {
    for (const [path, text] of Object.entries(files)) {
      mkdirSync(dirname(join(dir, path)), { recursive: true })
      writeFileSync(join(dir, path), text)
    }
  }
  const manifest = (at: string, more: Record<string, string>) => JSON.stringify({
    name, version: at, description: 'A plugin whose code is built at install.', type: 'module', main: 'lib/index.js', exports: { '.': './lib/index.js' },
    // No peer dependency on Cordis: pnpm, building the copy, would install a peer from the registry, and the code imports none.
    files: ['lib', 'cordis.patch.yml'], scripts: more, devDependencies: { 'build-helper': 'file:./tools/build-helper' },
    agency: { bundle: { patch: './cordis.patch.yml' } },
  }, null, 2)
  write({
    'package.json': manifest(version, scripts),
    'cordis.patch.yml': `- insert:\n    - id: ${name}\n      name: ${name}\n`,
    'src/index.js': [
      `export const name = '${name}'`, 'export const inject = [\'commands\']',
      `export function apply(ctx) { ctx.commands.register({ name: '${name}.hello', summary: 'Says how it was built.', handler: () => ({ version: '${version}', builtBy: BUILT_BY }) }) }`, '',
    ].join('\n'),
    'build.mjs': [
      'import { mkdirSync, readFileSync, writeFileSync } from \'node:fs\'', 'import { createRequire } from \'node:module\'',
      'const { stamp } = createRequire(import.meta.url)(\'build-helper\')', 'mkdirSync(\'lib\', { recursive: true })',
      'writeFileSync(\'lib/index.js\', readFileSync(\'src/index.js\', \'utf8\').replace(\'BUILT_BY\', JSON.stringify(stamp)))', '',
    ].join('\n'),
    'tools/build-helper/package.json': JSON.stringify({ name: 'build-helper', version: '1.0.0', main: 'index.js' }),
    'tools/build-helper/index.js': 'exports.stamp = \'build-helper, a dev dependency\'\n',
    'pnpm-lock.yaml': LOCKFILE, '.gitignore': 'lib/\nnode_modules/\n',
  })
  const git = (...args: string[]): string => execFileSync('git', args, { cwd: dir, env: box.env, encoding: 'utf8' }).trim()
  if (!existsSync(join(dir, '.git'))) git('init', '--quiet', '--initial-branch=main')
  return {
    commit: (): string => {
      git('add', '--all')
      git('-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', '-c', 'commit.gpgsign=false', 'commit', '--quiet', '-m', 'fixture')
      return git('rev-parse', 'HEAD')
    },
    version: (at: string, more = scripts): void => { write({ 'package.json': manifest(at, more), 'src/index.js': readFileSync(join(dir, 'src/index.js'), 'utf8').replace(/version: '[^']*'/, `version: '${at}'`) }) },
  }
}

const profile = join(box.agencyHome, 'profiles', 'default')
const dependencies = (): Record<string, string> => {
  const path = join(profile, 'package.json')
  return existsSync(path) ? (JSON.parse(readFileSync(path, 'utf8')) as { dependencies?: Record<string, string> }).dependencies ?? {} : {}
}
/** The bundles the profile selects. */
const selected = (): string[] => {
  const path = join(profile, 'package.json')
  return existsSync(path) ? (JSON.parse(readFileSync(path, 'utf8')) as { agency?: { profile?: { bundles?: string[] } } }).agency?.profile?.bundles ?? [] : []
}
const workspace = (): string => existsSync(join(profile, 'pnpm-workspace.yaml')) ? readFileSync(join(profile, 'pnpm-workspace.yaml'), 'utf8') : ''
const operations = (): string[] => existsSync(join(profile, '.plugin-manager', 'logs')) ? readdirSync(join(profile, '.plugin-manager', 'logs')).sort() : []
const modules = (name: string): string[] => {
  const dir = join(profile, 'node_modules', name)
  const walk = (at: string): string[] => readdirSync(join(dir, at), { withFileTypes: true }).flatMap(entry => entry.isDirectory() ? walk(join(at, entry.name)) : [join(at, entry.name)])
  return existsSync(dir) ? walk('').sort() : []
}

interface Failed { code: string; diagnostic: string; approval?: { next: string[]; token: string } }

describe('line 13: a plugin that builds at install', () => {
  let core: Core
  let index: IndexServer
  const documents: Record<string, unknown> = {}
  const commits: Record<string, string> = {}
  const listedVersion = (version: string, commit: string) => ({ version, publishTimestamp: 1, source: { type: 'git', url: PLUGINS.listed.address, commit } })

  beforeAll(async () => {
    const listed = repository('listed', '1.0.0')
    commits.listed = listed.commit()
    listed.version('1.1.0')
    commits.listedNewer = listed.commit()
    commits.third = repository('third', '1.0.0').commit()
    commits.failing = repository('failing', '1.0.0', { prepare: 'node -e "console.error(\'src/index.ts(1,1): error TS1005\'); process.exit(2)"' }).commit()
    commits.empty = repository('empty', '1.0.0', { prepare: 'node -e "0"' }).commit()
    commits.unbuilt = repository('unbuilt', '1.0.0', {}).commit()
    documents['/index.json'] = indexDocument([{
      name: PLUGINS.listed.name, title: 'Built plugin', description: 'A plugin whose code is built at install.', repository: { url: PLUGINS.listed.address },
      versions: [listedVersion('1.0.0', commits.listed)],
    }, ...(['failing', 'empty', 'unbuilt'] as const).map(plugin => ({
      name: PLUGINS[plugin].name, title: plugin, description: 'listed', versions: [{ version: '1.0.0', publishTimestamp: 1, source: { type: 'git', url: PLUGINS[plugin].address, commit: commits[plugin] } }],
    }))], 'agency')
    index = await serveIndex(documents)
    useIndex(box, `${index.url}/index.json`)
    core = await startCore(box)
  })
  afterAll(async () => {
    await stopCore(core, 'SIGKILL')
    await index?.close()
    box.destroy()
  })

  it('listed: installs from the index in one step, the build runs with its dev dependency, and the plugin starts', async () => {
    // The head of the repository is 1.1.0, which the index does not list yet: the store installs the version it lists.
    const { json, result } = await ask(box, 'plugin_market.install', PLUGINS.listed.name)
    expect(result.status, result.stdout + result.stderr).toBe(0)
    expect(json).toMatchObject({ bundle: PLUGINS.listed.name, version: '1.0.0', changed: true, application: 'applied', approvedBuilds: [ownKey('listed', commits.listed!)] })
    expect(dependencies()[PLUGINS.listed.name]).toBe(pinned('listed', commits.listed!))
    expect(await verb(box, `${PLUGINS.listed.name}.hello`)).toEqual({ version: '1.0.0', builtBy: 'build-helper, a dev dependency' })
    // What `files` keeps of the built copy, and the allowance pinned to that commit where DSH records an approved build.
    expect(modules(PLUGINS.listed.name)).toEqual(['cordis.patch.yml', 'lib/index.js', 'package.json'])
    expect(workspace()).toContain(`\n  ${ownKey('listed', commits.listed!)}: true\n`)
    expect((await tree(box)).get(`include:${PLUGINS.listed.name}`)?.fiberPhase).toBe('active')
  })

  it('an update to a newer listed version builds it with the update, in one step', async () => {
    documents['/index.json'] = { ...documents['/index.json'] as object, plugins: (documents['/index.json'] as { plugins: { name: string; versions: unknown[] }[] }).plugins.map(plugin => plugin.name === PLUGINS.listed.name
      ? { ...plugin, versions: [listedVersion('1.0.0', commits.listed!), listedVersion('1.1.0', commits.listedNewer!)] } : plugin) }
    const { json, result } = await ask(box, 'update_bundle', PLUGINS.listed.name)
    expect(result.status, result.stdout + result.stderr).toBe(0)
    expect(json).toMatchObject({ from: '1.0.0', to: '1.1.0', result: { application: 'applied' } })
    expect(dependencies()[PLUGINS.listed.name]).toBe(pinned('listed', commits.listedNewer!))
    expect(await verb(box, `${PLUGINS.listed.name}.hello`)).toEqual({ version: '1.1.0', builtBy: 'build-helper, a dev dependency' })
    expect(workspace()).toContain(`\n  ${ownKey('listed', commits.listedNewer!)}: true\n`)
  })

  it('third-party: the first answer names the prepare script and installs nothing; the one approving command builds and starts it', async () => {
    const before = { dependencies: dependencies(), operations: operations() }
    const first = await ask(box, 'install_bundle', PLUGINS.third.address)
    expect(first.result.status).toBe(1)
    const asked = (first.json as { error: Failed }).error
    expect(asked.code).toBe('approval-required')
    expect(asked.diagnostic.split('\n')).toContain('Scripts pnpm could ask to run: prepare: node build.mjs.')
    expect({ dependencies: dependencies(), operations: operations() }).toEqual(before)
    const { json, result } = await ask(box, ...asked.approval!.next)
    expect(result.status, result.stdout + result.stderr).toBe(0)
    expect(json).toMatchObject({ bundle: PLUGINS.third.name, changed: true, application: 'applied', approvedBuilds: [ownKey('third', commits.third!)] })
    expect(await verb(box, `${PLUGINS.third.name}.hello`)).toEqual({ version: '1.0.0', builtBy: 'build-helper, a dev dependency' })
  })

  it('a package whose entry file is not at the commit and which has no prepare script is refused before pnpm runs, in words', async () => {
    const before = { dependencies: dependencies(), operations: operations(), workspace: workspace() }
    const { json, result } = await ask(box, 'install_bundle', PLUGINS.unbuilt.address)
    expect(result.status).toBe(1)
    const { code, diagnostic } = (json as { error: Failed }).error
    expect(code).toBe('invalid-spec')
    expect(diagnostic.split('\n')[0]).toBe(`${PLUGINS.unbuilt.name}@1.0.0 from ${PLUGINS.unbuilt.address}.git at commit ${commits.unbuilt!} names lib/index.js (main) and lib/index.js (exports) as its entry points, none of which is in the repository at that commit, and it has no prepare script to build them, so it would install and not start. Nothing was written.`)
    expect({ dependencies: dependencies(), operations: operations(), workspace: workspace() }).toEqual(before)
  })

  it('a build that fails is undone with words that name the plugin, its build and the log; the core keeps running and nothing is selected', async () => {
    const before = { dependencies: dependencies(), selected: selected() }
    const { json, result } = await ask(box, 'install_bundle', PLUGINS.failing.address)
    expect(result.status).toBe(1)
    const { diagnostic } = (json as { error: Failed }).error
    const log = /The log of the build: (\S+)$/m.exec(diagnostic)?.[1]
    expect(diagnostic.split('\n')[0]).toBe(`${PLUGINS.failing.name}@1.0.0 was not installed: its build (prepare: node -e "console.error('src/index.ts(1,1): error TS1005'); process.exit(2)") failed. The log of the build: ${log ?? ''}`)
    expect(log !== undefined && readFileSync(log, 'utf8')).toContain('src/index.ts(1,1): error TS1005')
    expect({ dependencies: dependencies(), selected: selected() }).toEqual(before)
    expect(alive(core.pid)).toBe(true)
    expect([...(await tree(box)).keys()]).not.toContain(`include:${PLUGINS.failing.name}`)
  })

  it('a build that ends without its entry file is removed again with words; the core keeps running and nothing is selected', async () => {
    const before = { dependencies: dependencies(), selected: selected() }
    const { json, result } = await ask(box, 'install_bundle', PLUGINS.empty.address)
    expect(result.status).toBe(1)
    const { diagnostic } = (json as { error: Failed }).error
    expect(diagnostic).toMatch(new RegExp(`^${PLUGINS.empty.name}@1\\.0\\.0 was not installed: its build \\(prepare: node -e "0"\\) ended without lib/index\\.js \\(main\\) and lib/index\\.js \\(exports\\) as its entry points\\. .* It was removed again: nothing of it is installed or selected\\. The log of the build: \\S+$`))
    expect({ dependencies: dependencies(), selected: selected() }).toEqual(before)
    expect(modules(PLUGINS.empty.name)).toEqual([])
    expect(alive(core.pid)).toBe(true)
    expect([...(await tree(box)).keys()]).not.toContain(`include:${PLUGINS.empty.name}`)
    // The plugins installed before are still running.
    expect(await verb(box, `${PLUGINS.listed.name}.hello`)).toMatchObject({ version: '1.1.0' })
  })

  it('a folder is installed as it is, as in DSH: one not built yet says agency does not build a folder, and that its prepare script builds it there', async () => {
    // The checkout of a plugin that no one built: lib/ is not in it.
    const checkout = folder('empty')
    expect(existsSync(join(checkout, 'lib'))).toBe(false)
    const { json, result } = await ask(box, 'install_bundle', checkout)
    expect(result.status).toBe(1)
    const lines = (json as { error: Failed }).error.diagnostic.split('\n')
    expect(lines).toContain(`${checkout} has no lib/index.js (main) and lib/index.js (exports), which its package.json names as its entry: agency does not build a folder. Build it there (its prepare script: node -e "0").`)
    expect(existsSync(join(checkout, 'lib'))).toBe(false)
    expect(alive(core.pid)).toBe(true)
    expect((await ask(box, 'remove_bundle', PLUGINS.empty.name)).result.status).toBe(0)
  })
})
