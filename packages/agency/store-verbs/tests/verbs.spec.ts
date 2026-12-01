// Donors: deepseek-ai/deepseek-harness@841f76d3 packages/boot/plugin-market/tests/market.spec.ts (the market as a service of a Context; its `search` query shape) and agency-agency/agency@0c1631b (nov-spike) packages/agency/commands/test/commands.spec.ts (registering on a Context with `Commands` and dispatching with a call).
// Changed: no donor tests the verbs; the market is a stand-in with its three method signatures (`Pick<PluginMarket, ...>`, type-level import of the real class): every case asserts the arguments the market receives and that what it answers comes back unchanged.
import { afterEach, describe, expect, it, vi } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import Commands, { type CommandCall } from '@agency-agency/commands'
import * as StoreVerbs from '../src/index.ts'

const contexts: Context[] = []

afterEach(async () => {
  for (const ctx of contexts.splice(0).reverse()) await ctx.fiber.dispose()
})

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
  const ctx = new Context()
  contexts.push(ctx)
  await ctx.plugin(Commands)
  const marketFiber = ctx.plugin({ name: 'stand-in-market', apply(inner: Context) { inner.provide('pluginMarket', market as never) } })
  await marketFiber
  const verbs = ctx.plugin(StoreVerbs)
  await verbs
  return { ctx, market, marketFiber, verbs }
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
    const { ctx, market } = await core()
    await run(ctx, 'plugin_market.list_plugins', { target: 'example' })
    expect(market.search).toHaveBeenLastCalledWith('https://raw.githubusercontent.com/agency-agency/agency/main/store/index.json', { text: 'example', sort: { kind: 'relevance' }, offset: 0, limit: 25 })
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

  it('list_plugins and list_versions without an index read agency\'s, and list_versions needs a name', async () => {
    const { ctx, market } = await core()
    await run(ctx, 'plugin_market.list_plugins')
    expect(market.search).toHaveBeenLastCalledWith('https://raw.githubusercontent.com/agency-agency/agency/main/store/index.json', { text: '', sort: { kind: 'index' }, offset: 0, limit: 25 })
    await run(ctx, 'plugin_market.list_versions', { name: 'addon' })
    expect(market.entry).toHaveBeenLastCalledWith('https://raw.githubusercontent.com/agency-agency/agency/main/store/index.json', 'addon')
    market.entry.mockClear()
    await expect(run(ctx, 'plugin_market.list_versions', { target: 'http://h/index.json' })).rejects.toThrow(/name/)
    await expect(run(ctx, 'plugin_market.list_versions')).rejects.toThrow(/name/)
    expect(market.entry).not.toHaveBeenCalled()
  })
})
