// Donors: deepseek-ai/deepseek-harness@841f76d3 packages/boot/plugin-market/src/tools.ts (93-169: the tool `plugin_market`, its three actions `list_indexes`, `list_plugins` and `list_versions`, their parameters `target` (an index URL), `name`, `query`, `offset`, `limit`, the page defaults offset 0 and limit 25 (`pageOf`, 59-65), the query's `sort` of `index` for an empty text and `relevance` otherwise, `canListIndex` (70-79) and its filter of `list_indexes` (101), and the refusal for a plugin the index does not list); packages/boot/plugin-market/src/index.ts (`listIndexes` 181, `search` 230, `entry` 265: the three public methods each verb calls, and what the market answers: `install: { spec, registry? }` on every listed version).
// Donors added for the store: packages/boot/plugin-market/src/index.ts `readEntryDetail` (281: the long description of one listed version, the README or the locale `meta.detail` of the package at its pinned commit); packages/agency/repo-facts (`fetchAgencyIndex`, `standingOf`, `AGENCY_INDEX_URL`: agency's own index and the standing of a listed version); Orca's plugin page (stablyai/orca-community-plugins: publisher, licence, cover, screenshots, changelog and a plain sentence of where a plugin came from).
// Changed: no donor registers these verbs on a command table (DSH exposes them as a model tool, which is cut as agentic), so each handler is a thin call that returns the market's own answer, without the tool's English-only, truncated and per-field reshaping or its page of versions. The verbs keep DSH's tool name as the command prefix (`plugin_market.list_plugins`) because `list_plugins` is already the plugin manager's verb. There is no verb that changes the list of indexes (DSH: "Only the user can add or remove index sources"): that is `settings.update` on the store row. `plugin_market.install` is not DSH's (its tool installs nothing): it reads the version the index lists and hands the install target it carries to the command table's own `install_bundle` with `--registry` and `--expected`, so standing, expected and approval are whatever `install_bundle` makes them. `plugin_market.show` is not DSH's either: the market's entry, the standing of the shown version, the optional members of agency's index read from the raw file (the market's parser drops them) and the long description through `readEntryDetail`. Each verb that took the index as its first argument takes it as optional and defaults to agency's index, and a lone first argument that is not an index address is `list_versions`'s name and, without `--query`, `list_plugins`'s query: the constant in packages/agency/repo-facts, or the AGENCY_INDEX_URL environment variable through its `agencyIndexUrl`, read when the plugin starts, as plugin-commands reads it. A version of agency's index that carries `package` (its built package on the registry, by integrity; repo-facts' `listedPackage`, read from the raw file) is installed by `plugin_market.install` as `<name>@<version>` with no registry, DSH's `marketInstallTarget` of an npm version, and `plugin_market.show` prints that spec and integrity beside the version's `install`; the member is agency's own, so it is read only from agency's index. `plugin_market.show` of a plugin the profile has adds to `installation` the standing of that copy (repo-facts' `installedStandingOf`): a copy from a Git commit by its repository and commit, a registry copy by its name, the exact version saved and the integrity the profile's lockfile records, so a copy whose bytes are not the listed ones is third-party whatever version is shown. `canListIndex` calls packages/util/plugin-market-index `parseGitMarketIndexSource` on the trimmed address where DSH calls the market's `normalizeIndexUrl`, which the market does not export; for a `git+` address that is the whole of what `normalizeIndexUrl` does (packages/boot/plugin-market/src/index-url.ts:12-14).
import type { Context } from '@deepseek-ai/cordis'
import { CommandError, type CommandCall, type CommandSpec } from '@agency-agency/commands'
import type PluginMarket from '@agency-agency/plugin-market'
import { parseGitMarketIndexSource } from '@agency-agency/plugin-market-index/source'
import { agencyIndexUrl, fetchAgencyIndex, installedStandingOf, listedPackage, readAt, standingOf, type AgencyIndex } from '@agency-agency/repo-facts'
import { annotate, searchOwn, type InstalledBundle } from './own-index.ts'

export const name = 'store-verbs'
export const inject = ['commands', 'pluginMarket']

/** The market's methods the verbs call, as the market declares them. */
export type PluginMarketMethods = Pick<PluginMarket, 'listIndexes' | 'search' | 'entry' | 'readEntryDetail'>

/** The members agency's index adds to an entry (docs/store.md), read from the raw file because the market's parser drops them. */
const OPTIONAL_MEMBERS = ['publisher', 'license', 'bugs', 'categories', 'cover', 'screenshots', 'changelog'] as const

/** DSH's tool defaults for a page of plugins (`pageOf`, tools.ts:59). */
const FIRST_OFFSET = 0
const PAGE_SIZE = 25

