// Donors: deepseek-ai/deepseek-harness@841f76d3 packages/boot/plugin-market/tests/market.spec.ts (the market as a service of a Context; `readEntryDetail`'s shapes `found` and `none`) and this package's stand-in.ts (the index server, here serving agency's index with the members agency adds) and verbs.spec.ts (the market as a stand-in with its method signatures).
// Changed: new. The market is a stand-in; agency's index is read for real over loopback; `install_bundle` is a recording stand-in on the command table, because what it does with a spec is the plugin commands' own. A version of agency's index that carries `package` is installed and shown as its registry form; a `package` member the format does not allow, or one in an index that is not agency's, is not believed. The plugin manager and the profile are stand-ins where the copy a profile has is shown: its saved spec, and a lockfile written as pnpm 11 writes it.
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, onTestFinished, vi } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import Commands, { type CommandCall } from '@agency-agency/commands'
import { repository, routeAddresses } from '../../repo-facts/tests/support.ts'
import * as StoreVerbs from '../src/index.ts'
import { indexDocument, listing, serveIndex, type IndexServer } from './stand-in.ts'

const contexts: Context[] = []
const servers: IndexServer[] = []

afterEach(async () => {
  for (const ctx of contexts.splice(0).reverse()) await ctx.fiber.dispose()
  for (const server of servers.splice(0)) await server.close()
  vi.unstubAllEnvs()
})

const call = (): CommandCall => ({ signal: AbortSignal.timeout(5000), notify: () => false })
const commit = 'a'.repeat(40)
const other = 'b'.repeat(40)
const mine = 'https://github.com/agency-agency/widget'
const theirs = 'https://github.com/acme/widget'
const first = (name: string, at = commit) => ({ ...listing(name, '1.0.0', mine, at) as object, publisher: 'agency-agency', license: 'MIT', bugs: 'https://github.com/agency-agency/widget/issues', categories: ['Tools'], changelog: `https://raw.githubusercontent.com/agency-agency/widget/${commit}/CHANGELOG.md`, unrelated: 'dropped' })

/** A listed version as the market answers it: install target, and the version it belongs to. */
const version = (origin: string, at: string, id = '1.0.0') => ({ version: id, install: { spec: `git+${origin}.git#${at}` } })

async function core(options: { documents?: Record<string, unknown>; entries?: Record<string, unknown>; services?: Record<string, unknown> } = {}) {
  const server = await serveIndex(options.documents ?? { '/agency.json': indexDocument([first('widget')]) })
  servers.push(server)
  const agency = `${server.url}/agency.json`
  const entries = options.entries ?? { widget: { name: 'widget', defaultVersion: '1.0.0', versions: [version(mine, commit)] } }
  const market = {
    listIndexes: vi.fn(() => [{ url: agency }]),
    search: vi.fn(async (url: string) => ({ url, entries: [], total: 0, nextOffset: null })),
    entry: vi.fn(async (_url: string, name: string) => entries[name]),
    readEntryDetail: vi.fn(async () => ({ status: 'found' as const, origin: 'readme' as const, markdown: '# Widget\n\nWhat it does.', document: 'doc' })),
  }
  const installs: Record<string, unknown>[] = []
  const ctx = new Context()
  contexts.push(ctx)
  await ctx.plugin(Commands)
  ctx.commands.register({
    name: 'install_bundle', summary: 'stand-in', params: {
      target: { type: 'string', description: 't', positional: true, required: true }, registry: { type: 'string', description: 'r' }, expected: { type: 'json', description: 'e' },
    },
    handler: (params) => { installs.push(params); return { changed: true } },
  })
  ctx.provide('pluginMarket', market as never)
  for (const [key, service] of Object.entries(options.services ?? {})) ctx.provide(key as never, service as never)
  // agency's index is the one AGENCY_INDEX_URL names when the plugin starts, as in a core.
  vi.stubEnv('AGENCY_INDEX_URL', agency)
  await ctx.plugin(StoreVerbs)
  return { ctx, market, server, agency, installs, run: (name: string, params: Record<string, unknown> = {}) => ctx.commands.dispatch(name, params, call()) as Promise<Record<string, any>> }
}

