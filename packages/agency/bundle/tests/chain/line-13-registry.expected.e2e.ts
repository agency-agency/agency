// Donors: packages/agency/bundle/tests/chain/line-13-store.expected.e2e.ts in this repository (`startRegistry`: the mock npm registry of services/accounts/packages/mock-providers started from its cli on
// port 0, serving tarballs packed as npm packs them; Git packages in scratch repositories reached through `insteadOf`; agency's index a stand-in on loopback; the profile read after each call) and
// line-13-build.expected.e2e.ts (a plugin whose `prepare` builds it at install, with its one dev dependency a folder of the repository and a lockfile, so the build needs no network);
// services/accounts/packages/mock-providers/src/registry.ts (a packument whose versions carry `dist.integrity` and `dist.tarball`, and the tarball beside it) for the one registry of the last cases
// that answers pnpm's install with other bytes than it shows `pnpm view`; deepseek-ai/deepseek-harness@841f76d3 packages/boot/plugin-manager/README.md ("When pnpm 11 blocks dependency scripts":
// `pendingBuilds`, `approvedBuilds`).
// Changed: new. Proof line 13, one plugin by two paths: a version of agency's index that carries `package` installs its built package from the registry pnpm's configuration names, in one
// step and saved exact, and the same version installs from its repository in one step, built at install. What a stranger can and cannot do with that: other bytes under a listed name and version
// take two steps and the answer names both integrities, and a token printed for other bytes is stale; a package that only has the name of a listed plugin, without its scope, is third-party; a
// listing does not allow a package's own install scripts; a registry that no longer serves the listed version, or does not answer, installs nothing; a registry that shows `pnpm view` the listed
// bytes and gives pnpm's install other ones is undone before the plugin starts; with agency's index unreachable, a registry package is third-party, with words. After an install: a registry copy agency's index lists updates to the newest version the index lists with its built package
// in one step, and is then up to date; a stranger's registry copy updates through the two steps; no update moves a copy to a repository, and either form is refused while the other is installed, in one sentence.
// The index, the repositories and the registries are stand-ins on this machine: nothing here reads GitHub or the public npm registry. pnpm's registry is set for the core by
// `npm_config_registry`, so the core is started again whenever the registry moves.
import { execFileSync, spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { indexDocument, serveIndex, type IndexServer } from '../../../store-verbs/tests/stand-in.ts'
import { agency, alive, approved, ask, closedIndex, routeGit, sandbox, startCore, stopCore, tree, useIndex, verb, type Core } from '../helper.ts'

const root = fileURLToPath(new URL('../../../../../', import.meta.url))
const accounts = join(root, 'services', 'accounts')

/** What a second install of the plugin answers, whichever form is installed and whichever is asked for. */
const ALREADY = '@agency-agency/registry-plugin is already installed in this profile: update_bundle changes its version, remove_bundle removes it.'

/** DSH's `installTrust`, verbatim, as the answer must print it. */
const TRUST = 'Plugins run on this machine with your permissions. Make sure you trust where this one comes from.'

const box = sandbox()
Object.assign(box.env, { GIT_CONFIG_NOSYSTEM: '1' })

const HOST = 'https://git.example.invalid'
/** The plugin offered both ways: a repository of the organisation, built at install, and its package in the organisation's npm scope. */
const PLUGIN = { address: `${HOST}/agency-agency/registry-plugin`, name: '@agency-agency/registry-plugin' }
/** An organisation repository whose package name is unscoped, so it has no registry form; a stranger can publish that name. */
const EXAMPLE = { address: `${HOST}/agency-agency/example-plugin`, name: 'agency-example-plugin' }
const SCRIPTED = '@agency-agency/scripted-plugin'
const SWAPPED = '@agency-agency/swapped-plugin'
const folder = (name: string): string => join(box.work, 'repositories', name)
routeGit(box, Object.fromEntries([[PLUGIN.address, folder('registry-plugin')], [EXAMPLE.address, folder('example-plugin')]]
  .flatMap(([address, at]) => [[address, at], [`${address}.git`, at]])))
const pinned = (address: string, commit: string): string => `git+${address}.git#${commit}`

/** The lockfile pnpm 11.28.5 writes for the one dev dependency of the build, a folder of the repository (line-13-build.expected.e2e.ts). */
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

function write(dir: string, files: Record<string, string>): void {
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, path)), { recursive: true })
    writeFileSync(join(dir, path), text)
  }
}

/** A plugin's code: one command, `<word>.hello`, answering its version and which form of the plugin it is. */
function code(name: string, word: string, version: string, builtBy: string): string {
  return [
    `export const name = '${name}'`, 'export const inject = [\'commands\']',
    `export function apply(ctx) { ctx.commands.register({ name: '${word}.hello', summary: 'Says which form it is.', handler: () => ({ version: '${version}', builtBy: ${builtBy} }) }) }`, '',
  ].join('\n')
}

