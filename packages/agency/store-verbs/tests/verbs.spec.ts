// Donors: deepseek-ai/deepseek-harness@841f76d3 packages/boot/plugin-market/tests/market.spec.ts (the market as a service of a Context; its `search` query shape) and agency-agency/agency@0c1631b (nov-spike) packages/agency/commands/test/commands.spec.ts (registering on a Context with `Commands` and dispatching with a call).
// Changed: no donor tests the verbs; the market is a stand-in with its three method signatures (`Pick<PluginMarket, ...>`, type-level import of the real class): every case asserts the arguments the market receives and that what it answers comes back unchanged.
import { afterEach, describe, expect, it, vi } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import Commands, { type CommandCall } from '@agency-agency/commands'
import * as StoreVerbs from '../src/index.ts'
import { indexDocument, listing, serveIndex, type IndexServer } from './stand-in.ts'

const contexts: Context[] = []
const servers: IndexServer[] = []

afterEach(async () => {
  for (const ctx of contexts.splice(0).reverse()) await ctx.fiber.dispose()
  for (const server of servers.splice(0)) await server.close()
  vi.unstubAllEnvs()
})

const origin = 'https://github.com/agency-agency/addon'
const commit = 'a'.repeat(40)

const call = (): CommandCall => ({ signal: AbortSignal.timeout(5000), notify: () => false })

const installable = { version: '1.0.0', install: { spec: 'git+https://git.example/acme/addon.git#abc' } }

function standIn() {
  return {
    listIndexes: vi.fn(() => [{ url: 'http://127.0.0.1:1/index.json', title: { en: 'Stand-in' } }, { url: 'http://127.0.0.1:2/index.json', error: 'unreachable' }]),
    search: vi.fn(async (url: string) => ({ url, title: 'T', entries: [{ name: 'a', versions: [installable] }], total: 1, nextOffset: null })),
    entry: vi.fn(async (_url: string, name: string) => name === 'unlisted' ? undefined : { name, defaultVersion: '1.0.0', versions: [installable] }),
    readEntryDetail: vi.fn(async () => ({ status: 'none' as const })),
  }
}

async function core(market = standIn()) {
  // agency's index, served on loopback and named by the one variable; the market's own list does not hold it.
  const server = await serveIndex({ '/agency.json': indexDocument([listing('addon', '1.0.0', origin, commit), listing('example-widget', '2.0.0', origin, commit)]) })
  servers.push(server)
  const agency = `${server.url}/agency.json`
  vi.stubEnv('AGENCY_INDEX_URL', agency)
  const ctx = new Context()
  contexts.push(ctx)
  await ctx.plugin(Commands)
  const marketFiber = ctx.plugin({ name: 'stand-in-market', apply(inner: Context) { inner.provide('pluginMarket', market as never) } })
  await marketFiber
  const verbs = ctx.plugin(StoreVerbs)
  await verbs
  return { ctx, market, marketFiber, verbs, agency, server }
}

const run = (ctx: Context, name: string, params: Record<string, unknown> = {}) => ctx.commands.dispatch(name, params, call())