const INTEGRITY = `sha512-${'r'.repeat(86)}==`
/** An entry of agency's index whose versions carry `package`, the registry form, as the publisher writes it, or the member given. */
const withPackage = (name: string, member: unknown = { type: 'npm', integrity: INTEGRITY }, ...versions: [string, string][]) => ({
  ...first(name) as object,
  versions: (versions.length === 0 ? [['1.0.0', commit] as [string, string]] : versions).map(([id, at], position) => ({
    version: id, publishTimestamp: 1, source: { type: 'git', url: mine, commit: at }, ...position === 0 ? { package: member } : {},
  })),
})

const withVersions = (name: string, ...versions: [string, string][]) => ({
  ...first(name) as object,
  versions: versions.map(([id, at]) => ({ version: id, publishTimestamp: 1, source: { type: 'git', url: mine, commit: at } })),
})

describe('plugin_market.show', () => {
  it('shows the entry of agency\'s index, its standing, the members it adds from the raw file, and the long description', async () => {
    const { run, agency, market, server } = await core()
    const shown = await run('plugin_market.show', { name: 'widget' })
    // agency's index is read directly, not through the market's list: the market is asked only for the long description.
    expect(market.entry).not.toHaveBeenCalled()
    expect(server.requests).toContain('/agency.json')
    expect(market.readEntryDetail).toHaveBeenCalledWith(agency, 'widget', '1.0.0', 'en')
    expect(shown).toMatchObject({
      name: 'widget', shownVersion: '1.0.0', defaultVersion: '1.0.0', standing: 'first-party', installation: { status: 'not-installed' },
      versions: [{ version: '1.0.0', install: { spec: `git+${mine}.git#${commit}` }, compatibility: { compatible: true }, update: false }],
    })
    expect(shown.optional).toEqual({
      publisher: 'agency-agency', license: 'MIT', bugs: 'https://github.com/agency-agency/widget/issues', categories: ['Tools'],
      changelog: `https://raw.githubusercontent.com/agency-agency/widget/${commit}/CHANGELOG.md`,
    })
    expect(shown.detail).toEqual({ status: 'found', origin: 'readme', markdown: '# Widget\n\nWhat it does.' })
  })

  it('computes the standing from the repository and commit, whatever the entry says of itself', async () => {
    // The same name in another index, at a commit agency\'s index does not list, and at a repository it does not list.
    const documents = {
      '/agency.json': indexDocument([first('widget')]),
      '/mine.json': indexDocument([listing('widget', '1.0.0', mine, other), listing('lookalike', '1.0.0', theirs, commit)]),
    }
    const { run, server } = await core({ documents, entries: { widget: { name: 'widget', defaultVersion: '1.0.0', versions: [version(mine, other)] }, lookalike: { name: 'lookalike', versions: [version(theirs, commit)] } } })
    expect((await run('plugin_market.show', { name: 'widget', index: `${server.url}/mine.json` })).standing).toBe('third-party')
    expect((await run('plugin_market.show', { name: 'lookalike', index: `${server.url}/mine.json` })).standing).toBe('third-party')
  })

  it('says a listed repository of someone else is listed, not first-party', async () => {
    const documents = { '/agency.json': indexDocument([listing('widget', '1.0.0', theirs, commit)]) }
    const { run } = await core({ documents })
    expect((await run('plugin_market.show', { name: 'widget' })).standing).toBe('listed')
  })

  it('treats nothing as listed, and says why, when agency\'s index cannot be read but a named index can', async () => {
    const { run, server } = await core({ documents: { '/mine.json': indexDocument([listing('widget', '1.0.0', mine, commit)]) }, entries: { widget: { name: 'widget', defaultVersion: '1.0.0', versions: [version(mine, commit)] } } })
    const shown = await run('plugin_market.show', { name: 'widget', index: `${server.url}/mine.json` })
    expect(shown.standing).toBe('third-party')
    expect(shown.standingNote).toMatch(/could not be read.*HTTP 404/)
  })

  it('refuses, saying agency\'s index could not be read, when no index is named and it cannot be', async () => {
    const { run } = await core({ documents: {} })
    await expect(run('plugin_market.show', { name: 'widget' })).rejects.toMatchObject({ code: 'unavailable', message: expect.stringMatching(/agency's index .* could not be read: the index answered HTTP 404/u) })
  })

  it('still shows the entry when the long description cannot be read', async () => {
    const { run, market } = await core()
    market.readEntryDetail.mockRejectedValueOnce(new Error('Git could not read the repository'))
    expect((await run('plugin_market.show', { name: 'widget' })).detail).toEqual({ status: 'unavailable', reason: 'Git could not read the repository' })
  })

  it('reads the README at the pinned commit when the market does not list agency\'s index, and the lifted reader otherwise', async () => {
    const fixture = repository()
    fixture.write({ 'README.md': '# From the commit\n' })
    const at = fixture.commit()
    routeAddresses({ [mine]: fixture }, '[protocol "file"]\n\tallow = always\n')
    const { run, market } = await core({ documents: { '/agency.json': indexDocument([first('widget', at)]) } })
    market.readEntryDetail.mockRejectedValueOnce(Object.assign(new Error('Not a configured index source'), { code: 'plugin-market/unknown-index' }))
    expect((await run('plugin_market.show', { name: 'widget' })).detail).toEqual({ status: 'found', origin: 'readme', markdown: '# From the commit\n' })
    // Any other failure of the market is still reported as it is.
    market.readEntryDetail.mockRejectedValueOnce(new Error('Git could not read the repository'))
    expect((await run('plugin_market.show', { name: 'widget' })).detail).toEqual({ status: 'unavailable', reason: 'Git could not read the repository' })
  })

  it('shows a version asked for, and refuses one the index does not list, naming those it does', async () => {
    const documents = { '/agency.json': indexDocument([withVersions('widget', ['2.0.0', other], ['1.0.0', commit])]) }
    const { run } = await core({ documents })
    expect((await run('plugin_market.show', { name: 'widget', version: '1.0.0' })).shownVersion).toBe('1.0.0')
    expect((await run('plugin_market.show', { name: 'widget' })).shownVersion).toBe('2.0.0')
    await expect(run('plugin_market.show', { name: 'widget', version: '3.0.0' })).rejects.toMatchObject({ code: 'not_found', message: expect.stringContaining('it lists 2.0.0, 1.0.0') })
  })

  it('refuses a plugin the index does not list', async () => {
    const { run, agency } = await core()
    await expect(run('plugin_market.show', { name: 'nothing' })).rejects.toMatchObject({ code: 'not_found', message: `nothing is not listed in ${agency}` })
  })

  it('reads another index when one is named, through the market, taking its members from that file', async () => {
    const documents = { '/agency.json': indexDocument([first('widget')]), '/mine.json': indexDocument([{ ...listing('widget', '1.0.0', theirs, commit) as object, license: 'ISC' }]) }
    const { run, server, market } = await core({ documents, entries: { widget: { name: 'widget', defaultVersion: '1.0.0', versions: [version(theirs, commit)] } } })
    const shown = await run('plugin_market.show', { name: 'widget', index: `${server.url}/mine.json` })
    expect(market.entry).toHaveBeenCalledWith(`${server.url}/mine.json`, 'widget')
    expect(shown.optional).toEqual({ license: 'ISC' })
    expect(shown.standing).toBe('third-party')
  })
})

describe('the registry form of a version agency\'s index lists', () => {
  const NAME = '@agency-agency/widget'
  const listed = (versions: unknown[]) => ({ [NAME]: { name: NAME, defaultVersion: '1.0.0', versions } })

  it('plugin_market.install hands install_bundle the name and version, expected, with no registry, when the version carries package', async () => {
    const { run, installs, market } = await core({ documents: { '/agency.json': indexDocument([withPackage(NAME)]) }, entries: listed([version(mine, commit)]) })
    expect(await run('plugin_market.install', { name: NAME })).toEqual({ changed: true })
    expect(installs).toEqual([{ target: `${NAME}@1.0.0`, expected: { name: NAME, version: '1.0.0' } }])
    expect(market.entry).not.toHaveBeenCalled()
  })

  it('a version without package keeps its Git target, also beside one with it', async () => {
    const documents = { '/agency.json': indexDocument([withPackage(NAME, undefined, ['2.0.0', other], ['1.0.0', commit])]) }
    const { run, installs } = await core({ documents })
    await run('plugin_market.install', { name: NAME, version: '1.0.0' })
    await run('plugin_market.install', { name: NAME, version: '2.0.0' })
    expect(installs).toEqual([
      { target: `git+${mine}.git#${commit}`, expected: { name: NAME, version: '1.0.0' } },
      { target: `${NAME}@2.0.0`, expected: { name: NAME, version: '2.0.0' } },
    ])
  })

  it('a package member the format does not allow is not believed: the Git target is installed and nothing is shown', async () => {
    for (const member of [
      { type: 'npm', integrity: INTEGRITY, registry: 'https://registry.example/' }, { type: 'git', integrity: INTEGRITY }, { type: 'npm', integrity: 'sha1-abc=' }, { type: 'npm' }, 'npm',
    ]) {
      const { run, installs } = await core({ documents: { '/agency.json': indexDocument([withPackage(NAME, member)]) } })
      await run('plugin_market.install', { name: NAME })
      expect(installs, JSON.stringify(member)).toEqual([{ target: `git+${mine}.git#${commit}`, expected: { name: NAME, version: '1.0.0' } }])
      expect((await run('plugin_market.show', { name: NAME })).versions[0], JSON.stringify(member)).not.toHaveProperty('package')
    }
  })

  it('a package member on another owner\'s repository, or on a plugin outside the @agency-agency scope, is not believed: the Git target is installed and nothing is shown', async () => {
    const theirsWithPackage = { ...withPackage(NAME), versions: [{ version: '1.0.0', publishTimestamp: 1, source: { type: 'git', url: theirs, commit }, package: { type: 'npm', integrity: INTEGRITY } }] }
    for (const [name, entry, target] of [[NAME, theirsWithPackage, `git+${theirs}.git#${commit}`], ['widget', withPackage('widget'), `git+${mine}.git#${commit}`]] as const) {
      const { run, installs } = await core({ documents: { '/agency.json': indexDocument([entry]) } })
      await run('plugin_market.install', { name })
      expect(installs, name).toEqual([{ target, expected: { name, version: '1.0.0' } }])
      expect((await run('plugin_market.show', { name })).versions[0], name).not.toHaveProperty('package')
    }
  })

  it('an index that is not agency\'s gives no registry form, whatever its version carries: the market\'s install target is installed', async () => {
    const documents = { '/agency.json': indexDocument([first('widget')]), '/mine.json': indexDocument([withPackage(NAME)]) }
    const { run, installs, server } = await core({ documents, entries: listed([version(mine, commit)]) })
    await run('plugin_market.install', { name: NAME, index: `${server.url}/mine.json` })
    expect(installs).toEqual([{ target: `git+${mine}.git#${commit}`, expected: { name: NAME, version: '1.0.0' } }])
    expect((await run('plugin_market.show', { name: NAME, index: `${server.url}/mine.json` })).versions[0]).not.toHaveProperty('package')
  })

  it('plugin_market.list_versions shows the version\'s package beside its install target too, and an index that is not agency\'s gives none', async () => {
    const documents = { '/agency.json': indexDocument([withPackage(NAME, undefined, ['2.0.0', other], ['1.0.0', commit])]), '/mine.json': indexDocument([withPackage(NAME)]) }
    const { run, server } = await core({ documents, entries: listed([version(mine, commit)]) })
    const versions = (await run('plugin_market.list_versions', { target: NAME })).versions
    expect(versions).toMatchObject([
      { version: '2.0.0', install: { spec: `git+${mine}.git#${other}` }, package: { spec: `${NAME}@2.0.0`, integrity: INTEGRITY } },
      { version: '1.0.0', install: { spec: `git+${mine}.git#${commit}` } },
    ])
    expect(versions[1]).not.toHaveProperty('package')
    expect((await run('plugin_market.list_versions', { target: `${server.url}/mine.json`, name: NAME })).versions[0]).not.toHaveProperty('package')
  })

  it('plugin_market.show prints the version\'s package, its spec and integrity, beside its install target', async () => {
    const { run } = await core({ documents: { '/agency.json': indexDocument([withPackage(NAME, undefined, ['2.0.0', other], ['1.0.0', commit])]) } })
    const shown = await run('plugin_market.show', { name: NAME })
    expect(shown.versions).toMatchObject([
      { version: '2.0.0', install: { spec: `git+${mine}.git#${other}` }, package: { spec: `${NAME}@2.0.0`, integrity: INTEGRITY } },
      { version: '1.0.0', install: { spec: `git+${mine}.git#${commit}` } },
    ])
    expect(shown.versions[1]).not.toHaveProperty('package')
  })
})

describe('the copy the profile has', () => {
  const NAME = '@agency-agency/widget'
  /** A profile folder whose pnpm 11 lockfile records `integrity` for the name at `version`. */
  function profile(version: string, integrity: string): string {
    const dir = mkdtempSync(join(tmpdir(), 'agency-show-profile-'))
    onTestFinished(() => { rmSync(dir, { recursive: true, force: true }) })
    writeFileSync(join(dir, 'pnpm-lock.yaml'), `lockfileVersion: '9.0'\n\npackages:\n\n  '${NAME}@${version}':\n    resolution: {integrity: ${integrity}}\n`)
    return dir
  }
  const having = (source: string, dir: string) => ({
    services: { pluginManager: { listBundles: async () => [{ name: NAME, installed: true, version: '1.0.0', source, update: 'registry' }] }, profileContext: { dir } },
    documents: { '/agency.json': indexDocument([withPackage(NAME)]) },
  })

  it('plugin_market.show gives the installed copy\'s standing: a registry copy by its exact saved version and the integrity its lockfile records', async () => {
    const listedCopy = await core(having(`${NAME}@1.0.0`, profile('1.0.0', INTEGRITY)))
    expect(await listedCopy.run('plugin_market.show', { name: NAME })).toMatchObject({ standing: 'first-party', installation: { status: 'installed', installedVersion: '1.0.0', standing: 'first-party' } })
    // Other bytes under the listed name and version: the version shown is first-party, the copy installed is not.
    const otherBytes = await core(having(`${NAME}@1.0.0`, profile('1.0.0', `sha512-${'o'.repeat(86)}==`)))
    expect(await otherBytes.run('plugin_market.show', { name: NAME })).toMatchObject({ standing: 'first-party', installation: { standing: 'third-party' } })
    // A range names no exact version.
    const ranged = await core(having(`${NAME}@^1.0.0`, profile('1.0.0', INTEGRITY)))
    expect(await ranged.run('plugin_market.show', { name: NAME })).toMatchObject({ installation: { standing: 'third-party' } })
  })

  it('a copy from a Git commit stands by its repository and commit; a plugin the profile does not have has no installed standing', async () => {
    const dir = profile('1.0.0', INTEGRITY)
    const pinned = await core(having(`git+${mine}.git#${commit}`, dir))
    expect(await pinned.run('plugin_market.show', { name: NAME })).toMatchObject({ installation: { standing: 'first-party' } })
    const elsewhere = await core(having(`git+${theirs}.git#${commit}`, dir))
    expect(await elsewhere.run('plugin_market.show', { name: NAME })).toMatchObject({ installation: { standing: 'third-party' } })
    const none = await core({ documents: { '/agency.json': indexDocument([withPackage(NAME)]) }, services: { pluginManager: { listBundles: async () => [] } } })
    expect((await none.run('plugin_market.show', { name: NAME })).installation).toEqual({ status: 'not-installed' })
  })
})

describe('plugin_market.install', () => {
  it('hands the listed version of agency\'s index to install_bundle with the spec and the package expected, and returns its answer', async () => {
    const { run, installs, market } = await core()
    expect(await run('plugin_market.install', { name: 'widget' })).toEqual({ changed: true })
    expect(installs).toEqual([{ target: `git+${mine}.git#${commit}`, expected: { name: 'widget', version: '1.0.0' } }])
    expect(market.entry).not.toHaveBeenCalled()
  })

  it('installs the version asked for, and the one listed by default, of agency\'s index', async () => {
    const documents = { '/agency.json': indexDocument([withVersions('widget', ['2.0.0', other], ['1.0.0', commit])]) }
    const { run, installs } = await core({ documents })
    await run('plugin_market.install', { name: 'widget', version: '1.0.0' })
    await run('plugin_market.install', { name: 'widget' })
    expect(installs).toEqual([
      { target: `git+${mine}.git#${commit}`, expected: { name: 'widget', version: '1.0.0' } },
      { target: `git+${mine}.git#${other}`, expected: { name: 'widget', version: '2.0.0' } },
    ])
  })

  it('installs the version of a named index with the registry that index gives, through the market', async () => {
    const entries = { widget: { name: 'widget', defaultVersion: '2.0.0', versions: [{ version: '2.0.0', install: { spec: 'widget@2.0.0', registry: 'https://registry.example/' } }, version(mine, commit)] } }
    const { run, installs, server } = await core({ entries })
    await run('plugin_market.install', { name: 'widget', index: `${server.url}/named.json` })
    expect(installs).toEqual([{ target: 'widget@2.0.0', registry: 'https://registry.example/', expected: { name: 'widget', version: '2.0.0' } }])
  })

  it('installs nothing for a plugin or version the index does not list', async () => {
    const { run, installs } = await core()
    await expect(run('plugin_market.install', { name: 'nothing' })).rejects.toMatchObject({ code: 'not_found' })
    await expect(run('plugin_market.install', { name: 'widget', version: '9.9.9' })).rejects.toMatchObject({ code: 'not_found' })
    expect(installs).toEqual([])
  })

  it('refuses when the command table has no install_bundle, rather than installing another way', async () => {
    const server = await serveIndex({ '/agency.json': indexDocument([first('widget')]) })
    servers.push(server)
    vi.stubEnv('AGENCY_INDEX_URL', `${server.url}/agency.json`)
    const ctx = new Context()
    contexts.push(ctx)
    await ctx.plugin(Commands)
    ctx.provide('pluginMarket', {} as never)
    await ctx.plugin(StoreVerbs)
    await expect(ctx.commands.dispatch('plugin_market.install', { name: 'widget' }, call())).rejects.toMatchObject({ code: 'not_found', message: 'unknown command "install_bundle"' })
  })
})

describe('agency\'s index', () => {
  it('is not a setting: the row has no config, and AGENCY_INDEX_URL of the environment names the index', () => {
    expect(StoreVerbs).not.toHaveProperty('Config')
  })

  it('is the one AGENCY_INDEX_URL named when the plugin started: a later change of the environment does not move it', async () => {
    const { server, run } = await core()
    const moved = await serveIndex({ '/moved.json': indexDocument([listing('widget', '1.0.0', 'https://github.com/acme/widget', commit)]) })
    servers.push(moved)
    vi.stubEnv('AGENCY_INDEX_URL', `${moved.url}/moved.json`)
    expect((await run('plugin_market.show', { name: 'widget' })).standing).toBe('first-party')
    expect(moved.requests).toEqual([])
    expect(server.requests).toContain('/agency.json')
  })
})