/** A package.json and patch for `name`, whose code is `lib/index.js`; no peer on Cordis, so pnpm installs nothing beside it. */
function manifest(name: string, word: string, version: string, more: Record<string, unknown> = {}): Record<string, string> {
  return {
    'package.json': JSON.stringify({
      name, version, description: 'A plugin offered as a built package and as a repository.', type: 'module', main: 'lib/index.js', exports: { '.': './lib/index.js' },
      files: ['lib', 'cordis.patch.yml'], agency: { bundle: { patch: './cordis.patch.yml' } }, ...more,
    }, null, 2),
    'cordis.patch.yml': `- insert:\n    - id: ${word}\n      name: '${name}'\n`,
  }
}

/** The repository of `PLUGIN`: its source, a `prepare` that builds `lib/index.js` with its dev dependency, and the tag `v1.0.0`; returns the commit. */
function pluginRepository(): string {
  const dir = folder('registry-plugin')
  write(dir, {
    ...manifest(PLUGIN.name, 'registry-plugin', '1.0.0', { scripts: { prepare: 'node build.mjs' }, devDependencies: { 'build-helper': 'file:./tools/build-helper' } }),
    'src/index.js': code(PLUGIN.name, 'registry-plugin', '1.0.0', 'BUILT_BY'),
    'build.mjs': [
      'import { mkdirSync, readFileSync, writeFileSync } from \'node:fs\'', 'import { createRequire } from \'node:module\'',
      'const { stamp } = createRequire(import.meta.url)(\'build-helper\')', 'mkdirSync(\'lib\', { recursive: true })',
      'writeFileSync(\'lib/index.js\', readFileSync(\'src/index.js\', \'utf8\').replace(\'BUILT_BY\', JSON.stringify(stamp)))', '',
    ].join('\n'),
    'tools/build-helper/package.json': JSON.stringify({ name: 'build-helper', version: '1.0.0', main: 'index.js' }),
    'tools/build-helper/index.js': 'exports.stamp = \'built at install\'\n',
    'pnpm-lock.yaml': LOCKFILE, '.gitignore': 'lib/\nnode_modules/\n',
  })
  return commit(dir, 'v1.0.0')
}

/** The repository of `EXAMPLE`: the example plugin fixture as it is; returns the commit. */
function exampleRepository(): string {
  const dir = folder('example-plugin')
  write(dir, Object.fromEntries(['package.json', 'index.mjs', 'cordis.patch.yml'].map(file => [file, readFileSync(join(root, 'packages/agency/bundle/tests/chain/fixtures/example-plugin', file), 'utf8')])))
  return commit(dir, 'v1.0.0')
}

function commit(dir: string, tag: string): string {
  const git = (...args: string[]): string => execFileSync('git', args, { cwd: dir, env: box.env, encoding: 'utf8' }).trim()
  git('init', '--quiet', '--initial-branch=main')
  git('add', '--all')
  git('-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', '-c', 'commit.gpgsign=false', 'commit', '--quiet', '-m', 'fixture')
  git('tag', tag)
  return git('rev-parse', 'HEAD')
}

/** A tarball as npm packs one (`package/…`), and the integrity a registry gives for it. */
interface Packed { path: string; integrity: string }
let packs = 0
function pack(files: Record<string, string>): Packed {
  const stage = join(box.work, 'packs', String(packs += 1))
  write(join(stage, 'package'), files)
  const path = join(stage, 'package.tgz')
  execFileSync('tar', ['-czf', path, '-C', stage, 'package'])
  return { path, integrity: `sha512-${createHash('sha512').update(readFileSync(path)).digest('base64')}` }
}

/** The built package of `PLUGIN` at `version`; `marker` makes other bytes under the same name and version. */
const built = (version: string, marker: string): Packed => pack({
  ...manifest(PLUGIN.name, 'registry-plugin', version),
  'lib/index.js': `// ${marker}\n${code(PLUGIN.name, 'registry-plugin', version, '\'the registry\'')}`,
})

/** A stranger's plugin agency's index does not list, at two versions: its registry copy updates through the two steps. */
const STRANGER = 'acme-stranger-plugin'
let strangerPacks: Packed[] | undefined
const strangerPacked = (): Packed[] => strangerPacks ??= ['1.0.0', '1.1.0'].map(version => pack({ ...manifest(STRANGER, 'stranger-plugin', version), 'lib/index.js': code(STRANGER, 'stranger-plugin', version, '\'a stranger\'') }))

