// Donors: packages/agency/bundle/tests/chain/line-13-index.expected.e2e.ts in this repository (the REAL Worker of services/store under `wrangler dev --local`, the publisher of scripts/store-publish run in this process over a
// stand-in GitHub API and Git repositories reached through `insteadOf`, an agency whose AGENCY_INDEX_URL is the Worker's address) and packages/agency/bundle/tests/chain/line-13-registry.expected.e2e.ts (the plugin offered both ways:
// its repository, built at install, and its built package on the mock npm registry of services/accounts, started from its cli on port 0).
// Changed: new. Proof line 13, the two sides of the index together: the member `package` is written by the REAL publisher (an organisation repository whose package is `@agency-agency/<x>`, the registry a loopback stand-in) to the
// REAL Worker, and read back from the Worker's own address by a fresh agency, which installs the registry form in one step, saved exact and with the integrity the publisher wrote. After `remove_bundle` the same version installs from its
// repository in one step, built at install. Only the generator step (DSH's, run by its own tests) is a stand-in, as in line-13-index. Nothing here reads GitHub or the public npm registry; the Worker needs its own install
// (`pnpm install --frozen-lockfile --dir services/store`: ./check-runtime and scripts/prove do it).
import { execFileSync, spawn, type ChildProcess } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { publish, type Context } from '../../../../../scripts/store-publish.ts'
import { ask, routeGit, sandbox, startCore, stopCore, useIndex, verb, type Core } from '../helper.ts'

const root = fileURLToPath(new URL('../../../../../', import.meta.url))
const accounts = join(root, 'services', 'accounts')
const SECRET = 'a-publish-secret-of-more-than-thirty-two-characters'
const ADDRESS = 'https://git.example.invalid/agency-agency/registry-plugin'
const NAME = '@agency-agency/registry-plugin'

const box = sandbox()
Object.assign(box.env, { GIT_CONFIG_NOSYSTEM: '1' })
const repositoryFolder = join(box.work, 'registry-plugin')
routeGit(box, { [ADDRESS]: repositoryFolder, [`${ADDRESS}.git`]: repositoryFolder })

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

/** The plugin's code: one command, `registry-plugin.hello`, answering its version and which form of the plugin it is. */
const code = (builtBy: string): string => [
  `export const name = '${NAME}'`, 'export const inject = [\'commands\']',
  `export function apply(ctx) { ctx.commands.register({ name: 'registry-plugin.hello', summary: 'Says which form it is.', handler: () => ({ version: '1.0.0', builtBy: ${builtBy} }) }) }`, '',
].join('\n')

/** A package.json and patch for the plugin; no peer on Cordis, so pnpm installs nothing beside it. */
const manifest = (more: Record<string, unknown> = {}): Record<string, string> => ({
  'package.json': JSON.stringify({
    name: NAME, version: '1.0.0', description: 'A plugin offered as a built package and as a repository.', type: 'module', main: 'lib/index.js', exports: { '.': './lib/index.js' },
    files: ['lib', 'cordis.patch.yml'], agency: { bundle: { patch: './cordis.patch.yml' } }, ...more,
  }, null, 2),
  'cordis.patch.yml': `- insert:\n    - id: registry-plugin\n      name: '${NAME}'\n`,
})

/** The repository of the plugin: its source, a `prepare` that builds `lib/index.js` with its dev dependency, and the tag `v1.0.0`; returns the commit. */
function pluginRepository(): string {
  write(repositoryFolder, {
    ...manifest({ scripts: { prepare: 'node build.mjs' }, devDependencies: { 'build-helper': 'file:./tools/build-helper' } }),
    'src/index.js': code('BUILT_BY'),
    'build.mjs': [
      'import { mkdirSync, readFileSync, writeFileSync } from \'node:fs\'', 'import { createRequire } from \'node:module\'',
      'const { stamp } = createRequire(import.meta.url)(\'build-helper\')', 'mkdirSync(\'lib\', { recursive: true })',
      'writeFileSync(\'lib/index.js\', readFileSync(\'src/index.js\', \'utf8\').replace(\'BUILT_BY\', JSON.stringify(stamp)))', '',
    ].join('\n'),
    'tools/build-helper/package.json': JSON.stringify({ name: 'build-helper', version: '1.0.0', main: 'index.js' }),
    'tools/build-helper/index.js': 'exports.stamp = \'built at install\'\n',
    'pnpm-lock.yaml': LOCKFILE, '.gitignore': 'lib/\nnode_modules/\n',
  })
  const git = (...args: string[]): string => execFileSync('git', args, { cwd: repositoryFolder, env: box.env, encoding: 'utf8' }).trim()
  git('init', '--quiet', '--initial-branch=main')
  git('add', '--all')
  git('-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', '-c', 'commit.gpgsign=false', 'commit', '--quiet', '-m', 'fixture')
  git('tag', 'v1.0.0')
  return git('rev-parse', 'HEAD')
}

