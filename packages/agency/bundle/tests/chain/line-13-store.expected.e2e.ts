// Donors: packages/agency/bundle/tests/chain/line-05-manage.expected.e2e.ts and line-09-store.expected.e2e.ts in this repository (the built launcher in a scratch home, a Git package in a scratch
// repository reached through `insteadOf`, an index in DSH's format on loopback, the profile's package.json read after an install) and packages/agency/bundle/tests/service.ts `startStack` (the mock npm
// registry of services/accounts/packages/mock-providers, started from its cli on port 0, serving a fixture packed as npm packs it); Orca skill-guides/orca-cli/references/plugins.md:158-180 for what the
// two steps of a third-party install answer.
// Changed: new. The plugin store's command layer, as a person meets it with the built `agency`: pointing at a repository agency's index lists installs it pinned to a commit; pointing at one it does
// not list answers with the facts, the trust sentence and one exact command, and installs nothing until that command is run; a package that declares only `dsh.bundle`, from Git or from a registry,
// is refused before pnpm installs anything; `update_bundle` moves a listed plugin to the newest version the index lists; with the index unreachable the core starts and the other commands work.
// Proof line 13 (README.md, "What is proved"): the plugin store. A fresh home names agency's index with no setup; the store verbs list what that index lists, show one entry
// (publisher, licence, repository, commit, long description) and install it through install_bundle in one step; the store's rules,
// which refuse an entry with a path, an engine range or no full commit (scripts/store-index).
// The index, the repositories and the registry are stand-ins on this machine: nothing here reads GitHub or the public npm registry. `owner/repo` is GitHub's own spelling, which pnpm fetches from
// GitHub, so it is seen in packages/agency/plugin-commands/tests/addresses.spec.ts (pinned to `github:owner/repo#<commit>`) and against the real repository by hand, not here.
import { execFileSync, spawn } from 'node:child_process'
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { AGENCY_INDEX_URL } from '@agency-agency/repo-facts'
import { indexDocument, serveIndex, type IndexServer } from '../../../store-verbs/tests/stand-in.ts'
import { checkIndex, describeProblem } from '../../../../../scripts/store-index.ts'
import { agency, alive, approved, ask, closedIndex, fixtures, routeGit, sandbox, startCore, stopCore, tree, useIndex, verb, type Core } from '../helper.ts'

const own = fixtures
const root = fileURLToPath(new URL('../../../../../', import.meta.url))
const accounts = join(root, 'services', 'accounts')

/** DSH's `installTrust`, verbatim, as the answer must print it. */
const TRUST = 'Plugins run on this machine with your permissions. Make sure you trust where this one comes from.'

const EXAMPLE = 'https://git.example.invalid/agency-agency/example-plugin'
const UNLISTED = 'https://git.example.invalid/acme/addon'
const DSH = 'https://git.example.invalid/acme/dsh-only-plugin'
const FAULTY = 'https://git.example.invalid/acme/faulty'
const pinned = (address: string, commit: string): string => `git+${address}.git#${commit}`

const box = sandbox()
Object.assign(box.env, { GIT_CONFIG_NOSYSTEM: '1' })
const folders = { example: join(box.work, 'example-plugin'), unlisted: join(box.work, 'addon'), dsh: join(box.work, 'dsh-only-plugin'), faulty: join(box.work, 'faulty') }
routeGit(box, Object.fromEntries([[EXAMPLE, folders.example], [UNLISTED, folders.unlisted], [DSH, folders.dsh], [FAULTY, folders.faulty]].flatMap(([address, folder]) => [[address, folder], [`${address}.git`, folder]])))

/** A repository in `folder` holding a copy of `fixture`; `commit` commits what is there now and returns the commit. */
function repository(folder: string, fixture: string): { commit: () => string; edit: (file: string, from: string, to: string) => void; tag: (name: string, annotated: boolean) => string } {
  mkdirSync(folder, { recursive: true })
  cpSync(fixture, folder, { recursive: true })
  const git = (...args: string[]): string => execFileSync('git', args, { cwd: folder, env: box.env, encoding: 'utf8' }).trim()
  git('init', '--initial-branch=main')
  return {
    commit: () => {
      git('add', '.')
      git('-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', '-c', 'commit.gpgsign=false', 'commit', '-m', 'fixture')
      return git('rev-parse', 'HEAD')
    },
    edit: (file, from, to) => { writeFileSync(join(folder, file), readFileSync(join(folder, file), 'utf8').replace(from, to)) },
    /** Tag HEAD; an annotated tag is an object of its own, so what the tag names is not the commit. Returns what the tag names. */
    tag: (name, annotated) => {
      if (annotated) git('-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', '-c', 'tag.gpgsign=false', 'tag', '-a', name, '-m', name)
      else git('tag', name)
      return git('rev-parse', name)
    },
  }
}