/** The mock npm registry of services/accounts serving `tarballs` (line-13-store.expected.e2e.ts `startRegistry`). */
async function startRegistry(tarballs: readonly Packed[]): Promise<{ url: string; stop: () => Promise<void> }> {
  const child = spawn(process.execPath, [join(accounts, 'packages', 'mock-providers', 'src', 'cli.ts'), '--registry-port', '0', ...tarballs.flatMap(packed => ['--package', packed.path])], {
    cwd: join(accounts, 'packages', 'mock-providers'), env: { ...process.env, HOME: box.home }, stdio: ['ignore', 'pipe', 'pipe'],
  })
  const url = await new Promise<string>((resolve, reject) => {
    let said = ''
    child.stdout.on('data', (chunk: Buffer) => {
      said += chunk.toString('utf8')
      const line = said.split('\n').find(text => text.startsWith('{') && text.endsWith('}'))
      if (line !== undefined) resolve((JSON.parse(line) as { registry: { url: string } }).registry.url)
    })
    child.once('exit', (code) => { reject(new Error(`the mock registry exited ${String(code)} before it said where it listens: ${said}`)) })
  })
  return {
    url,
    stop: async () => {
      if (child.exitCode !== null || child.signalCode !== null) return
      const done = new Promise<void>(resolve => child.once('exit', () => { resolve() }))
      child.kill('SIGTERM')
      await done
    },
  }
}

/**
 * A registry that shows `pnpm view` (which asks for the whole document) one tarball of a package and gives pnpm's install (which asks for the abbreviated document,
 * `application/vnd.npm.install-v1+json`) another, under the same name and version: what a registry a person configured could do between the read and the install.
 */
async function startSwappingRegistry(name: string, version: string, shown: Packed, given: Packed): Promise<{ url: string; stop: () => Promise<void> }> {
  const server = createServer((request, response) => {
    const path = decodeURIComponent(new URL(request.url ?? '/', 'http://127.0.0.1').pathname)
    const install = (request.headers.accept ?? '').includes('application/vnd.npm.install-v1+json')
    if (path === `/${name}`) {
      const served = install ? given : shown
      const tarball = `${base}/${name}/-/${install ? 'given' : 'shown'}-${version}.tgz`
      const manifestOf = JSON.parse(execFileSync('tar', ['-xzOf', served.path, 'package/package.json'], { encoding: 'utf8' })) as Record<string, unknown>
      response.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({
        name, 'dist-tags': { latest: version }, time: { [version]: '2026-11-04T00:00:00.000Z' },
        versions: { [version]: { ...manifestOf, dist: { integrity: served.integrity, tarball } } },
      }))
      return
    }
    if (path === `/${name}/-/shown-${version}.tgz` || path === `/${name}/-/given-${version}.tgz`) {
      response.writeHead(200, { 'content-type': 'application/octet-stream' }).end(readFileSync(path.includes('/given-') ? given.path : shown.path))
      return
    }
    response.writeHead(404, { 'content-type': 'application/json' }).end('{"error":"Not found"}')
  })
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
  const base = `http://127.0.0.1:${String((server.address() as AddressInfo).port)}`
  return { url: base, stop: () => new Promise<void>((resolve) => { server.close(() => { resolve() }); server.closeAllConnections() }) }
}

const profile = join(box.agencyHome, 'profiles', 'default')
const manifestOfProfile = (): { dependencies?: Record<string, string>; agency?: { profile?: { bundles?: string[] } } } => {
  const path = join(profile, 'package.json')
  return existsSync(path) ? JSON.parse(readFileSync(path, 'utf8')) as never : {}
}
const dependencies = (): Record<string, string> => manifestOfProfile().dependencies ?? {}
const selected = (): string[] => manifestOfProfile().agency?.profile?.bundles ?? []
const lockfile = (): string => existsSync(join(profile, 'pnpm-lock.yaml')) ? readFileSync(join(profile, 'pnpm-lock.yaml'), 'utf8') : ''
/** The integrity the profile's lockfile records for `name@version`. */
const locked = (name: string, version: string): string | undefined => new RegExp(`'?${name.replace(/[/@.]/g, '\\$&')}@${version.replace(/\./g, '\\.')}'?:\\n\\s+resolution: \\{integrity: (sha512-[^,}\\s]+)`).exec(lockfile())?.[1]
const modules = (): string[] => existsSync(join(profile, 'node_modules')) ? readdirSync(join(profile, 'node_modules')).sort() : []
const operations = (): string[] => existsSync(join(profile, '.plugin-manager', 'logs')) ? readdirSync(join(profile, '.plugin-manager', 'logs')).sort() : []
/** What a refusal before pnpm runs must leave as it was: the profile's manifest, its lockfile, its node_modules and the plugin manager's operation logs. */
const profileState = (): unknown => ({ manifest: manifestOfProfile(), lock: lockfile(), modules: modules(), operations: operations() })
/** What a run of pnpm that is undone must leave as it was: the profile's manifest and its lockfile. */
const written = (): unknown => ({ manifest: manifestOfProfile(), lock: lockfile() })

