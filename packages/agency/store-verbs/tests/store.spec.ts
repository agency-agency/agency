// Donors: deepseek-ai/deepseek-harness@841f76d3 packages/boot/plugin-market/tests/market.spec.ts (the market as a service of a Context; `readEntryDetail`'s shapes `found` and `none`) and this package's stand-in.ts (the index server, here serving agency's index with the members agency adds) and verbs.spec.ts (the market as a stand-in with its method signatures).
// Changed: new. The market is a stand-in; agency's index is read for real over loopback; `install_bundle` is a recording stand-in on the command table, because what it does with a spec is the plugin commands' own.
import { afterEach, describe, expect, it, vi } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import Commands, { type CommandCall } from '@agency-agency/commands'
import { AGENCY_INDEX_URL } from '@agency-agency/repo-facts'
import * as StoreVerbs from '../src/index.ts'
import { indexDocument, listing, serveIndex, type IndexServer } from './stand-in.ts'

const contexts: Context[] = []
const servers: IndexServer[] = []

afterEach(async () => {
  for (const ctx of contexts.splice(0).reverse()) await ctx.fiber.dispose()
  for (const server of servers.splice(0)) await server.close()
})

const call = (): CommandCall => ({ signal: AbortSignal.timeout(5000), notify: () => false })
const commit = 'a'.repeat(40)
const other = 'b'.repeat(40)
const mine = 'https://github.com/agency-agency/widget'
const theirs = 'https://github.com/acme/widget'
const first = (name: string) => ({ ...listing(name, '1.0.0', mine, commit) as object, publisher: 'agency-agency', license: 'MIT', bugs: 'https://github.com/agency-agency/widget/issues', categories: ['Tools'], changelog: `https://raw.githubusercontent.com/agency-agency/widget/${commit}/CHANGELOG.md`, unrelated: 'dropped' })

/** A listed version as the market answers it: install target, and the version it belongs to. */
const version = (origin: string, at: string, id = '1.0.0') => ({ version: id, install: { spec: `git+${origin}.git#${at}` } })

async function core(options: { documents?: Record<string, unknown>; entries?: Record<string, unknown> } = {}) {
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
  await ctx.plugin(StoreVerbs, { agencyIndex: agency })
  return { ctx, market, server, agency, installs, run: (name: string, params: Record<string, unknown> = {}) => ctx.commands.dispatch(name, params, call()) as Promise<Record<string, any>> }
}

describe('plugin_market.show', () => {
  it('shows the entry, its standing, the members agency\'s index adds from the raw file, and the long description', async () => {
    const { run, agency, market } = await core()
    const shown = await run('plugin_market.show', { name: 'widget' })
    expect(market.entry).toHaveBeenCalledWith(agency, 'widget')
    expect(market.readEntryDetail).toHaveBeenCalledWith(agency, 'widget', '1.0.0', 'en')
    expect(shown).toMatchObject({ name: 'widget', shownVersion: '1.0.0', standing: 'first-party' })
    expect(shown.optional).toEqual({
      publisher: 'agency-agency', license: 'MIT', bugs: 'https://github.com/agency-agency/widget/issues', categories: ['Tools'],
      changelog: `https://raw.githubusercontent.com/agency-agency/widget/${commit}/CHANGELOG.md`,
    })
    expect(shown.detail).toEqual({ status: 'found', origin: 'readme', markdown: '# Widget\n\nWhat it does.' })
  })

  it('computes the standing from the repository and commit, whatever the entry says of itself', async () => {
    // The same name in another index, at a commit agency's index does not list, and at a repository it does not list.
    const { run } = await core({ entries: { widget: { name: 'widget', defaultVersion: '1.0.0', versions: [version(mine, other)] }, lookalike: { name: 'lookalike', versions: [version(theirs, commit)] } } })
    expect((await run('plugin_market.show', { name: 'widget' })).standing).toBe('third-party')
    expect((await run('plugin_market.show', { name: 'lookalike' })).standing).toBe('third-party')
  })

  it('says a listed repository of someone else is listed, not first-party', async () => {
    const documents = { '/agency.json': indexDocument([listing('widget', '1.0.0', theirs, commit)]) }
    const { run } = await core({ documents, entries: { widget: { name: 'widget', defaultVersion: '1.0.0', versions: [version(theirs, commit)] } } })
    expect((await run('plugin_market.show', { name: 'widget' })).standing).toBe('listed')
  })

  it('treats nothing as listed, and says why, when agency\'s index cannot be read', async () => {
    const { run } = await core({ documents: {} })
    const shown = await run('plugin_market.show', { name: 'widget' })
    expect(shown.standing).toBe('third-party')
    expect(shown.standingNote).toMatch(/could not be read.*HTTP 404/)
    expect(shown.optional).toEqual({})
  })

  it('still shows the entry when the long description cannot be read', async () => {
    const { run, market } = await core()
    market.readEntryDetail.mockRejectedValueOnce(new Error('Git could not read the repository'))
    expect((await run('plugin_market.show', { name: 'widget' })).detail).toEqual({ status: 'unavailable', reason: 'Git could not read the repository' })
  })

  it('shows a version asked for, and refuses one the index does not list, naming those it does', async () => {
    const { run } = await core({ entries: { widget: { name: 'widget', defaultVersion: '2.0.0', versions: [version(mine, other, '2.0.0'), version(mine, commit)] } } })
    expect((await run('plugin_market.show', { name: 'widget', version: '1.0.0' })).shownVersion).toBe('1.0.0')
    expect((await run('plugin_market.show', { name: 'widget' })).shownVersion).toBe('2.0.0')
    await expect(run('plugin_market.show', { name: 'widget', version: '3.0.0' })).rejects.toMatchObject({ code: 'not_found', message: expect.stringContaining('it lists 2.0.0, 1.0.0') })
  })

  it('refuses a plugin the index does not list', async () => {
    const { run, agency } = await core()
    await expect(run('plugin_market.show', { name: 'nothing' })).rejects.toMatchObject({ code: 'not_found', message: `nothing is not listed in ${agency}` })
  })

  it('reads another index when one is named, taking its members from that file', async () => {
    const documents = { '/agency.json': indexDocument([first('widget')]), '/mine.json': indexDocument([{ ...listing('widget', '1.0.0', theirs, commit) as object, license: 'ISC' }]) }
    const { run, server, market } = await core({ documents, entries: { widget: { name: 'widget', defaultVersion: '1.0.0', versions: [version(theirs, commit)] } } })
    const shown = await run('plugin_market.show', { name: 'widget', index: `${server.url}/mine.json` })
    expect(market.entry).toHaveBeenCalledWith(`${server.url}/mine.json`, 'widget')
    expect(shown.optional).toEqual({ license: 'ISC' })
    expect(shown.standing).toBe('third-party')
  })
})