/** The mock npm registry of services/accounts serving `fixture`, packed as npm packs it. */
async function startRegistry(fixture: string): Promise<{ url: string; stop: () => Promise<void> }> {
  const stage = join(box.work, 'pack')
  cpSync(fixture, join(stage, 'package'), { recursive: true })
  const tarball = join(box.work, 'package.tgz')
  execFileSync('tar', ['-czf', tarball, '-C', stage, 'package'])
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

const profile = join(box.agencyHome, 'profiles', 'default')
const dependencies = (): Record<string, string> => {
  const path = join(profile, 'package.json')
  return existsSync(path) ? (JSON.parse(readFileSync(path, 'utf8')) as { dependencies?: Record<string, string> }).dependencies ?? {} : {}
}
const modules = (): string[] => existsSync(join(profile, 'node_modules')) ? readdirSync(join(profile, 'node_modules')).sort() : []
/** The plugin manager's operation logs: one per pnpm run it started. */
const operations = (): string[] => existsSync(join(profile, '.plugin-manager', 'logs')) ? readdirSync(join(profile, '.plugin-manager', 'logs')).sort() : []
/** What a run of the plugin manager would change: the profile's dependencies, its node_modules and the operation logs. */
const profileState = (): unknown => ({ dependencies: dependencies(), modules: modules(), operations: operations() })

interface Asked { code: string; diagnostic: string; dsh?: unknown; approval: Record<string, unknown> & { token: string; command: string; next: string[]; index?: { error?: string } } }

describe('line 13: the plugin store from the command line: agency\'s index, pointing at a repository, third-party plugins, DSH plugins, updates, the index\'s rules', () => {
  let core: Core
  let index: IndexServer
  let registry: { url: string; stop: () => Promise<void> }
  const documents: Record<string, unknown> = {}
  const shas = { example: [] as string[], unlisted: '', faulty: '' }
  const example = repository(folders.example, join(own, 'example-plugin'))
  const listedVersion = (version: string, commit: string) => ({ version, publishTimestamp: 1, source: { type: 'git', url: EXAMPLE, commit } })

  beforeAll(async () => {
    shas.example.push(example.commit())
    shas.unlisted = repository(folders.unlisted, join(fixtures, 'git-addon')).commit()
    repository(folders.dsh, join(own, 'dsh-only')).commit()
    shas.faulty = repository(folders.faulty, join(fixtures, 'throws')).commit()
    // As scripts/store-index writes agency's index: the members it adds from package.json beside the generator's own.
    documents['/index.json'] = indexDocument([{
      name: 'agency-example-plugin', title: 'Example plugin', description: 'The smallest agency plugin.', repository: { url: EXAMPLE },
      versions: [listedVersion('1.0.0', shas.example[0]!)], publisher: 'agency-agency', license: 'MIT',
    }], 'agency')
    index = await serveIndex(documents)
    registry = await startRegistry(join(own, 'dsh-only'))
    // agency's own index, for standing and the store verbs' default, is the stand-in: AGENCY_INDEX_URL, read when the core starts.
    useIndex(box, `${index.url}/index.json`)
    core = await startCore(box)
  })
  afterAll(async () => {
    await stopCore(core, 'SIGKILL')
    await index?.close()
    await registry?.stop()
    box.destroy()
  })

  it('a fresh home names agency\'s index with no setup', async () => {
    const { json, result } = await ask(box, 'plugin_market.list_indexes')
    expect(result.status).toBe(0)
    expect((json as { url: string }[]).map(listed => listed.url)).toEqual([AGENCY_INDEX_URL])
  })

  it('with agency\'s index at a stand-in, the store lists its plugin with no index named, and plugin_market.install installs it in one step, pinned to the commit', async () => {
    // The one variable moves agency's index: the market's list is not touched (it still names the shipped address, which the stand-in is not), and the verbs read the stand-in.
    const listed = await ask(box, 'plugin_market.list_plugins')
    expect(listed.result.status, listed.result.stderr).toBe(0)
    expect((listed.json as { entries: { name: string }[] }).entries.map(entry => entry.name)).toEqual(['agency-example-plugin'])
    const { json, result } = await ask(box, 'plugin_market.install', 'agency-example-plugin')
    expect(result.status, result.stdout + result.stderr).toBe(0)
    expect(json).toMatchObject({ bundle: 'agency-example-plugin', version: '1.0.0', changed: true, application: 'applied' })
    expect(dependencies()['agency-example-plugin']).toBe(pinned(EXAMPLE, shas.example[0]!))
    expect(await verb(box, 'example.hello')).toEqual({ hello: 'agency', version: '1.0.0' })
  })

  it('plugin_market.show prints the entry with its standing, publisher, licence, repository, commit and long description', async () => {
    const { json, result } = await ask(box, 'plugin_market.show', 'agency-example-plugin')
    expect(result.status, result.stderr).toBe(0)
    expect(json).toMatchObject({
      name: 'agency-example-plugin', shownVersion: '1.0.0', standing: 'first-party', repository: { url: EXAMPLE },
      versions: [{ version: '1.0.0', source: { commit: shas.example[0] }, install: { spec: pinned(EXAMPLE, shas.example[0]!) } }],
      optional: { publisher: 'agency-agency', license: 'MIT' }, detail: { status: 'found', origin: 'readme' },
    })
    expect((json as { detail: { markdown: string } }).detail.markdown).toContain('The smallest agency plugin: one row that registers one command.')
    expect((await agency(box, 'plugin_market.show', 'nothing')).status).toBe(1)
    // The next cases install the same plugin by pointing at its repository.
    expect((await ask(box, 'remove_bundle', 'agency-example-plugin')).result.status).toBe(0)
    expect(await verb(box, 'example.hello')).toBeUndefined()
  })

  it('the store\'s rules pass an entry pinned to a full commit at a repository root, and refuse an entry with a path, an engine range or no full commit', () => {
    const address = 'https://github.com/agency-agency/example-plugin'
    const served = JSON.stringify({
      format: 1, title: 'agency', metadata: { labels: { 'first-party': { title: 'First-party' } } },
      plugins: [{
        name: 'agency-example-plugin', title: 'Example plugin', description: 'The smallest agency plugin.', repository: { url: address },
        versions: [{ version: '1.0.0', publishTimestamp: 1, source: { type: 'git', url: address, commit: '9437b7ea94b0330167e37bca0ae2f855606e00cf' } }],
        publisher: 'agency-agency', license: 'MIT', metadata: { labels: ['first-party'] },
      }],
    })
    expect(checkIndex(served).map(describeProblem)).toEqual([])
    const broken = (change: (version: Record<string, unknown>) => void): string[] => {
      const copy = structuredClone(JSON.parse(served) as { plugins: { versions: Record<string, unknown>[] }[] })
      change(copy.plugins[0]!.versions[0]!)
      return checkIndex(JSON.stringify(copy)).map(describeProblem)
    }
    expect(broken(version => { (version.source as Record<string, unknown>).path = 'packages/x' })).toContainEqual(expect.stringMatching(/^store-index: agency-example-plugin: root: /))
    expect(broken(version => { version.engines = { agency: '^1.0.0' } })).toContainEqual(expect.stringMatching(/^store-index: agency-example-plugin: no-engines: /))
    expect(broken(version => { (version.source as Record<string, unknown>).commit = '9437b7e' })).toContainEqual(expect.stringMatching(/^store-index: index: parse: /))
  })

  it('pointing at a repository agency\'s index lists installs it in one step, pinned to the commit, and its command answers', async () => {
    const { json, result } = await ask(box, 'install_bundle', EXAMPLE)
    expect(result.status, result.stdout + result.stderr).toBe(0)
    expect(json).toMatchObject({ bundle: 'agency-example-plugin', version: '1.0.0', changed: true, application: 'applied' })
    expect(dependencies()['agency-example-plugin']).toBe(pinned(EXAMPLE, shas.example[0]!))
    expect(await verb(box, 'example.hello')).toEqual({ hello: 'agency', version: '1.0.0' })
  })

  it('pointing at the same repository at its branch installs the same commit', async () => {
    expect((await ask(box, 'remove_bundle', 'agency-example-plugin')).result.status).toBe(0)
    expect(await verb(box, 'example.hello')).toBeUndefined()
    const { json, result } = await ask(box, 'install_bundle', `${EXAMPLE}#main`)
    expect(result.status, result.stdout + result.stderr).toBe(0)
    expect(json).toMatchObject({ bundle: 'agency-example-plugin', version: '1.0.0', changed: true, application: 'applied' })
    expect(dependencies()['agency-example-plugin']).toBe(pinned(EXAMPLE, shas.example[0]!))
    expect(await verb(box, 'example.hello')).toEqual({ hello: 'agency', version: '1.0.0' })
  })

  it('pointing at a repository by an annotated tag installs the commit the tag leads to, not the tag object', async () => {
    expect((await ask(box, 'remove_bundle', 'agency-example-plugin')).result.status).toBe(0)
    const named = example.tag('v1.0.0', true)
    expect(named, 'an annotated tag names an object of its own').not.toBe(shas.example[0])
    const { json, result } = await ask(box, 'install_bundle', `${EXAMPLE}#v1.0.0`)
    expect(result.status, result.stdout + result.stderr).toBe(0)
    expect(json).toMatchObject({ bundle: 'agency-example-plugin', version: '1.0.0', changed: true, application: 'applied' })
    expect(dependencies()['agency-example-plugin']).toBe(pinned(EXAMPLE, shas.example[0]!))
  })

  it('a short commit is refused with a line asking for the full one, and nothing is written', async () => {
    const before = profileState()
    const { result } = await ask(box, 'install_bundle', `${EXAMPLE}#${shas.example[0]!.slice(0, 7)}`)
    expect(result.status).toBe(1)
    expect(result.stdout + result.stderr).toContain('give the full 40-character commit')
    expect(profileState()).toEqual(before)
  })

  it('pointing at a repository the index does not list exits non-zero, installs nothing and prints the facts, the trust sentence and one exact command', async () => {
    const before = profileState()
    const { json, result } = await ask(box, 'install_bundle', UNLISTED)
    expect(result.status).toBe(1)
    expect(profileState()).toEqual(before)
    expect(json).toMatchObject({ changed: false, application: 'failed', stage: 'install', target: UNLISTED, error: { code: 'approval-required' } })
    const { diagnostic, approval } = (json as { error: Asked }).error
    expect(approval).toMatchObject({
      standing: 'third-party', kind: 'git', name: 'chain-addon', version: '1.0.0', repository: `${UNLISTED}.git`, publisher: 'acme', commit: shas.unlisted,
      spec: pinned(UNLISTED, shas.unlisted), bundle: true, rows: [{ id: 'chain-addon', name: 'chain-addon' }], scripts: {}, trust: TRUST,
    })
    expect(approval.command).toBe(`agency install_bundle ${pinned(UNLISTED, shas.unlisted)} --branch main --approve ${approval.token}`)
    expect(diagnostic.split('\n')).toEqual(expect.arrayContaining([
      `Source: ${UNLISTED}.git at commit ${shas.unlisted} (default branch main).`, 'Publisher: acme on git.example.invalid.', 'Scripts pnpm could ask to run: none.', TRUST, `To go ahead, run: ${approval.command}`,
    ]))
    expect(await verb(box, 'chain.addon')).toBeUndefined()
  })

  it('the same command with a changed token fails as stale and installs nothing; the command as printed installs it', async () => {
    const { approval } = ((await ask(box, 'install_bundle', UNLISTED)).json as { error: Asked }).error
    const before = profileState()
    const changed = approval.next.map(word => word === approval.token ? `ap1-${'0'.repeat(32)}` : word)
    const stale = await ask(box, ...changed)
    expect(stale.result.status).toBe(1)
    expect(stale.json).toMatchObject({ changed: false, error: { code: 'stale-approval', approval: { token: approval.token, commit: shas.unlisted } } })
    expect(profileState()).toEqual(before)

    const { json, result } = await ask(box, ...approval.next)
    expect(result.status, result.stdout + result.stderr).toBe(0)
    expect(json).toMatchObject({ bundle: 'chain-addon', version: '1.0.0', changed: true, application: 'applied' })
    expect(dependencies()['chain-addon']).toBe(pinned(UNLISTED, shas.unlisted))
    expect(await verb(box, 'chain.addon')).toEqual({ version: '1.0.0' })
  })

  it('a package from Git that declares only dsh.bundle is refused before pnpm runs, saying it is a DSH plugin and what agency lacks', async () => {
    const before = profileState()
    const { json, result } = await ask(box, 'install_bundle', DSH)
    expect(result.status).toBe(1)
    expect(json).toMatchObject({ changed: false, application: 'failed', error: { code: 'not-bundle' } })
    const { diagnostic, dsh } = (json as { error: Asked }).error
    expect(dsh).toEqual([{ name: '@deepseek-ai/dsh-agent', agency: null }, { name: '@deepseek-ai/dsh-plugin-manager', agency: '@agency-agency/plugin-manager' }])
    expect(diagnostic).toBe([
      'dsh-only-plugin@0.2.0 is a DSH plugin: it declares dsh.bundle and no agency.bundle, so agency does not install it. Nothing was written.',
      'The DSH packages it names: @deepseek-ai/dsh-agent (agency has no such package), @deepseek-ai/dsh-plugin-manager (agency has it as @agency-agency/plugin-manager).',
      'It is built for DSH. An agency plugin is a package of its own that declares agency.bundle in its package.json; what one must contain: https://github.com/agency-agency/agency/blob/main/docs/store.md#what-a-plugin-repository-must-contain',
    ].join('\n'))
    expect(profileState()).toEqual(before)
  })

  it('a package from a registry that declares only dsh.bundle is refused the same way, from what the registry says, before pnpm installs anything', async () => {
    const before = profileState()
    const { json, result } = await ask(box, 'install_bundle', 'dsh-only-plugin', '--registry', registry.url)
    expect(result.status).toBe(1)
    expect(json).toMatchObject({ changed: false, application: 'failed', error: { code: 'not-bundle' } })
    const { diagnostic, dsh } = (json as { error: Asked }).error
    expect(dsh).toEqual([{ name: '@deepseek-ai/dsh-agent', agency: null }, { name: '@deepseek-ai/dsh-plugin-manager', agency: '@agency-agency/plugin-manager' }])
    expect(diagnostic.split('\n')[0]).toBe('dsh-only-plugin@0.2.0 is a DSH plugin: it declares dsh.bundle and no agency.bundle, so agency does not install it. Nothing was written.')
    expect(profileState()).toEqual(before)
  })

  it('update_bundle of a listed plugin answers up to date while the index lists nothing newer', async () => {
    const { json, result } = await ask(box, 'update_bundle', 'agency-example-plugin')
    expect(result).toMatchObject({ status: 0, stderr: '' })
    expect(json).toEqual({ name: 'agency-example-plugin', installed: '1.0.0', upToDate: true, message: 'agency-example-plugin is up to date at 1.0.0: no version of agency-example-plugin is newer than 1.0.0 in agency\'s index' })
    expect(await verb(box, 'example.hello')).toEqual({ hello: 'agency', version: '1.0.0' })
  })

  it('update_bundle moves a listed plugin to the newer version the index lists, in one step, without a restart', async () => {
    example.edit('package.json', '"version": "1.0.0"', '"version": "1.1.0"')
    example.edit('index.mjs', "VERSION = '1.0.0'", "VERSION = '1.1.0'")
    shas.example.push(example.commit())
    documents['/index.json'] = indexDocument([{
      name: 'agency-example-plugin', title: 'Example plugin', description: 'The smallest agency plugin.',
      versions: [listedVersion('1.1.0', shas.example[1]!), listedVersion('1.0.0', shas.example[0]!)],
    }], 'agency')
    const { json, result } = await ask(box, 'update_bundle', 'agency-example-plugin')
    expect(result.status, result.stdout + result.stderr).toBe(0)
    expect(json).toMatchObject({ from: '1.0.0', to: '1.1.0', step: 'install', result: { changed: true, application: 'applied', bundle: 'agency-example-plugin', version: '1.1.0' } })
    expect(dependencies()['agency-example-plugin']).toBe(pinned(EXAMPLE, shas.example[1]!))
    expect(await verb(box, 'example.hello')).toEqual({ hello: 'agency', version: '1.1.0' })
    expect(alive(core.pid)).toBe(true)
  })

  it('with agency\'s index unreachable, a repository it lists is third-party and the answer says the index could not be read; the core and the other commands go on', async () => {
    const dead = await closedIndex()
    // The core reads agency's index address when it starts: it is started again with one that nothing answers.
    expect(await stopCore(core, 'SIGINT')).toBe(130)
    useIndex(box, dead)
    core = await startCore(box)
    const before = profileState()
    const { json, result } = await ask(box, 'install_bundle', `${EXAMPLE}#${shas.example[0]!}`)
    expect(result.status).toBe(1)
    const { code, diagnostic, approval } = (json as { error: Asked }).error
    expect(code).toBe('approval-required')
    expect(approval.index).toMatchObject({ url: dead, error: expect.any(String) })
    expect(diagnostic).toContain('agency\'s index could not be read (')
    expect(diagnostic).toContain('so this is treated as third-party.')
    expect(profileState()).toEqual(before)
    expect((await tree(box)).get('include:agency-example-plugin')).toMatchObject({ fiberPhase: 'active' })
    expect((await agency(box, 'list_bundles')).status).toBe(0)
    expect(await verb(box, 'example.hello')).toEqual({ hello: 'agency', version: '1.1.0' })
  })

  it('with agency\'s index unreachable, the command the answer printed installs the plugin, which is the second of the two steps', async () => {
    expect((await ask(box, 'remove_bundle', 'agency-example-plugin')).result.status).toBe(0)
    const { json, result, first } = await approved(box, 'install_bundle', `${EXAMPLE}#${shas.example[1]!}`)
    expect(first.result.status).toBe(1)
    expect(result.status, result.stdout + result.stderr).toBe(0)
    expect(json).toMatchObject({ bundle: 'agency-example-plugin', version: '1.1.0', changed: true, application: 'applied' })
    expect(dependencies()['agency-example-plugin']).toBe(pinned(EXAMPLE, shas.example[1]!))
  })

  it('a third-party plugin that throws when it applies leaves the core up while the store is in use: tree names it failed, and the store verbs and the other plugins answer', async () => {
    const { json, result } = await approved(box, 'install_bundle', FAULTY)
    // The install is written and the plugin is on, so it reports `changed`; it says plainly that the plugin did not activate, and exits 1.
    expect(result.status).toBe(1)
    expect(json).toMatchObject({ bundle: 'chain-throws', changed: true, application: 'failed', error: { diagnostic: expect.stringContaining('chain-throws: this plugin fails in apply') } })
    const row = (await tree(box)).get('include:chain-throws')
    expect(row).toMatchObject({ enabled: 'true', fiberPhase: 'failed' })
    expect(row?.diagnostic).toContain('chain-throws: this plugin fails in apply')
    expect(alive(core.pid)).toBe(true)
    expect(core.child.exitCode).toBeNull()
    expect((await agency(box, 'plugin_market.list_indexes')).status).toBe(0)
    expect((await agency(box, 'list_bundles')).status).toBe(0)
    expect(await verb(box, 'chain.addon')).toEqual({ version: '1.0.0' })
    expect(await verb(box, 'example.hello')).toEqual({ hello: 'agency', version: '1.1.0' })
    expect((await ask(box, 'remove_bundle', 'chain-throws')).result.status).toBe(0)
  })

  it('signed out and with the index unreachable, the core starts again and the other commands work', async () => {
    expect(await stopCore(core, 'SIGINT')).toBe(130)
    core = await startCore(box)
    expect(await agency(box, 'status')).toMatchObject({ stdout: 'Logged out.\n', status: 1 })
    expect((await agency(box, 'tree')).status).toBe(0)
    expect(await verb(box, 'example.hello')).toEqual({ hello: 'agency', version: '1.1.0' })
    expect(await verb(box, 'chain.addon')).toEqual({ version: '1.0.0' })
    const { json, result } = await ask(box, 'update_bundle', 'agency-example-plugin')
    // Nothing newer is an answer, not a failure, and it says why it could not look in the index.
    expect(result.status).toBe(0)
    expect(json).toMatchObject({ upToDate: true, message: expect.stringContaining('agency\'s index could not be read') })
  })
})