describe('store verbs', () => {
  it('registers the five verbs, and they leave the table with the plugin', async () => {
    const { ctx, verbs } = await core()
    const names = ['plugin_market.list_indexes', 'plugin_market.list_plugins', 'plugin_market.list_versions', 'plugin_market.show', 'plugin_market.install']
    for (const name of names) expect(ctx.commands.has(name), name).toBe(true)
    await verbs.dispose()
    for (const name of names) expect(ctx.commands.has(name), name).toBe(false)
  })

  it('the verbs are gone while the store row is off', async () => {
    const { ctx, marketFiber } = await core()
    expect(ctx.commands.has('plugin_market.list_indexes')).toBe(true)
    await marketFiber.dispose()
    expect(ctx.commands.has('plugin_market.list_indexes')).toBe(false)
  })

  it('registers none of the verbs that change the list or install on their own: those are settings.update and install_bundle', async () => {
    const { ctx } = await core()
    for (const name of ['plugin_market.set_indexes', 'plugin_market.install_bundle']) expect(ctx.commands.has(name), name).toBe(false)
  })

  it('list_indexes returns what listIndexes answers', async () => {
    const { ctx, market } = await core()
    expect(await run(ctx, 'plugin_market.list_indexes')).toEqual([
      { url: 'http://127.0.0.1:1/index.json', title: { en: 'Stand-in' } }, { url: 'http://127.0.0.1:2/index.json', error: 'unreachable' },
    ])
    expect(market.listIndexes).toHaveBeenCalledWith()
  })

  it('list_indexes hides an invalid git+ address, which may hold credentials, as dsh\'s tool does, and keeps a valid one', async () => {
    const market = standIn()
    const valid = { url: 'git+https://git.example/acme/index.git', title: { en: 'Git' } }
    market.listIndexes.mockReturnValue([valid, { url: 'git+https://ada:secret@git.example/acme/index.git', error: 'Git index addresses cannot contain credentials' }, { url: 'http://127.0.0.1:1/index.json', title: { en: 'Stand-in' } }])
    const { ctx } = await core(market)
    expect(await run(ctx, 'plugin_market.list_indexes')).toEqual([valid, { url: 'http://127.0.0.1:1/index.json', title: { en: 'Stand-in' } }])
  })

  it('list_plugins searches the index in index order, from offset 0, 25 to a page', async () => {
    const { ctx, market } = await core()
    const answer = await run(ctx, 'plugin_market.list_plugins', { target: 'http://127.0.0.1:1/index.json' })
    expect(answer).toMatchObject({ url: 'http://127.0.0.1:1/index.json', total: 1 })
    expect(market.search).toHaveBeenCalledWith('http://127.0.0.1:1/index.json', { text: '', sort: { kind: 'index' }, offset: 0, limit: 25 })
  })

  it('list_plugins with a query sorts by relevance, and passes the offset and the limit given', async () => {
    const { ctx, market } = await core()
    await run(ctx, 'plugin_market.list_plugins', { target: 'u', query: 'addon', offset: 5, limit: 3 })
    expect(market.search).toHaveBeenLastCalledWith('u', { text: 'addon', sort: { kind: 'relevance' }, offset: 5, limit: 3 })
    await run(ctx, 'plugin_market.list_plugins', { target: 'u', query: '   ' })
    expect(market.search).toHaveBeenLastCalledWith('u', { text: '   ', sort: { kind: 'index' }, offset: 0, limit: 25 })
  })

  it('list_plugins <word>, with no --query, looks for the word in agency\'s index: a first argument that is not an index address is the query', async () => {
    const { ctx, market, server } = await core()
    const found = await run(ctx, 'plugin_market.list_plugins', { target: 'example' }) as { entries: { name: string }[]; total: number }
    expect(found.entries.map(entry => entry.name)).toEqual(['example-widget'])
    expect(found.total).toBe(1)
    // agency's index is read directly: the market is not asked, and its list is not consulted.
    expect(market.search).not.toHaveBeenCalled()
    expect(server.requests).toEqual(['/agency.json'])
    for (const url of ['https://x.example/index.json', 'git+https://x.example/o/r.git', 'git+ssh://git@x.example/o/r.git']) {
      await run(ctx, 'plugin_market.list_plugins', { target: url })
      expect(market.search).toHaveBeenLastCalledWith(url, { text: '', sort: { kind: 'index' }, offset: 0, limit: 25 })
    }
    // With --query the first argument is the index, whatever it looks like.
    await run(ctx, 'plugin_market.list_plugins', { target: 'example', query: 'addon' })
    expect(market.search).toHaveBeenLastCalledWith('example', { text: 'addon', sort: { kind: 'relevance' }, offset: 0, limit: 25 })
  })

  it('list_versions returns the market\'s entry, each version with its install target', async () => {
    const { ctx, market } = await core()
    expect(await run(ctx, 'plugin_market.list_versions', { target: 'u', name: 'addon' }))
      .toEqual({ name: 'addon', defaultVersion: '1.0.0', versions: [installable] })
    expect(market.entry).toHaveBeenCalledWith('u', 'addon')
  })

  it('list_versions of a plugin the index does not list is a not_found refusal', async () => {
    const { ctx } = await core()
    await expect(run(ctx, 'plugin_market.list_versions', { target: 'u', name: 'unlisted' })).rejects.toMatchObject({ code: 'not_found', message: 'unlisted is not listed in u' })
  })

  it('a failure of the market comes back as the market gave it', async () => {
    const { ctx, market } = await core()
    const failure = Object.assign(new Error('Index fetch failed'), { code: 'plugin-market/fetch-failed' })
    market.search.mockRejectedValueOnce(failure)
    await expect(run(ctx, 'plugin_market.list_plugins', { target: 'http://127.0.0.1:1/index.json' })).rejects.toBe(failure)
  })

  it('list_plugins and list_versions without an index read agency\'s own index, not the market\'s list, and list_versions needs a name', async () => {
    const { ctx, market, agency } = await core()
    // The market's list holds neither this address nor any other that matters: the answer does not depend on it.
    const page = await run(ctx, 'plugin_market.list_plugins') as Record<string, any>
    expect(page).toMatchObject({ url: agency, title: 'Stand-in index', total: 2, nextOffset: null })
    expect(page.entries.map((entry: { name: string }) => entry.name)).toEqual(['addon', 'example-widget'])
    expect(page.entries[0]).toMatchObject({
      defaultVersion: '1.0.0', installation: { status: 'not-installed' },
      versions: [{ version: '1.0.0', install: { spec: `git+${origin}.git#${commit}` }, compatibility: { compatible: true }, update: false }],
    })
    const entry = await run(ctx, 'plugin_market.list_versions', { name: 'addon' })
    expect(entry).toMatchObject({ name: 'addon', defaultVersion: '1.0.0', versions: [{ version: '1.0.0', install: { spec: `git+${origin}.git#${commit}` } }] })
    await expect(run(ctx, 'plugin_market.list_versions', { name: 'unlisted' })).rejects.toMatchObject({ code: 'not_found', message: `unlisted is not listed in ${agency}` })
    await expect(run(ctx, 'plugin_market.list_versions', { target: 'http://h/index.json' })).rejects.toThrow(/name/)
    await expect(run(ctx, 'plugin_market.list_versions')).rejects.toThrow(/name/)
    expect(market.search).not.toHaveBeenCalled()
    expect(market.entry).not.toHaveBeenCalled()
  })

  it('pages, matches and orders the way the market does: index order, offset and limit, a query that every word must match', async () => {
    const { ctx } = await core()
    const second = await run(ctx, 'plugin_market.list_plugins', { limit: 1, offset: 1 }) as { entries: { name: string }[]; total: number; nextOffset: number | null }
    expect(second).toMatchObject({ total: 2, nextOffset: null })
    expect(second.entries.map(entry => entry.name)).toEqual(['example-widget'])
    const first = await run(ctx, 'plugin_market.list_plugins', { limit: 1 }) as { entries: { name: string }[]; nextOffset: number | null }
    expect(first).toMatchObject({ nextOffset: 1 })
    expect(first.entries.map(entry => entry.name)).toEqual(['addon'])
    const query = async (words: string) => ((await run(ctx, 'plugin_market.list_plugins', { query: words })) as { entries: { name: string }[] }).entries.map(entry => entry.name)
    expect(await query('widget')).toEqual(['example-widget'])
    expect(await query('widget stand-in')).toEqual(['example-widget'])
    expect(await query('widget nothing')).toEqual([])
    await expect(run(ctx, 'plugin_market.list_plugins', { limit: 0 })).rejects.toMatchObject({ code: 'invalid_params' })
  })

  it('agency\'s index that cannot be read is said so, not "not listed"', async () => {
    const { ctx, server } = await core()
    await server.close()
    await expect(run(ctx, 'plugin_market.list_plugins')).rejects.toMatchObject({ code: 'unavailable', message: expect.stringMatching(/could not be read/u) })
  })
})
