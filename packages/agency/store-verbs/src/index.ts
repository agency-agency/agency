// Donors: deepseek-ai/deepseek-harness@841f76d3 packages/boot/plugin-market/src/tools.ts (93-169: the tool `plugin_market`, its three actions `list_indexes`, `list_plugins` and `list_versions`, their parameters `target` (an index URL), `name`, `query`, `offset`, `limit`, the page defaults offset 0 and limit 25 (`pageOf`, 59-65), the query's `sort` of `index` for an empty text and `relevance` otherwise, `canListIndex` (70-79) and its filter of `list_indexes` (101), and the refusal for a plugin the index does not list); packages/boot/plugin-market/src/index.ts (`listIndexes` 181, `search` 230, `entry` 265: the three public methods each verb calls, and what the market answers: `install: { spec, registry? }` on every listed version).
// Donors added for the store: packages/boot/plugin-market/src/index.ts `readEntryDetail` (281: the long description of one listed version, the README or the locale `meta.detail` of the package at its pinned commit); packages/agency/repo-facts (`fetchAgencyIndex`, `standingOf`, `AGENCY_INDEX_URL`: agency's own index and the standing of a listed version); Orca's plugin page (stablyai/orca-community-plugins: publisher, licence, cover, screenshots, changelog and a plain sentence of where a plugin came from).
// Changed: no donor registers these verbs on a command table (DSH exposes them as a model tool, which is cut as agentic), so each handler is a thin call that returns the market's own answer, without the tool's English-only, truncated and per-field reshaping or its page of versions. The verbs keep DSH's tool name as the command prefix (`plugin_market.list_plugins`) because `list_plugins` is already the plugin manager's verb. There is no verb that changes the list of indexes (DSH: "Only the user can add or remove index sources"): that is `settings.update` on the store row. `plugin_market.install` is not DSH's (its tool installs nothing): it reads the version the index lists and hands the install target it carries to the command table's own `install_bundle` with `--registry` and `--expected`, so standing, expected and approval are whatever `install_bundle` makes them. `plugin_market.show` is not DSH's either: the market's entry, the standing of the shown version, the optional members of agency's index read from the raw file (the market's parser drops them) and the long description through `readEntryDetail`. Each verb that took the index as its first argument takes it as optional and defaults to agency's index, one constant in packages/agency/repo-facts; the row's `agencyIndex` overrides it and is volatile, as plugin-commands' `index` is, so one `settings.update` of each row points both at the same index while the core runs. `canListIndex` calls packages/util/plugin-market-index `parseGitMarketIndexSource` on the trimmed address where DSH calls the market's `normalizeIndexUrl`, which the market does not export; for a `git+` address that is the whole of what `normalizeIndexUrl` does (packages/boot/plugin-market/src/index-url.ts:12-14).
import type { Context, Volatile } from '@deepseek-ai/cordis'
import Schema from '@deepseek-ai/schemastery'
import { CommandError, type CommandCall, type CommandSpec } from '@agency-agency/commands'
import type PluginMarket from '@agency-agency/plugin-market'
import { parseGitMarketIndexSource } from '@agency-agency/plugin-market-index/source'
import { AGENCY_INDEX_URL, fetchAgencyIndex, standingOf, type AgencyIndex } from '@agency-agency/repo-facts'

export const name = 'store-verbs'
export const inject = ['commands', 'pluginMarket']

export interface Config {
  /** Agency's index: the default of every verb, and the index standing is decided against; read at each call, so `settings.update` changes it while running. Only a test changes it. */
  agencyIndex: Volatile<string>
}

/** The row's config as the profile writes it. */
export interface ConfigInput {
  agencyIndex?: string
}

export const Config: Schema<ConfigInput, Config> = Schema.object({
  agencyIndex: Schema.string().default(AGENCY_INDEX_URL).volatile().description('The address of agency\'s curated index.'),
})

/** The market's methods the verbs call, as the market declares them. */
export type PluginMarketMethods = Pick<PluginMarket, 'listIndexes' | 'search' | 'entry' | 'readEntryDetail'>