/** The built package, as npm packs it, and the integrity a registry gives for it. */
function builtPackage(): { path: string; integrity: string } {
  const stage = join(box.work, 'pack')
  write(join(stage, 'package'), { ...manifest(), 'lib/index.js': code('\'the registry\'') })
  const path = join(stage, 'package.tgz')
  execFileSync('tar', ['-czf', path, '-C', stage, 'package'])
  return { path, integrity: `sha512-${createHash('sha512').update(readFileSync(path)).digest('base64')}` }
}

/** The mock npm registry of services/accounts serving the tarball (line-13-registry.expected.e2e.ts `startRegistry`). */
async function startRegistry(tarball: string): Promise<{ url: string; stop: () => Promise<void> }> {
  const child = spawn(process.execPath, [join(accounts, 'packages', 'mock-providers', 'src', 'cli.ts'), '--registry-port', '0', '--package', tarball], {
    cwd: join(accounts, 'packages', 'mock-providers'), env: { ...process.env, HOME: box.home }, stdio: ['ignore', 'pipe', 'pipe'],
  })
  const url = await new Promise<string>((resolve, reject) => {
    let said = ''
    child.stdout.on('data', (chunk: Buffer) => {
      said += chunk.toString('utf8')
      const line = said.split('\n').find(text => text.startsWith('{') && text.endsWith('}'))
      if (line !== undefined) resolve((JSON.parse(line) as { registry: { url: string } }).registry.url)
    })
    child.once('exit', (exit) => { reject(new Error(`the mock registry exited ${String(exit)} before it said where it listens: ${said}`)) })
  })
  return { url, stop: () => stopChild(child) }
}

async function stopChild(child: ChildProcess): Promise<void> {
  if (child.exitCode !== null || child.signalCode !== null) return
  const done = new Promise<void>(resolve => child.once('exit', () => { resolve() }))
  child.kill('SIGTERM')
  const timer = setTimeout(() => { child.kill('SIGKILL') }, 5000)
  await done
  clearTimeout(timer)
}

/** The Worker of services/store as its launcher starts it: loopback, a local KV in `state`, the secret handed over in the environment. */
async function startWorker(state: string): Promise<{ url: string; stop: () => Promise<void> }> {
  const child = spawn('bash', ['scripts/dev.sh'], {
    cwd: join(root, 'services', 'store'), stdio: ['ignore', 'pipe', 'pipe'],
    env: { ...process.env, HOME: box.home, PORT: '0', STORE_STATE_DIR: state, STORE_PUBLISH_SECRET: SECRET },
  })
  const url = await new Promise<string>((resolve, reject) => {
    let said = ''
    child.stderr.on('data', (chunk: Buffer) => { said += chunk.toString('utf8') })
    child.stdout.on('data', (chunk: Buffer) => {
      said += chunk.toString('utf8')
      const line = said.split('\n').find(text => text.startsWith('{') && text.endsWith('}'))
      if (line !== undefined) resolve((JSON.parse(line) as { url: string }).url)
    })
    child.once('exit', (exit) => { reject(new Error(`the store Worker exited ${String(exit)} before it said where it listens (is services/store installed?):\n${said}`)) })
  })
  return { url, stop: () => stopChild(child) }
}

/** GitHub's API as a stand-in: the organisation's public repositories. */
async function githubApi(listed: string[]): Promise<{ url: string; server: Server }> {
  const server = createServer((request, response) => {
    response.writeHead(200, { 'content-type': 'application/json' })
    response.end(request.url?.startsWith('/orgs/agency-agency/repos') === true && !request.url.includes('page=2') ? JSON.stringify(listed.map(html_url => ({ html_url }))) : '[]')
  })
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
  return { url: `http://127.0.0.1:${String((server.address() as AddressInfo).port)}`, server }
}

const profile = join(box.agencyHome, 'profiles', 'default')
const manifestOfProfile = (): { dependencies?: Record<string, string> } => {
  const path = join(profile, 'package.json')
  return existsSync(path) ? JSON.parse(readFileSync(path, 'utf8')) as never : {}
}
const dependency = (): string | undefined => manifestOfProfile().dependencies?.[NAME]
/** The integrity the profile's lockfile records for the plugin at 1.0.0. */
const locked = (): string | undefined => /@agency-agency\/registry-plugin@1\.0\.0'?:\n\s+resolution: \{integrity: (sha512-[^,}\s]+)/.exec(readFileSync(join(profile, 'pnpm-lock.yaml'), 'utf8'))?.[1]