const target = { type: 'string', description: 'An index URL from plugin_market.list_indexes; absent, agency\'s index.', positional: true } as const

/** The start of an index address, as the market takes one; a first argument without it is a name or words, not an index. */
const INDEX_ADDRESS = /^(?:https?|git\+(?:https|ssh)):\/\//u
const index = { type: 'string', description: 'An index URL from plugin_market.list_indexes; absent, agency\'s index.' } as const

/** An invalid Git address from a profile may contain credentials. Only Settings needs it for removal. */
function canListIndex(url: string): boolean {
  if (!url.startsWith('git+')) return true
  try {
    parseGitMarketIndexSource(url.trim())
    return true
  } catch (_invalidAddress) {
    return false
  }
}

function text(value: unknown): string {
  return String(value)
}

/** What the verbs need of the plugin: agency's index, and the fetch of it (a test passes its own). */
export interface StoreOptions {
  /** Agency's index address: the default of every verb, and the index standing is decided against; defaults to `agencyIndexUrl()`. */
  readonly agencyIndex?: string
  /** Reads an index file with its raw entries; defaults to repo-facts' `fetchAgencyIndex`. */
  readonly fetchIndex?: (url: string) => Promise<AgencyIndex>
}

/** An index address that names a file over http or https, which the raw read can fetch. */
const isFileIndex = (url: string): boolean => /^https?:\/\//u.test(url)

/**
 * The verbs, as command specs over the market `market` returns. `market` is read at each call, so a market that was
 * switched off and on again is the one called.
 * @param ctx The plugin's Context.
 * @param market The plugin market (or a stand-in with its method signatures).
 * @param options Agency's index address and how it is read.
 * @returns The specs to register.
 */