/** The members agency's index adds to an entry (docs/store.md), read from the raw file because the market's parser drops them. */
const OPTIONAL_MEMBERS = ['publisher', 'license', 'bugs', 'categories', 'cover', 'screenshots', 'changelog'] as const

/** DSH's tool defaults for a page of plugins (`pageOf`, tools.ts:59). */
const FIRST_OFFSET = 0
const PAGE_SIZE = 25

const target = { type: 'string', description: 'An index URL from plugin_market.list_indexes; absent, agency\'s index.', positional: true } as const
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
  /** Agency's index address, read at each call; defaults to the constant. */
  readonly agencyIndex?: () => string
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
  const agencyIndex = (): string => options.agencyIndex?.() ?? AGENCY_INDEX_URL
  const fetchIndex = options.fetchIndex ?? ((url: string) => fetchAgencyIndex(url))
  const indexOf = (params: Record<string, unknown>, key = 'target'): string => params[key] === undefined ? agencyIndex() : text(params[key])

  /**
   * Run a read of the index at `url`. A person may remove agency's index from the market's list, and the market then refuses it as an
   * unknown source, which does not say what to do; the verbs that default to agency's index say so.
   */
  async function reading<T>(url: string, work: () => Promise<T>): Promise<T> {
    try {
      return await work()
    } catch (error) {
      if ((error as { code?: unknown }).code === 'plugin-market/unknown-index' && url === agencyIndex()) {
        throw new CommandError('not_found', `agency's index (${url}) is not one of the configured indexes: add it back with \`settings.update plugin-market --patch '{"indexes":["${url}"]}'\` (with the other indexes you keep), or name an index that is configured`, { cause: error })
      }
      throw error
    }
  }

  /** The market's entry for `name`, and the version to act on: the one asked for, else the one installed by default. */
  async function listed(url: string, name: string, version: unknown) {
    const entry = await reading(url, () => market().entry(url, name))
    if (entry === undefined) throw new CommandError('not_found', `${name} is not listed in ${url}`)
    const wanted = version === undefined ? (entry.defaultVersion ?? entry.versions[0]?.version) : text(version)
    const chosen = entry.versions.find(candidate => candidate.version === wanted)
    if (chosen === undefined) throw new CommandError('not_found', `${name} lists no version ${String(wanted)} in ${url}: it lists ${entry.versions.map(candidate => candidate.version).join(', ')}`)
    return { entry, chosen }
  }

  return [
    {
      name: 'plugin_market.list_indexes',
      summary: 'List the configured plugin indexes, each with the title of its last successful read or the error of its last failed one; an invalid git+ address is not listed, since it may hold credentials.',
      handler: () => market().listIndexes().filter(({ url }) => canListIndex(url)),
    },
    {
      name: 'plugin_market.list_plugins',
      summary: 'List the plugins one index offers (agency\'s, when none is named), optionally matching a query.',
      params: {
        target,
        query: { type: 'string', description: 'Words to match fuzzily against names, titles, descriptions, authors, keywords, categories and labels; absent, every plugin in index order.' },
        offset: { type: 'number', description: 'Zero-based offset; defaults to 0.' },
        limit: { type: 'number', description: 'Page size; defaults to 25.' },
      },
      handler: (params) => {
        const words = params.query === undefined ? '' : text(params.query)
        const url = indexOf(params)
        return reading(url, () => market().search(url, {
          text: words, sort: { kind: words.trim() === '' ? 'index' : 'relevance' },
          offset: params.offset === undefined ? FIRST_OFFSET : Number(params.offset),
          limit: params.limit === undefined ? PAGE_SIZE : Number(params.limit),
        }))
      },
    },
    {
      name: 'plugin_market.list_versions',
      summary: 'List the versions of one plugin of an index (agency\'s, when none is named), each with the install target to give install_bundle (--registry and --expected). `list_versions <name>` or `list_versions <index> <name>`.',
      params: {
        target,
        name: { type: 'string', description: 'A plugin name from plugin_market.list_plugins.', positional: true },
      },
      handler: async (params) => {
        // Both arguments are positional and the first is optional: a lone argument is the name.
        let url = params.target === undefined ? undefined : text(params.target)
        let name = params.name === undefined ? undefined : text(params.name)
        if (name === undefined && url !== undefined && !/^(?:https?|git\+(?:https|ssh)):\/\//u.test(url)) [url, name] = [undefined, url]
        if (name === undefined) throw new CommandError('invalid_params', 'missing required parameter "name"')
        const from = url ?? agencyIndex()
        const found = await reading(from, () => market().entry(from, name))
        if (found === undefined) throw new CommandError('not_found', `${name} is not listed in ${from}`)
        return found
      },
    },
    {
      name: 'plugin_market.show',
      summary: 'Show one plugin of an index (agency\'s, when none is named): the market\'s entry, whether it is first-party, listed or third-party, the members agency\'s index adds (publisher, licence, bugs, categories, cover, screenshots, changelog) and its long description.',
      params: {
        name: { type: 'string', description: 'A plugin name from plugin_market.list_plugins.', required: true, positional: true },
        index,
        version: { type: 'string', description: 'The version to show; absent, the one installed by default.' },
      },
      handler: async (params) => {
        const url = indexOf(params, 'index')
        const name = text(params.name)
        const { entry, chosen } = await listed(url, name, params.version)
        // Standing is decided against agency's index, whichever index the entry was found in.
        const home = agencyIndex()
        const agency = await fetchIndex(home)
        const standing = standingOf(chosen.install.spec, agency.ok ? agency.index : undefined)
        const raw = url === home ? agency : isFileIndex(url) ? await fetchIndex(url) : undefined
        const rawEntry = raw?.ok === true ? raw.entries.find(candidate => candidate.name === name) : undefined
        const optional = Object.fromEntries(OPTIONAL_MEMBERS.filter(member => rawEntry?.[member] !== undefined).map(member => [member, rawEntry?.[member]]))
        let detail: unknown
        try {
          const read = await market().readEntryDetail(url, name, chosen.version, 'en')
          detail = read.status === 'found' ? { status: 'found', origin: read.origin, markdown: read.markdown } : { status: 'none' }
        } catch (error) {
          detail = { status: 'unavailable', reason: (error as Error).message }
        }
        return {
          ...entry, shownVersion: chosen.version, standing,
          ...agency.ok ? {} : { standingNote: `agency's index could not be read (${agency.error}), so nothing counts as listed` },
          ...raw === undefined || raw.ok ? {} : { optionalNote: `the index file could not be read for its optional members (${raw.error})` },
          optional, detail,
        }
      },
    },
    {
      name: 'plugin_market.install',
      summary: 'Install one plugin an index lists (agency\'s, when none is named) through install_bundle, so standing, the expected package and approval are install_bundle\'s own.',
      params: {
        name: { type: 'string', description: 'A plugin name from plugin_market.list_plugins.', required: true, positional: true },
        index,
        version: { type: 'string', description: 'The version to install; absent, the one installed by default.' },
      },
      handler: async (params, call: CommandCall) => {
        const { entry, chosen } = await listed(indexOf(params, 'index'), text(params.name), params.version)
        // The table's own install_bundle: this verb decides nothing install_bundle decides.
        return ctx.commands.dispatch('install_bundle', {
          target: chosen.install.spec,
          ...chosen.install.registry === undefined ? {} : { registry: chosen.install.registry },
          expected: { name: entry.name, version: chosen.version },
        }, call)
      },
    },
  ]
}

/** Register the verbs. They leave the command table with this plugin, which is off while the plugin market is. */
export function apply(ctx: Context, config?: Config): void {
  for (const spec of storeCommands(ctx, undefined, config === undefined ? {} : { agencyIndex: () => config.agencyIndex.get() })) ctx.commands.register(spec)
}