describe('line 13: the publisher writes the registry form to the Worker, and an agency that reads the Worker installs it, then the repository form', () => {
  let worker: Awaited<ReturnType<typeof startWorker>>
  let registry: Awaited<ReturnType<typeof startRegistry>>
  let github: Awaited<ReturnType<typeof githubApi>>
  let core: Core | undefined
  let commit = ''
  let packed: ReturnType<typeof builtPackage>
  let index = ''
  const lines: string[] = []

  const context = (): Context => ({
    git: { transports: ['file'], timeoutMs: 30000 },
    log: (line) => { lines.push(line) },
    registry: `${registry.url}/`,
    env: { GITHUB_API_URL: github.url, AGENCY_STORE_URL: worker.url, STORE_PUBLISH_SECRET: SECRET },
    // The generator is DSH's, run by its own tests; here it is the step that names the plugin at the tagged commit, as line-13-index does.
    generate: (_sources, output) => {
      writeFileSync(output, JSON.stringify({
        format: 1, title: 'agency',
        plugins: [{ name: NAME, title: 'Registry plugin', description: 'The registry plugin.', versions: [{ version: '1.0.0', publishTimestamp: 1, source: { type: 'git', url: ADDRESS, commit } }] }],
      }))
      return 0
    },
  })
  /** The publisher runs in this process; Git reads the repositories through the sandbox's `insteadOf` file. */
  async function inSandbox<T>(run: () => Promise<T>): Promise<T> {
    const before = { HOME: process.env.HOME, XDG_CONFIG_HOME: process.env.XDG_CONFIG_HOME }
    process.env.HOME = box.home
    process.env.XDG_CONFIG_HOME = box.env.XDG_CONFIG_HOME!
    try { return await run() } finally {
      for (const [name, value] of Object.entries(before)) { if (value === undefined) delete process.env[name]; else process.env[name] = value }
    }
  }

  beforeAll(async () => {
    commit = pluginRepository()
    packed = builtPackage()
    registry = await startRegistry(packed.path)
    Object.assign(box.env, { npm_config_registry: `${registry.url}/`, pnpm_config_registry: `${registry.url}/` })
    github = await githubApi([ADDRESS])
    worker = await startWorker(join(box.work, 'store-state'))
  })
  afterAll(async () => {
    await stopCore(core, 'SIGKILL')
    await worker?.stop()
    await registry?.stop()
    await new Promise<void>(resolve => github?.server.close(() => { resolve() }))
    box.destroy()
  })

  it('the publisher lists the plugin with the registry form and writes it to the Worker, which serves those bytes', async () => {
    const result = await inSandbox(async () => publish(context()))
    expect(result, lines.join('\n')).toMatchObject({ code: 0, listed: [ADDRESS] })
    expect(lines.join('\n')).toContain(`listed ${NAME} 1.0.0 with its registry form (${packed.integrity})`)
    index = await (await fetch(`${worker.url}/index.json`, { redirect: 'error' })).text()
    expect(index).toBe(result.index)
    const [plugin] = (JSON.parse(index) as { plugins: { name: string; versions: { version: string; source: { commit: string }; package?: unknown }[] }[] }).plugins
    expect(plugin?.name).toBe(NAME)
    expect(plugin?.versions[0]).toMatchObject({ version: '1.0.0', source: { commit }, package: { type: 'npm', integrity: packed.integrity } })
    // The member is exactly these two keys, in this order: what the client believes and nothing else.
    expect(JSON.stringify(plugin?.versions[0]?.package)).toBe(`{"type":"npm","integrity":"${packed.integrity}"}`)
  })

  it('a fresh agency pointed at the Worker and the registry shows the version\'s built package and installs it in one step, saved exact, with the integrity the publisher wrote', async () => {
    useIndex(box, `${worker.url}/index.json`)
    core = await startCore(box)
    const shown = await ask(box, 'plugin_market.show', NAME)
    expect(shown.result.status, shown.result.stderr).toBe(0)
    expect(shown.json).toMatchObject({ name: NAME, standing: 'first-party', versions: [{ version: '1.0.0', package: { spec: `${NAME}@1.0.0`, integrity: packed.integrity } }] })
    const { json, result } = await ask(box, 'plugin_market.install', NAME)
    expect(result.status, result.stdout + result.stderr).toBe(0)
    expect(json).toMatchObject({ bundle: NAME, version: '1.0.0', changed: true, application: 'applied' })
    expect(dependency()).toBe('1.0.0')
    expect(locked()).toBe(packed.integrity)
    expect(await verb(box, 'registry-plugin.hello')).toEqual({ version: '1.0.0', builtBy: 'the registry' })
    const status = await ask(box, 'status')
    expect(JSON.stringify(status.json)).not.toContain('third-party')
  })

  it('after remove_bundle, the same version installs from its repository at its tag in one step, built at install', async () => {
    expect((await ask(box, 'remove_bundle', NAME)).result.status).toBe(0)
    expect(await verb(box, 'registry-plugin.hello')).toBeUndefined()
    const { json, result } = await ask(box, 'install_bundle', `${ADDRESS}#v1.0.0`)
    expect(result.status, result.stdout + result.stderr).toBe(0)
    expect(json).toMatchObject({ bundle: NAME, version: '1.0.0', changed: true, application: 'applied' })
    expect(dependency()).toBe(`git+${ADDRESS}.git#${commit}`)
    expect(await verb(box, 'registry-plugin.hello')).toEqual({ version: '1.0.0', builtBy: 'built at install' })
  })
})
