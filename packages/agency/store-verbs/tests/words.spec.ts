// Donors: none for a test of the verbs from the command line: DSH has the verbs only as a model tool (cut). The words are DSH's `plugin_market` tool and action names, as src/index.ts registers them.
// Changed: new. The client (runCli) and the socket plugin are the real ones, the market is the stand-in of verbs.spec.ts: it checks that each line of words reaches the market as the arguments the table names, and the exit code.
import { chmodSync, mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import Commands from '@agency-agency/commands'
import * as CommandsSocket from '@agency-agency/commands-socket'
import { runCli } from '@agency-agency/cli'
import * as StoreVerbs from '../src/index.ts'
import { indexDocument, listing, serveIndex, type IndexServer } from './stand-in.ts'

const contexts: Context[] = []
const directories: string[] = []
const servers: IndexServer[] = []

afterEach(async () => {
  for (const ctx of contexts.splice(0).reverse()) await ctx[Context.root].fiber.dispose()
  for (const server of servers.splice(0)) await server.close()
  vi.unstubAllEnvs()
  for (const directory of directories.splice(0)) { chmodSync(directory, 0o700); rmSync(directory, { recursive: true, force: true }) }
})

async function start() {
  const server = await serveIndex({ '/agency.json': indexDocument([listing('addon', '1.0.0', 'https://github.com/agency-agency/addon', 'a'.repeat(40))]) })
  servers.push(server)
  vi.stubEnv('AGENCY_INDEX_URL', `${server.url}/agency.json`)
  const market = {
    listIndexes: vi.fn(() => [{ url: 'http://127.0.0.1:1/index.json' }]),
    search: vi.fn(async (url: string) => ({ url, entries: [], total: 0, nextOffset: null })),
    entry: vi.fn(async (_url: string, name: string) => name === 'unlisted' ? undefined : { name, versions: [] }),
    readEntryDetail: vi.fn(async () => ({ status: 'none' as const })),
  }
  const directory = mkdtempSync('/tmp/agency-store-words-')
  directories.push(directory)
  const path = join(directory, 'core.sock')
  const ctx = new Context()
  contexts.push(ctx)
  await ctx.plugin(Commands)
  ctx.provide('pluginMarket', market as never)
  await ctx.plugin(StoreVerbs)
  await ctx.plugin(CommandsSocket, { path })
  const run = async (...words: string[]) => {
    const out: string[] = []
    const err: string[] = []
    const code = await runCli(['--socket', path, ...words], { env: {}, out: t => { out.push(t) }, err: t => { err.push(t) } })
    return { code, out: out.join(''), err: err.join('') }
  }
  return { market, run, agency: `${server.url}/agency.json` }
}

describe('the store verbs from the command line', () => {
  it('plugin_market.list_indexes prints the market\'s list and exits 0', async () => {
    const { run } = await start()
    const done = await run('plugin_market.list_indexes')
    expect(done.code).toBe(0)
    expect(JSON.parse(done.out)).toEqual([{ url: 'http://127.0.0.1:1/index.json' }])
  })

  it('plugin_market.list_plugins <index> --query --offset --limit reach search, the numbers as numbers', async () => {
    const { market, run } = await start()
    expect((await run('plugin_market.list_plugins', 'http://h/index.json', '--query', 'addon', '--offset', '2', '--limit', '4')).code).toBe(0)
    expect(market.search).toHaveBeenCalledWith('http://h/index.json', { text: 'addon', sort: { kind: 'relevance' }, offset: 2, limit: 4 })
  })

  it('plugin_market.list_versions <index> <name> reaches entry in that order; an unlisted name exits 1', async () => {
    const { market, run } = await start()
    expect((await run('plugin_market.list_versions', 'http://h/index.json', 'addon')).code).toBe(0)
    expect(market.entry).toHaveBeenCalledWith('http://h/index.json', 'addon')
    const refused = await run('plugin_market.list_versions', 'http://h/index.json', 'unlisted')
    expect(refused.code).toBe(1)
    expect(refused.err).toContain('unlisted is not listed in http://h/index.json')
  })

  it('list_versions without the name exits 1 and asks nothing of the market', async () => {
    const { market, run } = await start()
    const done = await run('plugin_market.list_versions', 'http://h/index.json')
    expect(done.code).toBe(1)
    expect(done.err).toMatch(/missing required parameter "name"/)
    expect(market.entry).not.toHaveBeenCalled()
  })

  it('a lone argument is the plugin, read in agency\'s own index, not asked of the market', async () => {
    const { market, run, agency } = await start()
    const versions = await run('plugin_market.list_versions', 'addon')
    expect(versions.code).toBe(0)
    expect(JSON.parse(versions.out)).toMatchObject({ name: 'addon', versions: [{ version: '1.0.0' }] })
    const listed = await run('plugin_market.list_plugins')
    expect(listed.code).toBe(0)
    expect(JSON.parse(listed.out)).toMatchObject({ url: agency, total: 1 })
    expect(market.entry).not.toHaveBeenCalled()
    expect(market.search).not.toHaveBeenCalled()
  })
})
