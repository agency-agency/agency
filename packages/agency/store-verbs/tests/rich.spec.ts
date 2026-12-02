// Donors: scripts/store-index.spec.ts (a fixture plugin repository routed from an address) and market.spec.ts (the real market over the loopback index).
// Changed: new. A plugin repository that has every optional member goes through the real generator, the index script's decoration and rules, and the real market and verbs, as a frontend's data source: what one call answers, whether the answers are stable, and what each failure says.
import { mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { Context, Service } from '@deepseek-ai/cordis'
import Commands, { type CommandCall } from '@agency-agency/commands'
import PluginMarket from '@agency-agency/plugin-market'
import { parseIndexBody } from '@agency-agency/plugin-market/src/parse.ts'
import { generate } from '../../../../apps/plugin-market-generator/src/generate.ts'
import { parseSources } from '../../../../apps/plugin-market-generator/src/sources.ts'
import { checkIndex, checkSources, decorate, parseSources as parseListed } from '../../../../scripts/store-index.ts'
import { FILE, repository, routeAddresses, scratch, serve } from '../../repo-facts/tests/support.ts'
import * as StoreVerbs from '../src/index.ts'

vi.mock('@agency-agency/plugin-market/src/parse-thread.ts', () => ({
  parseIndexInWorker: async (body: Uint8Array, url: string, signal: AbortSignal) => {
    signal.throwIfAborted()
    return await Promise.resolve(parseIndexBody(body, url))
  },
}))

const cleanups: (() => Promise<void> | void)[] = []
afterEach(async () => { for (const cleanup of cleanups.splice(0).reverse()) await cleanup(); vi.unstubAllEnvs() })
const call = (): CommandCall => ({ signal: AbortSignal.timeout(5000), notify: () => false })

const address = 'https://github.com/agency-agency/rich-plugin'
const png = "PNGDATA"

export const richManifest = (extra: object = {}) => ({
  name: 'rich-plugin', version: '1.2.0', description: 'A plugin with every member.', keywords: ['alpha', 'beta'],
  homepage: 'https://rich.example/home', license: 'MIT', author: 'Rita Rich <rita@example.com>', icon: 'assets/icon.png',
  bugs: { url: 'https://github.com/agency-agency/rich-plugin/issues' }, categories: ['Themes', 'Other'],
  repository: { type: 'git', url: 'git+https://github.com/agency-agency/rich-plugin.git' },
  agency: {
    bundle: { patch: './cordis.patch.yml' },
    cover: { path: 'assets/cover.png', alt: 'The cover' },
    screenshots: [{ path: 'assets/dark.png', alt: 'Dark', caption: 'In the dark', theme: 'dark' }, { path: 'assets/light.png', alt: 'Light', theme: 'light' }, { path: 'assets/plain.png', alt: 'Plain' }],
  },
  ...extra,
})

export const richFiles = (manifest: object = richManifest()): Record<string, string> => ({
  'package.json': JSON.stringify(manifest), 'cordis.patch.yml': '[]\n', 'CHANGELOG.md': '# Changes\n\n## 1.2.0\n\nEverything.\n', 'README.md': '# Rich plugin\n\nLong description.\n',
  'locale/en.json': JSON.stringify({ meta: { title: 'Rich Plugin', description: 'English description.' } }),
  'locale/fr.json': JSON.stringify({ meta: { title: 'Plugin riche', description: 'Description française.' } }),
  'assets/icon.png': png, 'assets/cover.png': png, 'assets/dark.png': png, 'assets/light.png': png, 'assets/plain.png': png,
})

/** Run the real generator and the script's decoration over a fixture of `files`, tagged v1.2.0. */
export async function indexOf(files: Record<string, string>, source = address) {
  const fixture = repository()
  fixture.write(files)
  const commit = fixture.commit()
  fixture.git(['tag', 'v1.2.0'])
  // The verbs read a README at a pinned commit over `file` here, where they read it over https for a person.
  routeAddresses({ [source]: fixture }, '[protocol "file"]\n\tallow = always\n')
  const warnings: string[] = []
  const result = await generate({
    sources: parseSources(`${source}\n`), cacheDir: scratch(), registry: 'https://registry.npmjs.org/', recordRegistry: false, title: 'agency',
    inlineIconBytes: 16384, limits: { timeoutMs: 30000, maxTarballBytes: 1 << 20 }, concurrency: 1, warn: (m) => { warnings.push(m) }, gitTransports: ['file'],
  })
  const { document, problems } = await decorate(result.index, { git: FILE })
  const contents = `${JSON.stringify(document, null, 2)}\n`
  return { commit, contents, document, warnings, failures: result.failures, problems: [...problems, ...checkIndex(contents, [source])] }
}

interface Mounted { ctx: Context; url: string; requests: string[]; run: (name: string, params?: Record<string, unknown>) => Promise<Record<string, any>> }

/** The real market and the verbs over an index served at /index.json (`body`, or the status when a number); the market's list is `indexes` (default: that index). */
async function mount(body: string | number, indexes?: (url: string) => string[]): Promise<Mounted> {
  const requests: string[] = []
  const server = await serve((request, response) => {
    requests.push(request.url ?? '')
    if (request.url === '/index.json' && typeof body === 'string') response.writeHead(200, { 'content-type': 'application/json' }).end(body)
    else response.writeHead(typeof body === 'number' ? body : 404).end()
  })
  cleanups.push(() => server.close())
  const detailCacheDir = mkdtempSync('/tmp/agency-store-rich-')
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
  const url = `${server.url}/index.json`
  await ctx.plugin(PluginMarket, { indexes: indexes?.(url) ?? [url], detailCacheDir: join(detailCacheDir, 'repositories') })
  vi.stubEnv('AGENCY_INDEX_URL', url)
  await ctx.plugin(StoreVerbs)
  return { ctx, url, requests, run: (name, params = {}) => ctx.commands.dispatch(name, params, call()) as Promise<Record<string, any>> }
}

const withoutTime = (value: unknown): unknown => JSON.parse(JSON.stringify(value, (key, member: unknown) => key === 'fetchedAt' ? undefined : member))

describe('a plugin with every optional member', () => {
  it('reaches the index with every member, at addresses that pin the listed commit', async () => {
    const made = await indexOf(richFiles())
    expect(made.problems).toEqual([])
    expect(made.warnings).toEqual([])
    const raw = `https://raw.githubusercontent.com/agency-agency/rich-plugin/${made.commit}`
    expect(JSON.parse(made.contents).plugins[0]).toEqual({
      name: 'rich-plugin',
      title: { en: 'Rich Plugin', fr: 'Plugin riche' },
      description: { en: 'English description.', fr: 'Description française.' },
      icon: expect.stringMatching(/^data:image\/png;base64,/u),
      author: 'Rita Rich', homepage: 'https://rich.example/home', repository: { url: 'https://github.com/agency-agency/rich-plugin' },
      metadata: { keywords: ['alpha', 'beta'], labels: ['first-party'] },
      versions: [{ version: '1.2.0', publishTimestamp: expect.any(Number), source: { type: 'git', url: address, commit: made.commit } }],
      publisher: 'agency-agency', license: 'MIT', bugs: 'https://github.com/agency-agency/rich-plugin/issues', categories: ['Themes', 'Other'],
      cover: { url: `${raw}/assets/cover.png`, alt: 'The cover' },
      screenshots: [
        { url: `${raw}/assets/dark.png`, alt: 'Dark', caption: 'In the dark', theme: 'dark' },
        { url: `${raw}/assets/light.png`, alt: 'Light', theme: 'light' },
        { url: `${raw}/assets/plain.png`, alt: 'Plain' },
      ],
      changelog: `${raw}/CHANGELOG.md`,
    })
  })

  it('shows all of it in one call, with the standing, the install address and the versions', async () => {
    const made = await indexOf(richFiles())
    const { run } = await mount(made.contents)
    const shown = await run('plugin_market.show', { name: 'rich-plugin' })
    const written = JSON.parse(made.contents).plugins[0]
    expect(shown).toMatchObject({
      name: 'rich-plugin', standing: 'first-party', shownVersion: '1.2.0', defaultVersion: '1.2.0', title: written.title, description: written.description,
      icon: written.icon, homepage: written.homepage, author: 'Rita Rich', metadata: { keywords: ['alpha', 'beta'], labels: ['first-party'] },
      versions: [{ version: '1.2.0', install: { spec: `git+${address}.git#${made.commit}` }, source: { commit: made.commit } }],
      installation: { status: 'not-installed' },
    })
    expect(shown.optional).toEqual(Object.fromEntries(['publisher', 'license', 'bugs', 'categories', 'cover', 'screenshots', 'changelog'].map(member => [member, written[member]])))
    expect(shown.detail).toHaveProperty('status')
  })

  it('answers the same call with the same bytes, apart from the time of the read', async () => {
    const made = await indexOf(richFiles())
    const { run } = await mount(made.contents)
    for (const [verb, params] of [['plugin_market.show', { name: 'rich-plugin' }], ['plugin_market.list_plugins', {}], ['plugin_market.list_versions', { name: 'rich-plugin' }]] as const) {
      const one = JSON.stringify(withoutTime(await run(verb, params)))
      const two = JSON.stringify(withoutTime(await run(verb, params)))
      expect(two, verb).toBe(one)
    }
    const again = await mount(made.contents)
    expect(JSON.stringify(withoutTime(await again.run('plugin_market.list_plugins'))).replaceAll(again.url, 'URL')).toBe(JSON.stringify(withoutTime(await run('plugin_market.list_plugins'))).replaceAll((await run('plugin_market.list_indexes'))[0]!.url, 'URL'))
  })

  it('leaves the optional members out of the market\'s listings, so a listing page reads the file or calls show per entry', async () => {
    const made = await indexOf(richFiles())
    const { run } = await mount(made.contents)
    const listed = (await run('plugin_market.list_plugins')).entries[0]
    for (const member of ['publisher', 'license', 'bugs', 'categories', 'cover', 'screenshots', 'changelog']) expect(listed, member).not.toHaveProperty(member)
    expect(listed.metadata.labels).toEqual(['first-party'])
  })
})

describe('as a data source, failures say what failed', () => {
  it('refuses a name the index does not list, in show, list_versions and install', async () => {
    const made = await indexOf(richFiles())
    const { run, url } = await mount(made.contents)
    for (const verb of ['plugin_market.show', 'plugin_market.list_versions', 'plugin_market.install']) {
      await expect(run(verb, { name: 'nothing' }), verb).rejects.toMatchObject({ code: 'not_found', message: `nothing is not listed in ${url}` })
    }
  })

  it('says agency\'s index could not be read, with the address and the member of an index whose JSON is broken or whose entry has no versions', async () => {
    const made = await indexOf(richFiles())
    const broken = await mount('{"format": 1, "plugins": [')
    await expect(broken.run('plugin_market.show', { name: 'rich-plugin' })).rejects.toMatchObject({ code: 'unavailable', message: expect.stringContaining(`agency's index (${broken.url}) could not be read`) })
    const empty = JSON.parse(made.contents) as { plugins: { versions: unknown[] }[] }
    empty.plugins[0]!.versions = []
    const none = await mount(JSON.stringify(empty))
    for (const [verb, params] of [['plugin_market.list_plugins', {}], ['plugin_market.show', { name: 'rich-plugin' }]] as const) {
      await expect(none.run(verb, params), verb).rejects.toMatchObject({ code: 'unavailable', message: expect.stringContaining('$.plugins[0].versions must be a non-empty array') })
    }
  })

  it('says an index that answers an error could not be read, naming the status', async () => {
    const down = await mount(503)
    await expect(down.run('plugin_market.list_plugins')).rejects.toMatchObject({ code: 'unavailable', message: expect.stringContaining('HTTP 503') })
    await expect(down.run('plugin_market.show', { name: 'rich-plugin' })).rejects.toMatchObject({ code: 'unavailable', message: expect.stringContaining('HTTP 503') })
  })

  it('reads agency\'s index whatever the market\'s list holds, so a person who replaced the list still lists, shows and reads versions', async () => {
    const made = await indexOf(richFiles())
    const { run, url } = await mount(made.contents, () => ['https://other.example/index.json'])
    const listed = await run('plugin_market.list_plugins')
    expect(listed).toMatchObject({ url, total: 1 })
    expect(listed.entries[0]).toMatchObject({ name: 'rich-plugin', defaultVersion: '1.2.0' })
    expect(await run('plugin_market.list_versions', { name: 'rich-plugin' })).toMatchObject({ name: 'rich-plugin', versions: [{ version: '1.2.0', install: { spec: `git+${address}.git#${made.commit}` } }] })
    const shown = await run('plugin_market.show', { name: 'rich-plugin' })
    expect(shown).toMatchObject({ standing: 'first-party', shownVersion: '1.2.0' })
    // The market cannot read the README of an index it does not list, so it is read at the pinned commit.
    expect(shown.detail).toMatchObject({ status: 'found', origin: 'readme' })
    expect(shown.detail.markdown).toContain('Long description.')
    // A named index that is not configured keeps the market's own refusal.
    await expect(run('plugin_market.list_plugins', { target: 'https://elsewhere.example/index.json' })).rejects.toMatchObject({ message: 'Not a configured index source: https://elsewhere.example/index.json' })
  })
})

describe('what the index script says of a repository', () => {
  it('fails a package in a subdirectory with the root rule, naming the entry', async () => {
    const made = await indexOf({
      'package.json': JSON.stringify({ name: 'monorepo', version: '1.0.0', private: true, workspaces: ['packages/*'] }),
      'packages/inner/package.json': JSON.stringify(richManifest({ name: 'inner' })), 'packages/inner/cordis.patch.yml': '[]\n',
    })
    expect(made.problems.map(problem => `${problem.entry}: ${problem.rule}`)).toContain('inner: root')
    expect(made.problems.find(problem => problem.rule === 'root')!.message).toContain('"packages/inner"')
  })

  it('fails a repository whose newest tag and head declare only dsh.bundle, though an older tag was an agency plugin', async () => {
    const fixture = repository()
    fixture.write(richFiles())
    fixture.commit()
    fixture.git(['tag', 'v1.2.0'])
    fixture.write({ 'package.json': JSON.stringify({ name: 'rich-plugin', version: '2.0.0', dsh: { bundle: { patch: './cordis.patch.yml' } } }) })
    fixture.commit()
    fixture.git(['tag', 'v2.0.0'])
    routeAddresses({ [address]: fixture })
    const result = await generate({
      sources: parseSources(`${address}\n`), cacheDir: scratch(), registry: 'https://registry.npmjs.org/', recordRegistry: false, title: 'agency',
      inlineIconBytes: 16384, limits: { timeoutMs: 30000, maxTarballBytes: 1 << 20 }, concurrency: 1, warn: () => {}, gitTransports: ['file'],
    })
    // The generator lists nothing of a repository whose head declares no agency.bundle, so the older tag goes too.
    expect(result.index.plugins).toEqual([])
    const { document } = await decorate(result.index, { git: FILE })
    const problems = await checkSources(document, parseListed(`${address}\n`), FILE)
    expect(problems).toEqual([expect.objectContaining({ entry: address, rule: 'source-empty', message: expect.stringMatching(/v2\.0\.0.*DSH plugin/u) })])
  })
})