describe('plugin_market.install', () => {
  it('hands the listed version to install_bundle with the spec and the package expected, and returns its answer', async () => {
    const { run, installs } = await core()
    expect(await run('plugin_market.install', { name: 'widget' })).toEqual({ changed: true })
    expect(installs).toEqual([{ target: `git+${mine}.git#${commit}`, expected: { name: 'widget', version: '1.0.0' } }])
  })

  it('installs the version asked for, with the registry the index gives', async () => {
    const entries = { widget: { name: 'widget', defaultVersion: '2.0.0', versions: [{ version: '2.0.0', install: { spec: 'widget@2.0.0', registry: 'https://registry.example/' } }, version(mine, commit)] } }
    const { run, installs } = await core({ entries })
    await run('plugin_market.install', { name: 'widget', version: '1.0.0' })
    await run('plugin_market.install', { name: 'widget' })
    expect(installs).toEqual([
      { target: `git+${mine}.git#${commit}`, expected: { name: 'widget', version: '1.0.0' } },
      { target: 'widget@2.0.0', registry: 'https://registry.example/', expected: { name: 'widget', version: '2.0.0' } },
    ])
  })

  it('installs nothing for a plugin or version the index does not list', async () => {
    const { run, installs } = await core()
    await expect(run('plugin_market.install', { name: 'nothing' })).rejects.toMatchObject({ code: 'not_found' })
    await expect(run('plugin_market.install', { name: 'widget', version: '9.9.9' })).rejects.toMatchObject({ code: 'not_found' })
    expect(installs).toEqual([])
  })

  it('refuses when the command table has no install_bundle, rather than installing another way', async () => {
    const ctx = new Context()
    contexts.push(ctx)
    await ctx.plugin(Commands)
    ctx.provide('pluginMarket', { entry: async () => ({ name: 'widget', defaultVersion: '1.0.0', versions: [version(mine, commit)] }) } as never)
    await ctx.plugin(StoreVerbs)
    await expect(ctx.commands.dispatch('plugin_market.install', { name: 'widget' }, call())).rejects.toMatchObject({ code: 'not_found', message: 'unknown command "install_bundle"' })
  })
})

describe('Config', () => {
  it('is a Schemastery object whose one field, agency\'s index, defaults to the constant and is volatile, as plugin-commands\' index is', () => {
    expect(StoreVerbs.Config({} as never).agencyIndex.get()).toBe(AGENCY_INDEX_URL)
    expect(StoreVerbs.Config({ agencyIndex: 'http://127.0.0.1:9/index.json' } as never).agencyIndex.get()).toBe('http://127.0.0.1:9/index.json')
  })

  it('is read at each call, so a changed address applies while running', async () => {
    const { server } = await core()
    const moved = await serveIndex({ '/moved.json': indexDocument([listing('widget', '1.0.0', 'https://github.com/acme/widget', commit)]) })
    servers.push(moved)
    let address = `${server.url}/agency.json`
    const ctx = new Context()
    contexts.push(ctx)
    await ctx.plugin(Commands)
    ctx.provide('pluginMarket', { entry: async () => ({ name: 'widget', defaultVersion: '1.0.0', versions: [version(mine, commit)] }), readEntryDetail: async () => ({ status: 'none' }) } as never)
    // The volatile as the Loader hands it: `get` answers the current value.
    StoreVerbs.apply(ctx, { agencyIndex: { get: () => address } } as never)
    const show = async () => (await ctx.commands.dispatch('plugin_market.show', { name: 'widget' }, call()) as Record<string, unknown>).standing
    expect(await show()).toBe('first-party')
    address = `${moved.url}/moved.json`
    expect(await show()).toBe('third-party')
    expect(moved.requests).toContain('/moved.json')
  })
})