export function storeCommands(ctx: Context, market: () => PluginMarketMethods = () => ctx.pluginMarket, options: StoreOptions = {}): CommandSpec[] {
  const ownIndex = options.agencyIndex ?? agencyIndexUrl()
  const agencyIndex = (): string => ownIndex
  const fetchIndex = options.fetchIndex ?? ((url: string) => fetchAgencyIndex(url))
  /** The index a call names, or undefined for agency's own. */
  const named = (params: Record<string, unknown>, key = 'target'): string | undefined => params[key] === undefined ? undefined : text(params[key])

  /** The profile's bundles, for the installation of each own entry; none when the plugin manager is not there. */
  async function bundles(): Promise<InstalledBundle[]> {
    try {
      // Cordis has no optional inject: the plugin manager, which these verbs do not inject, is read with `get`, as the plugin commands read
      // the settings service; reading it as a property of a context that does not inject it throws, which would leave every entry not installed.
      const manager = ctx.get('pluginManager') as { listBundles(): Promise<InstalledBundle[]> } | undefined
      return manager === undefined ? [] : await manager.listBundles()
    } catch (_unavailable) {
      return []
    }
  }

  /** agency's index read directly, not through the market's list: the one variable (or the constant) is all there is to set. */
  async function own(): Promise<Extract<AgencyIndex, { ok: true }>> {
    const read = await fetchIndex(agencyIndex())
    if (!read.ok) throw new CommandError('unavailable', `agency's index (${read.url}) could not be read: ${read.error}`)
    return read
  }

  /**
   * The entry for `name` and the version to act on: the one asked for, else the one installed by default. With no index named it is
   * agency's own index; a named index goes through the market. `own` is agency's index as read, when the entry is from it.
   */
  async function listed(url: string | undefined, name: string, version: unknown) {
    const from = url ?? agencyIndex()
    let read: Extract<AgencyIndex, { ok: true }> | undefined
    const entry = url === undefined
      ? await (async () => { read = await own(); const plugin = read.index.plugins.find(candidate => candidate.name === name); return plugin === undefined ? undefined : annotate(plugin, await bundles()) })()
      : await market().entry(url, name)
    if (entry === undefined) throw new CommandError('not_found', `${name} is not listed in ${from}`)
    const wanted = version === undefined ? (entry.defaultVersion ?? entry.versions[0]?.version) : text(version)
    const chosen = entry.versions.find(candidate => candidate.version === wanted)
    if (chosen === undefined) throw new CommandError('not_found', `${name} lists no version ${String(wanted)} in ${from}: it lists ${entry.versions.map(candidate => candidate.version).join(', ')}`)
    return { entry, chosen, own: read }
  }

  /** The registry form agency's index lists for a version (its `package` member): the spec `install_bundle` takes for it, with no registry, and its integrity. */
  function registryForm(read: AgencyIndex | undefined, name: string, version: string): { spec: string; integrity: string } | undefined {
    const form = read?.ok === true ? listedPackage(read, name, version) : undefined
    return form === undefined ? undefined : { spec: `${name}@${version}`, integrity: form.integrity }
  }

  /**
   * The long description of a version of agency's own index. The lifted reader answers only for an index in the market's list, so when
   * agency's index is not there (the list was replaced, or AGENCY_INDEX_URL moved it) the README at the pinned commit is read directly.
   */
  async function ownDetail(name: string, chosen: { readonly version: string; readonly source: { readonly type: string; readonly url?: string; readonly commit?: string; readonly path?: string } }) {
    try {
      return await market().readEntryDetail(agencyIndex(), name, chosen.version, 'en')
    } catch (error) {
      if ((error as { code?: unknown }).code !== 'plugin-market/unknown-index') throw error
      const { source } = chosen
      if (source.type !== 'git' || source.url === undefined || source.commit === undefined) return { status: 'none' as const }
      const file = `${source.path === undefined ? '' : `${source.path}/`}README.md`
      const bytes = (await readAt(source.url, source.commit, [file])).get(file)
      return bytes === undefined ? { status: 'none' as const } : { status: 'found' as const, origin: 'readme' as const, markdown: new TextDecoder().decode(bytes) }
    }
  }

  return [
    {
      name: 'plugin_market.list_indexes',
      summary: 'List the configured plugin indexes, each with the title of its last successful read or the error of its last failed one; an invalid git+ address is not listed, since it may hold credentials.',
      handler: () => market().listIndexes().filter(({ url }) => canListIndex(url)),
    },
    {
      name: 'plugin_market.list_plugins',
      summary: 'List the plugins one index offers (agency\'s, when none is named), optionally matching a query: `list_plugins [<index>] [--query <words>]`, and a lone word that is not an index address is the query.',
      params: {
        target,
        query: { type: 'string', description: 'Words to match fuzzily against names, titles, descriptions, authors, keywords, categories and labels; absent, every plugin in index order.' },
        offset: { type: 'number', description: 'Zero-based offset; defaults to 0.' },
        limit: { type: 'number', description: 'Page size; defaults to 25.' },
      },
      handler: async (params) => {
        // A person types the word to look for where the index goes: without --query, a first argument that is not an index address is the query.
        const lone = params.query === undefined && params.target !== undefined && !INDEX_ADDRESS.test(text(params.target))
        const words = lone ? text(params.target) : params.query === undefined ? '' : text(params.query)
        const url = lone ? undefined : named(params)
        const page = {
          offset: params.offset === undefined ? FIRST_OFFSET : Number(params.offset),
          limit: params.limit === undefined ? PAGE_SIZE : Number(params.limit),
        }
        if (url === undefined) {
          try {
            return searchOwn(agencyIndex(), (await own()).index, { text: words, ...page }, await bundles())
          } catch (error) {
            if (error instanceof RangeError) throw new CommandError('invalid_params', error.message, { cause: error })
            throw error
          }
        }
        return market().search(url, { text: words, sort: { kind: words.trim() === '' ? 'index' : 'relevance' }, ...page })
      },
    },
    {
      name: 'plugin_market.list_versions',
      summary: 'List the versions of one plugin of an index (agency\'s, when none is named), each with the install target to give install_bundle (--registry and --expected), and a version agency\'s index lists with its built package also with that package (`package`: the spec plugin_market.install gives install_bundle, and its integrity). `list_versions <name>` or `list_versions <index> <name>`.',
      params: {
        target,
        name: { type: 'string', description: 'A plugin name from plugin_market.list_plugins.', positional: true },
      },
      handler: async (params) => {
        // Both arguments are positional and the first is optional: a lone argument is the name.
        let url = params.target === undefined ? undefined : text(params.target)
        let name = params.name === undefined ? undefined : text(params.name)
        if (name === undefined && url !== undefined && !INDEX_ADDRESS.test(url)) [url, name] = [undefined, url]
        if (name === undefined) throw new CommandError('invalid_params', 'missing required parameter "name"')
        const from = url ?? agencyIndex()
        const read = url === undefined ? await own() : undefined
        const plugin = read?.index.plugins.find(candidate => candidate.name === name)
        const found = url === undefined ? plugin === undefined ? undefined : annotate(plugin, await bundles()) : await market().entry(url, name)
        if (found === undefined) throw new CommandError('not_found', `${name} is not listed in ${from}`)
        // A version agency's index lists with its built package shows that spec and integrity beside its install target, as show does.
        if (read === undefined || !found.versions.some(candidate => registryForm(read, found.name, candidate.version) !== undefined)) return found
        return {
          ...found,
          versions: found.versions.map((candidate) => {
            const form = registryForm(read, found.name, candidate.version)
            return form === undefined ? candidate : { ...candidate, package: form }
          }),
        }
      },
    },
    {
      name: 'plugin_market.show',
      summary: 'Show one plugin of an index (agency\'s, when none is named): the market\'s entry, whether it is first-party, listed or third-party, and so the copy the profile has, the members agency\'s index adds (publisher, licence, bugs, categories, cover, screenshots, changelog) and its long description.',
      params: {
        name: { type: 'string', description: 'A plugin name from plugin_market.list_plugins.', required: true, positional: true },
        index,
        version: { type: 'string', description: 'The version to show; absent, the one installed by default.' },
      },
      handler: async (params) => {
        const url = named(params, 'index')
        const name = text(params.name)
        const { entry, chosen } = await listed(url, name, params.version)
        // Standing is decided against agency's index, whichever index the entry was found in.
        const home = agencyIndex()
        const agency = await fetchIndex(home)
        const standing = standingOf(chosen.install.spec, agency.ok ? agency.index : undefined)
        const raw = url === undefined || url === home ? agency : isFileIndex(url) ? await fetchIndex(url) : undefined
        const rawEntry = raw?.ok === true ? raw.entries.find(candidate => candidate.name === name) : undefined
        const optional = Object.fromEntries(OPTIONAL_MEMBERS.filter(member => rawEntry?.[member] !== undefined).map(member => [member, rawEntry?.[member]]))
        // A version agency's index lists with its built package shows that spec and integrity beside its install target.
        const ownIndex = url === undefined || url === home ? agency : undefined
        const versions = entry.versions.map((candidate) => {
          const form = registryForm(ownIndex, name, candidate.version)
          return form === undefined ? candidate : { ...candidate, package: form }
        })
        let detail: unknown
        try {
          const read = url === undefined ? await ownDetail(name, chosen) : await market().readEntryDetail(url, name, chosen.version, 'en')
          detail = read.status === 'found' ? { status: 'found', origin: read.origin, markdown: read.markdown } : { status: 'none' }
        } catch (error) {
          detail = { status: 'unavailable', reason: (error as Error).message }
        }
        // The copy the profile has stands by what it is (its saved spec, and for a registry copy the integrity the lockfile records), not by
        // the version shown: an installed version can be another one, or other bytes under the same name and version.
        const copy = (await bundles()).find(bundle => bundle.name === name && bundle.installed)
        const profile = ctx.get('profileContext') as { dir?: string } | undefined
        const installation = copy?.source === undefined ? {} : {
          installation: { ...'installation' in entry ? entry.installation : {}, standing: installedStandingOf(copy.source, agency.ok ? agency : undefined, profile?.dir) },
        }
        return {
          ...entry, versions, shownVersion: chosen.version, standing, ...installation,
          ...agency.ok ? {} : { standingNote: `agency's index could not be read (${agency.error}), so nothing counts as listed` },
          ...raw === undefined || raw.ok ? {} : { optionalNote: `the index file could not be read for its optional members (${raw.error})` },
          optional, detail,
        }
      },
    },
    {
      name: 'plugin_market.install',
      summary: 'Install one plugin an index lists (agency\'s, when none is named) through install_bundle, so standing, the expected package and approval are install_bundle\'s own; a version agency\'s index lists with its built package installs that package from the registry.',
      params: {
        name: { type: 'string', description: 'A plugin name from plugin_market.list_plugins.', required: true, positional: true },
        index,
        version: { type: 'string', description: 'The version to install; absent, the one installed by default.' },
      },
      handler: async (params, call: CommandCall) => {
        const url = named(params, 'index')
        const { entry, chosen, own: read } = await listed(url, text(params.name), params.version)
        const expected = { name: entry.name, version: chosen.version }
        // agency's own index may list the version's built package: that is what is installed, from the registry pnpm's configuration names.
        const form = registryForm(url === undefined ? read : url === agencyIndex() ? await fetchIndex(url) : undefined, entry.name, chosen.version)
        // The table's own install_bundle: this verb decides nothing install_bundle decides.
        return ctx.commands.dispatch('install_bundle', form !== undefined ? { target: form.spec, expected } : {
          target: chosen.install.spec,
          ...chosen.install.registry === undefined ? {} : { registry: chosen.install.registry },
          expected,
        }, call)
      },
    },
  ]
}

/** Register the verbs, with agency's index as the core's environment names it now, at the start. They leave the command table with this plugin, which is off while the plugin market is. */
export function apply(ctx: Context): void {
  for (const spec of storeCommands(ctx, undefined, { agencyIndex: agencyIndexUrl() })) ctx.commands.register(spec)
}