interface Asked { code: string; diagnostic: string; approval: Record<string, unknown> & { token: string; command: string; next: string[]; index?: { error?: string; listedIntegrity?: string } } }
const asked = (json: unknown): Asked => (json as { error: Asked }).error

describe('line 13: one plugin by two paths, the built package from the registry and the repository built at install, and what a stranger can do with the first', () => {
  let core: Core
  let index: IndexServer
  let registry: { url: string; stop: () => Promise<void> } | undefined
  const documents: Record<string, unknown> = {}
  const commits = { plugin: '', example: '' }
  let packed: { listed: Packed; other: Packed; third: Packed; newer: Packed; lookalike: Packed; scripted: Packed; swappedShown: Packed; swappedGiven: Packed }

  /** Start the core again with pnpm's registry at `url` (and with agency's index at `indexUrl`, when given). */
  async function restart(url: string | undefined, indexUrl?: string): Promise<void> {
    expect(await stopCore(core, 'SIGINT')).toBe(130)
    if (url !== undefined) Object.assign(box.env, { npm_config_registry: `${url}/`, pnpm_config_registry: `${url}/` })
    if (indexUrl !== undefined) useIndex(box, indexUrl)
    core = await startCore(box)
  }

  /** Serve `tarballs` from a fresh mock registry, the one pnpm's configuration then names. */
  async function serve(...tarballs: Packed[]): Promise<void> {
    await registry?.stop()
    registry = await startRegistry(tarballs)
    await restart(registry.url)
  }

  beforeAll(async () => {
    commits.plugin = pluginRepository()
    commits.example = exampleRepository()
    packed = {
      listed: built('1.0.0', 'the bytes agency\'s index lists'),
      other: built('1.0.0', 'other bytes under the same name and version'),
      third: built('1.0.0', 'a third set of bytes'),
      newer: built('1.1.0', 'a later version'),
      // A stranger's package: the unscoped name the organisation repository declares, claiming that repository.
      lookalike: pack({
        ...Object.fromEntries(['index.mjs', 'cordis.patch.yml'].map(file => [file, readFileSync(join(root, 'packages/agency/bundle/tests/chain/fixtures/example-plugin', file), 'utf8')])),
        'package.json': JSON.stringify({
          name: EXAMPLE.name, version: '1.0.0', description: 'Not the organisation\'s.', type: 'module', main: 'index.mjs', license: 'MIT',
          repository: 'github:agency-agency/example-plugin', scripts: { postinstall: 'node -e "process.exit(0)"' }, agency: { bundle: { patch: './cordis.patch.yml' } },
        }),
      }),
      scripted: pack({
        ...manifest(SCRIPTED, 'scripted-plugin', '1.0.0', { scripts: { postinstall: 'node -e "require(\'node:fs\').writeFileSync(\'postinstall-ran\', \'yes\')"' } }),
        'lib/index.js': code(SCRIPTED, 'scripted-plugin', '1.0.0', '\'the registry\''),
      }),
      swappedShown: pack({ ...manifest(SWAPPED, 'swapped-plugin', '1.0.0'), 'lib/index.js': code(SWAPPED, 'swapped-plugin', '1.0.0', '\'the bytes agency\\\'s index lists\'') }),
      swappedGiven: pack({ ...manifest(SWAPPED, 'swapped-plugin', '1.0.0'), 'lib/index.js': code(SWAPPED, 'swapped-plugin', '1.0.0', '\'other bytes\'') }),
    }
    const version = (at: string, source: string, sha: string, integrity?: string) => ({
      version: at, publishTimestamp: 1, source: { type: 'git', url: source, commit: sha }, ...integrity === undefined ? {} : { package: { type: 'npm', integrity } },
    })
    // As the publisher writes agency's index: an organisation repository whose package is `@agency-agency/<x>` carries `package` on the version a tag lists.
    documents['/index.json'] = indexDocument([
      { name: PLUGIN.name, title: 'Registry plugin', repository: { url: PLUGIN.address }, publisher: 'agency-agency', versions: [version('1.0.0', PLUGIN.address, commits.plugin, packed.listed.integrity)] },
      { name: EXAMPLE.name, title: 'Example plugin', repository: { url: EXAMPLE.address }, publisher: 'agency-agency', versions: [version('1.0.0', EXAMPLE.address, commits.example)] },
      // Listed with its built package although it declares a postinstall script, which the publisher never lists: what a listing allows is asked here.
      { name: SCRIPTED, title: 'Scripted plugin', versions: [version('1.0.0', `${HOST}/agency-agency/scripted-plugin`, 'c'.repeat(40), packed.scripted.integrity)] },
      { name: SWAPPED, title: 'Swapped plugin', versions: [version('1.0.0', `${HOST}/agency-agency/swapped-plugin`, 'd'.repeat(40), packed.swappedShown.integrity)] },
    ], 'agency')
    index = await serveIndex(documents)
    useIndex(box, `${index.url}/index.json`)
    registry = await startRegistry([packed.listed, packed.lookalike, packed.scripted])
    Object.assign(box.env, { npm_config_registry: `${registry.url}/`, pnpm_config_registry: `${registry.url}/` })
    core = await startCore(box)
  })
  afterAll(async () => {
    await stopCore(core, 'SIGKILL')
    await index?.close()
    await registry?.stop()
    box.destroy()
  })

  it('plugin_market.install of a version agency\'s index lists with its built package installs that package in one step, saved as exactly its version', async () => {
    const { json, result } = await ask(box, 'plugin_market.install', PLUGIN.name)
    expect(result.status, result.stdout + result.stderr).toBe(0)
    expect(json).toMatchObject({ bundle: PLUGIN.name, version: '1.0.0', changed: true, application: 'applied' })
    expect(dependencies()[PLUGIN.name]).toBe('1.0.0')
    expect(locked(PLUGIN.name, '1.0.0')).toBe(packed.listed.integrity)
    expect(await verb(box, 'registry-plugin.hello')).toEqual({ version: '1.0.0', builtBy: 'the registry' })
  })

  it('plugin_market.show prints the version\'s built package, its spec and integrity, beside its install target, which stays the repository at the commit', async () => {
    const { json, result } = await ask(box, 'plugin_market.show', PLUGIN.name)
    expect(result.status, result.stderr).toBe(0)
    expect(json).toMatchObject({
      name: PLUGIN.name, shownVersion: '1.0.0', standing: 'first-party',
      versions: [{ version: '1.0.0', install: { spec: pinned(PLUGIN.address, commits.plugin) }, package: { spec: `${PLUGIN.name}@1.0.0`, integrity: packed.listed.integrity } }],
    })
    // A version without `package` shows none.
    expect((await ask(box, 'plugin_market.show', EXAMPLE.name)).json).not.toMatchObject({ versions: [{ package: expect.anything() }] })
  })

  it('after remove_bundle, the same version from its repository at its tag installs in one step, built at install', async () => {
    expect((await ask(box, 'remove_bundle', PLUGIN.name)).result.status).toBe(0)
    expect(await verb(box, 'registry-plugin.hello')).toBeUndefined()
    const { json, result } = await ask(box, 'install_bundle', `${PLUGIN.address}#v1.0.0`)
    expect(result.status, result.stdout + result.stderr).toBe(0)
    expect(json).toMatchObject({ bundle: PLUGIN.name, version: '1.0.0', changed: true, application: 'applied' })
    expect(dependencies()[PLUGIN.name]).toBe(pinned(PLUGIN.address, commits.plugin))
    expect(await verb(box, 'registry-plugin.hello')).toEqual({ version: '1.0.0', builtBy: 'built at install' })
    // While one form is installed, the other is refused as any second install is, in the same words.
    const before = profileState()
    const again = await ask(box, 'install_bundle', `${PLUGIN.name}@1.0.0`)
    expect(again.result.status).toBe(1)
    expect(asked(again.json)).toMatchObject({ code: 'already-installed', diagnostic: ALREADY })
    expect(profileState()).toEqual(before)
    expect((await ask(box, 'remove_bundle', PLUGIN.name)).result.status).toBe(0)
  })

  it('install_bundle of the listed name and version installs it in one step, saved exact; a range is pinned to the version read', async () => {
    for (const spec of [`${PLUGIN.name}@1.0.0`, `${PLUGIN.name}@^1`]) {
      const { json, result } = await ask(box, 'install_bundle', spec)
      expect(result.status, spec + result.stdout + result.stderr).toBe(0)
      expect(json).toMatchObject({ bundle: PLUGIN.name, version: '1.0.0', changed: true, application: 'applied' })
      expect(dependencies()[PLUGIN.name]).toBe('1.0.0')
      expect((await ask(box, 'remove_bundle', PLUGIN.name)).result.status).toBe(0)
    }
  })

  it('a package with only the unscoped name an organisation repository declares is third-party and takes two steps; plugin_market.install of that plugin installs the repository, first-party', async () => {
    const before = profileState()
    const { json, result } = await ask(box, 'install_bundle', `${EXAMPLE.name}@1.0.0`)
    expect(result.status).toBe(1)
    expect(profileState()).toEqual(before)
    const { code, diagnostic, approval } = asked(json)
    expect(code).toBe('approval-required')
    expect(approval).toMatchObject({ standing: 'third-party', kind: 'registry', spec: `${EXAMPLE.name}@1.0.0`, integrity: packed.lookalike.integrity })
    expect(diagnostic.split('\n')).toEqual([
      `${EXAMPLE.name}@1.0.0 is third-party: agency's index does not list this package, so it is installed only once you approve it. Nothing was written.`,
      `${EXAMPLE.name}@1.0.0: Not the organisation's.`,
      'Source: the registry that pnpm\'s configuration names.',
      `Integrity: ${packed.lookalike.integrity}.`,
      'Repository, as the package declares it: github:agency-agency/example-plugin.',
      'License: MIT.',
      'Declares agency.bundle: yes.',
      'Engines: none. Peers: none.',
      'Scripts pnpm could ask to run: postinstall: node -e "process.exit(0)".',
      `agency's index lists a plugin named ${EXAMPLE.name} from ${EXAMPLE.address}; this package is not it.`,
      TRUST,
      `To go ahead, run: agency install_bundle ${EXAMPLE.name}@1.0.0 --approve ${approval.token}`,
    ])
    const git = await ask(box, 'plugin_market.install', EXAMPLE.name)
    expect(git.result.status, git.result.stdout + git.result.stderr).toBe(0)
    expect(git.json).toMatchObject({ bundle: EXAMPLE.name, version: '1.0.0', changed: true, application: 'applied' })
    expect(dependencies()[EXAMPLE.name]).toBe(pinned(EXAMPLE.address, commits.example))
    expect((await ask(box, 'plugin_market.show', EXAMPLE.name)).json).toMatchObject({ standing: 'first-party' })
    expect((await ask(box, 'remove_bundle', EXAMPLE.name)).result.status).toBe(0)
  })

  it('a listing does not allow a package\'s own install scripts: they stay pnpm\'s pending builds, and --approvedBuilds allows them', async () => {
    const before = written()
    const { json, result } = await ask(box, 'plugin_market.install', SCRIPTED)
    expect(result.status).toBe(1)
    // The manager answers changed: the pending build is written to the profile's pnpm-workspace.yaml, as DSH writes it, to be approved.
    expect(json).toMatchObject({ changed: true, application: 'failed', pendingBuilds: [`${SCRIPTED}@1.0.0`] })
    expect(result.stdout + result.stderr).toContain('ERR_PNPM_IGNORED_BUILDS')
    expect(written()).toEqual(before)
    expect(await verb(box, 'scripted-plugin.hello')).toBeUndefined()
    const allowed = await ask(box, 'install_bundle', `${SCRIPTED}@1.0.0`, '--approvedBuilds', `${SCRIPTED}@1.0.0`)
    expect(allowed.result.status, allowed.result.stdout + allowed.result.stderr).toBe(0)
    expect(allowed.json).toMatchObject({ bundle: SCRIPTED, version: '1.0.0', changed: true, application: 'applied' })
    expect(readFileSync(join(profile, 'node_modules', SCRIPTED, 'postinstall-ran'), 'utf8')).toBe('yes')
    expect((await ask(box, 'remove_bundle', SCRIPTED)).result.status).toBe(0)
  })

  it('other bytes under the listed name and version are third-party: two steps, and the answer names the integrity agency\'s index lists and the one the registry gives', async () => {
    await serve(packed.other)
    const before = profileState()
    const { json, result } = await ask(box, 'install_bundle', `${PLUGIN.name}@1.0.0`)
    expect(result.status).toBe(1)
    expect(profileState()).toEqual(before)
    const { code, diagnostic, approval } = asked(json)
    expect(code).toBe('approval-required')
    expect(approval).toMatchObject({ standing: 'third-party', integrity: packed.other.integrity, index: { listedIntegrity: packed.listed.integrity } })
    expect(diagnostic.split('\n')).toEqual(expect.arrayContaining([
      `${PLUGIN.name}@1.0.0 is third-party: agency's index lists other bytes under that name and version, so it is installed only once you approve it. Nothing was written.`,
      `Integrity: ${packed.other.integrity}.`,
      `agency's index lists ${PLUGIN.name}@1.0.0 with the integrity ${packed.listed.integrity}; the registry gives ${packed.other.integrity}.`,
      TRUST, `To go ahead, run: agency install_bundle ${PLUGIN.name}@1.0.0 --approve ${approval.token}`,
    ]))
    // plugin_market.install asks the same, since it hands the listed version to install_bundle.
    expect(asked((await ask(box, 'plugin_market.install', PLUGIN.name)).json)).toMatchObject({ code: 'approval-required', approval: { integrity: packed.other.integrity } })
    expect(await verb(box, 'registry-plugin.hello')).toBeUndefined()
  })

  it('a token printed before the bytes changed again is stale, and installs nothing; the command printed now installs the bytes it names', async () => {
    const { approval } = asked((await ask(box, 'install_bundle', `${PLUGIN.name}@1.0.0`)).json)
    await serve(packed.third)
    const before = profileState()
    const stale = await ask(box, ...approval.next)
    expect(stale.result.status).toBe(1)
    expect(asked(stale.json)).toMatchObject({ code: 'stale-approval', approval: { integrity: packed.third.integrity } })
    expect(asked(stale.json).diagnostic.split('\n')[0]).toBe(`The approval ${approval.token} is stale: it is not the one for ${PLUGIN.name}@1.0.0 as it reads now. Nothing was written.`)
    expect(profileState()).toEqual(before)
    const { json, result } = await ask(box, ...asked(stale.json).approval.next)
    expect(result.status, result.stdout + result.stderr).toBe(0)
    expect(json).toMatchObject({ bundle: PLUGIN.name, version: '1.0.0', changed: true, application: 'applied' })
    expect(locked(PLUGIN.name, '1.0.0')).toBe(packed.third.integrity)
    expect((await ask(box, 'remove_bundle', PLUGIN.name)).result.status).toBe(0)
  })

  it('a listed version the registry no longer serves fails with pnpm\'s words before anything is written, and the core stays up', async () => {
    await serve(packed.newer)
    const before = profileState()
    const { json, result } = await ask(box, 'plugin_market.install', PLUGIN.name)
    expect(result.status).toBe(1)
    expect(asked(json)).toMatchObject({ code: 'operation-error', diagnostic: expect.stringContaining(`No matching version found for ${PLUGIN.name}@1.0.0`) })
    expect(profileState()).toEqual(before)
    expect(alive(core.pid)).toBe(true)
    expect((await agency(box, 'tree')).status).toBe(0)
  })

  it('a registry that does not answer fails with pnpm\'s words before anything is written, and the core stays up', async () => {
    await registry?.stop()
    const before = profileState()
    const { json, result } = await ask(box, 'plugin_market.install', PLUGIN.name)
    expect(result.status).toBe(1)
    expect(asked(json)).toMatchObject({ code: 'operation-error', diagnostic: expect.stringContaining(`GET ${registry?.url ?? ''}/@agency-agency%2Fregistry-plugin: fetch failed`) })
    expect(profileState()).toEqual(before)
    expect(alive(core.pid)).toBe(true)
    expect((await agency(box, 'list_bundles')).status).toBe(0)
  })

  it('a registry that shows the listed bytes to pnpm view and gives pnpm\'s install other ones is undone before the plugin starts, with words that name both integrities', async () => {
    registry = await startSwappingRegistry(SWAPPED, '1.0.0', packed.swappedShown, packed.swappedGiven)
    await restart(registry.url)
    const before = written()
    const { json, result } = await ask(box, 'plugin_market.install', SWAPPED)
    expect(result.status).toBe(1)
    expect(json).toMatchObject({
      changed: false, application: 'failed', error: {
        code: 'unexpected-package',
        diagnostic: `${SWAPPED}@1.0.0 is installed with the integrity ${packed.swappedGiven.integrity} where ${packed.swappedShown.integrity} was expected, so it was undone before it loaded: restored package.json, pnpm-lock.yaml, and node_modules.`,
      },
    })
    expect(written()).toEqual(before)
    expect(selected()).not.toContain(SWAPPED)
    expect(await verb(box, 'swapped-plugin.hello')).toBeUndefined()
    expect((await tree(box)).has(`include:${SWAPPED}`)).toBe(false)
    expect(alive(core.pid)).toBe(true)
    await registry.stop()
  })

  it('with agency\'s index unreachable, the listed registry package is third-party and the answer says the index could not be read; the command it prints installs it', async () => {
    registry = await startRegistry([packed.listed])
    await restart(registry.url, await closedIndex())
    const before = profileState()
    const { json, result } = await ask(box, 'install_bundle', `${PLUGIN.name}@1.0.0`)
    expect(result.status).toBe(1)
    expect(profileState()).toEqual(before)
    const { code, diagnostic, approval } = asked(json)
    expect(code).toBe('approval-required')
    expect(approval.index).toMatchObject({ error: expect.any(String) })
    expect(diagnostic).toMatch(/\nagency's index could not be read \(.+\), so this is treated as third-party\.\n/u)
    const second = await approved(box, 'install_bundle', `${PLUGIN.name}@1.0.0`)
    expect(second.result.status, second.result.stdout + second.result.stderr).toBe(0)
    expect(dependencies()[PLUGIN.name]).toBe('1.0.0')
    expect(await verb(box, 'registry-plugin.hello')).toEqual({ version: '1.0.0', builtBy: 'the registry' })
  })

  it('update_bundle of a registry copy agency\'s index lists moves to the newest version the index lists with its built package, in one step, saved exact; then it is up to date, exit 0', async () => {
    // agency's index now lists 1.1.0 with its built package too; the registry also serves a 1.2.0 the index does not list, and a stranger's package.
    const entry = (documents['/index.json'] as { plugins: { name: string; versions: unknown[] }[] }).plugins.find(plugin => plugin.name === PLUGIN.name)
    entry?.versions.push({ version: '1.1.0', publishTimestamp: 2, source: { type: 'git', url: PLUGIN.address, commit: 'e'.repeat(40) }, package: { type: 'npm', integrity: packed.newer.integrity } })
    await registry?.stop()
    registry = await startRegistry([packed.listed, packed.newer, built('1.2.0', 'a version agency\'s index does not list'), ...strangerPacked()])
    await restart(registry.url, `${index.url}/index.json`)
    // The copy installed while the index could not be read is the listed one, by the integrity the lockfile records.
    expect((await ask(box, 'plugin_market.show', PLUGIN.name)).json).toMatchObject({ installation: { status: 'update-available', installedVersion: '1.0.0', standing: 'first-party' } })
    const { json, result } = await ask(box, 'update_bundle', PLUGIN.name)
    expect(result.status, result.stdout + result.stderr).toBe(0)
    expect(json).toMatchObject({ from: '1.0.0', to: '1.1.0', step: 'install', result: { application: 'applied', version: '1.1.0' } })
    expect(dependencies()[PLUGIN.name]).toBe('1.1.0')
    expect(locked(PLUGIN.name, '1.1.0')).toBe(packed.newer.integrity)
    expect(await verb(box, 'registry-plugin.hello')).toEqual({ version: '1.1.0', builtBy: 'the registry' })
    const before = profileState()
    const again = await agency(box, 'update_bundle', PLUGIN.name)
    expect(again.status, again.stdout + again.stderr).toBe(0)
    expect(again.stdout).toContain(`${PLUGIN.name} is up to date at 1.1.0: no version of ${PLUGIN.name} is newer than 1.1.0 in agency's index`)
    expect(profileState()).toEqual(before)
    expect((await ask(box, 'plugin_market.show', PLUGIN.name)).json).toMatchObject({ installation: { status: 'installed', installedVersion: '1.1.0', standing: 'first-party' } })
  })

  it('no update moves a registry copy to a repository, and the repository form is refused while the registry copy is installed, in the words of any second install', async () => {
    const before = profileState()
    const bySpec = await ask(box, 'update_bundle', PLUGIN.name, '--version', '1.2.0', '--spec', pinned(PLUGIN.address, commits.plugin))
    expect(bySpec.result.status).toBe(1)
    expect(bySpec.result.stdout + bySpec.result.stderr).toContain(`${PLUGIN.name} is installed from a registry: update_bundle takes --version for it, not --spec, since an update never moves a copy to a repository; remove_bundle ${PLUGIN.name}, then install the repository, does. Nothing was written.`)
    expect(profileState()).toEqual(before)
    const git = await ask(box, 'install_bundle', `${PLUGIN.address}#v1.0.0`)
    expect(git.result.status).toBe(1)
    expect(asked(git.json)).toMatchObject({ code: 'already-installed', diagnostic: ALREADY })
    expect(profileState()).toEqual(before)
    expect(dependencies()[PLUGIN.name]).toBe('1.1.0')
  })

  it('update_bundle of a registry copy agency\'s index does not list moves to the newest version its registry lists, through the two steps', async () => {
    const installed = await approved(box, 'install_bundle', `${STRANGER}@1.0.0`)
    expect(installed.result.status, installed.result.stdout + installed.result.stderr).toBe(0)
    const before = profileState()
    const first = await ask(box, 'update_bundle', STRANGER)
    expect(first.result.status).toBe(1)
    expect(profileState()).toEqual(before)
    const { code, diagnostic, approval } = (first.json as { result: { error: Asked } }).result.error
    expect(code).toBe('approval-required')
    expect(approval).toMatchObject({ standing: 'third-party', kind: 'registry', spec: `${STRANGER}@1.1.0`, integrity: strangerPacked()[1]?.integrity })
    expect(diagnostic.split('\n')[0]).toBe(`${STRANGER}@1.1.0 is third-party: agency's index does not list it, so it is installed only once you approve it. Nothing was written.`)
    expect(approval.command).toMatch(new RegExp(`^agency update_bundle ${STRANGER} --version 1\\.1\\.0 (--registry \\S+ )?--approve ${approval.token}$`, 'u'))
    const second = await ask(box, ...approval.next)
    expect(second.result.status, second.result.stdout + second.result.stderr).toBe(0)
    expect(second.json).toMatchObject({ from: '1.0.0', to: '1.1.0', step: 'install', result: { application: 'applied', version: '1.1.0' } })
    expect(dependencies()[STRANGER]).toBe('1.1.0')
    expect(locked(STRANGER, '1.1.0')).toBe(strangerPacked()[1]?.integrity)
    expect(await verb(box, 'stranger-plugin.hello')).toEqual({ version: '1.1.0', builtBy: 'a stranger' })
  })
})
