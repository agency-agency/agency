// Donors: deepseek-ai/deepseek-harness@841f76d3 packages/boot/plugin-market/tests/market.spec.ts (the market mounted as a service, the parser run in-process: `vi.mock` of parse-thread, `mount`) and this package's stand-in.ts (the index server and the Git source).
// Changed: new. The market, its parser and the index format are DSH's real ones; only the plugin manager and settings behind them are stand-ins. The index is read over loopback HTTP from the stand-in, as the running core reads it.
import { mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { Context, Service } from '@deepseek-ai/cordis'
import Commands, { type CommandCall } from '@agency-agency/commands'
import PluginMarket from '@agency-agency/plugin-market'
import { parseIndexBody } from '@agency-agency/plugin-market/src/parse.ts'
import * as StoreVerbs from '../src/index.ts'
import { indexDocument, listing, serveIndex, type IndexServer } from './stand-in.ts'

// Parse in-process, as the market's own spec does; the built Worker is the runtime suite's.
vi.mock('@agency-agency/plugin-market/src/parse-thread.ts', () => ({
  parseIndexInWorker: async (body: Uint8Array, url: string, signal: AbortSignal) => {
    signal.throwIfAborted()
    return await Promise.resolve(parseIndexBody(body, url))
  },
}))

const origin = 'https://git.example.invalid/acme/addon'
const commit = 'a'.repeat(40)
const cleanups: (() => Promise<void> | void)[] = []

afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup()
})

const call = (): CommandCall => ({ signal: AbortSignal.timeout(5000), notify: () => false })

async function mount(indexes: (server: IndexServer) => string[], documents: Record<string, unknown>) {
  const server = await serveIndex(documents)
  cleanups.push(() => server.close())
  const detailCacheDir = mkdtempSync('/tmp/agency-store-market-')
  cleanups.push(() => { rmSync(detailCacheDir, { recursive: true, force: true }) })
  const ctx = new Context()
  cleanups.push(() => ctx.fiber.dispose())
  class Manager extends Service {
    constructor(inner: Context) { super(inner, 'pluginManager') }
    listBundles() { return Promise.resolve([]) }
    listVersionExemptions() { return { exemptions: {}, warnings: [] } }
  }
  await ctx.plugin(Commands)
  await ctx.plugin(Manager)
  await ctx.plugin(PluginMarket, { indexes: indexes(server), detailCacheDir: join(detailCacheDir, 'repositories') })
  await ctx.plugin(StoreVerbs)
  return { ctx, server, run: (name: string, params: Record<string, unknown> = {}) => ctx.commands.dispatch(name, params, call()) }
}

describe('the store verbs over the real market and the stand-in index', () => {
  const documents = {
    '/index.json': indexDocument([listing('chain-addon', '1.0.0', origin, commit), listing('chain-lookalike', '2.0.0', origin, commit)]),
  }

  it('list_indexes names the configured index and, once it was read, its title', async () => {
    const { run, server } = await mount(s => [`${s.url}/index.json`], documents)
    expect(await run('plugin_market.list_indexes')).toEqual([{ url: `${server.url}/index.json` }])
    await run('plugin_market.list_plugins', { target: `${server.url}/index.json` })
    expect(await run('plugin_market.list_indexes')).toEqual([{
      url: `${server.url}/index.json`, title: 'Stand-in index', description: 'An index served on loopback for tests.',
    }])
  })

  it('list_plugins lists the plugins of the index in its order, and a query narrows them', async () => {
    const { run, server } = await mount(s => [`${s.url}/index.json`], documents)
    const all = await run('plugin_market.list_plugins', { target: `${server.url}/index.json` }) as { entries: { name: string }[]; total: number }
    expect(all.entries.map(entry => entry.name)).toEqual(['chain-addon', 'chain-lookalike'])
    expect(all.total).toBe(2)
    const some = await run('plugin_market.list_plugins', { target: `${server.url}/index.json`, query: 'lookalike' }) as { entries: { name: string }[] }
    expect(some.entries.map(entry => entry.name)).toEqual(['chain-lookalike'])
    expect(server.requests).toEqual(['/index.json'])
  })

  it('list_versions gives the version with the install target the manager takes: a git+https spec pinned to the commit', async () => {
    const { run, server } = await mount(s => [`${s.url}/index.json`], documents)
    const listed = await run('plugin_market.list_versions', { target: `${server.url}/index.json`, name: 'chain-addon' }) as {
      name: string; versions: { version: string; install: { spec: string; registry?: string } }[]
    }
    expect(listed.name).toBe('chain-addon')
    expect(listed.versions.map(version => [version.version, version.install])).toEqual([['1.0.0', { spec: `git+${origin}.git#${commit}` }]])
  })

  it('an index that is not configured, and a plugin it does not list, are refused', async () => {
    const { run, server } = await mount(s => [`${s.url}/index.json`], documents)
    await expect(run('plugin_market.list_plugins', { target: `${server.url}/other.json` })).rejects.toThrow(/Not a configured index source/)
    await expect(run('plugin_market.list_versions', { target: `${server.url}/index.json`, name: 'nothing' })).rejects.toMatchObject({ code: 'not_found' })
  })

  it('an unreachable index fails its own read, is reported with its error by list_indexes, and the other index still answers', async () => {
    const { run, server } = await mount(s => [`${s.url}/missing.json`, `${s.url}/index.json`], documents)
    await expect(run('plugin_market.list_plugins', { target: `${server.url}/missing.json` })).rejects.toThrow()
    expect((await run('plugin_market.list_plugins', { target: `${server.url}/index.json` }) as { total: number }).total).toBe(2)
    const indexes = await run('plugin_market.list_indexes') as { url: string; title?: string; error?: string }[]
    expect(indexes.map(index => [index.url, index.title ?? null, typeof index.error])).toEqual([
      [`${server.url}/missing.json`, null, 'string'], [`${server.url}/index.json`, 'Stand-in index', 'undefined'],
    ])
  })
})
