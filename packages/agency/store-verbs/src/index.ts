// Donors: deepseek-ai/deepseek-harness@841f76d3 packages/boot/plugin-market/src/tools.ts (93-169: the tool `plugin_market`, its three actions `list_indexes`, `list_plugins` and `list_versions`, their parameters `target` (an index URL), `name`, `query`, `offset`, `limit`, the page defaults offset 0 and limit 25 (`pageOf`, 59-65), the query's `sort` of `index` for an empty text and `relevance` otherwise, `canListIndex` (70-79) and its filter of `list_indexes` (101), and the refusal for a plugin the index does not list); packages/boot/plugin-market/src/index.ts (`listIndexes` 181, `search` 230, `entry` 265: the three public methods each verb calls, and what the market answers: `install: { spec, registry? }` on every listed version).
// Changed: no donor registers these verbs on a command table (DSH exposes them as a model tool, which is cut as agentic), so each handler is a thin call that returns the market's own answer, without the tool's English-only, truncated and per-field reshaping or its page of versions. The verbs keep DSH's tool name as the command prefix (`plugin_market.list_plugins`) because `list_plugins` is already the plugin manager's verb. There is no verb that changes the list of indexes (DSH: "Only the user can add or remove index sources"): that is `settings.update` on the store row. There is no install verb: the install target a listed version carries goes to `install_bundle` with `--registry` and `--expected`. `canListIndex` calls packages/util/plugin-market-index `parseGitMarketIndexSource` on the trimmed address where DSH calls the market's `normalizeIndexUrl`, which the market does not export; for a `git+` address that is the whole of what `normalizeIndexUrl` does (packages/boot/plugin-market/src/index-url.ts:12-14).
import type { Context } from '@deepseek-ai/cordis'
import { CommandError, type CommandSpec } from '@agency-agency/commands'
import type PluginMarket from '@agency-agency/plugin-market'
import { parseGitMarketIndexSource } from '@agency-agency/plugin-market-index/source'

export const name = 'store-verbs'
export const inject = ['commands', 'pluginMarket']

/** The market's methods the verbs call, as the market declares them. */
export type PluginMarketMethods = Pick<PluginMarket, 'listIndexes' | 'search' | 'entry'>

/** DSH's tool defaults for a page of plugins (`pageOf`, tools.ts:59). */
const FIRST_OFFSET = 0
const PAGE_SIZE = 25

const target = { type: 'string', description: 'An index URL from plugin_market.list_indexes.', required: true, positional: true } as const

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

/**
 * The verbs, as command specs over the market `market` returns. `market` is read at each call, so a market that was
 * switched off and on again is the one called.
 * @param ctx The plugin's Context.
 * @param market The plugin market (or a stand-in with its method signatures).
 * @returns The specs to register.
 */
export function storeCommands(ctx: Context, market: () => PluginMarketMethods = () => ctx.pluginMarket): CommandSpec[] {
  return [
    {
      name: 'plugin_market.list_indexes',
      summary: 'List the configured plugin indexes, each with the title of its last successful read or the error of its last failed one; an invalid git+ address is not listed, since it may hold credentials.',
      handler: () => market().listIndexes().filter(({ url }) => canListIndex(url)),
    },
    {
      name: 'plugin_market.list_plugins',
      summary: 'List the plugins one index offers, optionally matching a query.',
      params: {
        target,
        query: { type: 'string', description: 'Words to match fuzzily against names, titles, descriptions, authors, keywords, categories and labels; absent, every plugin in index order.' },
        offset: { type: 'number', description: 'Zero-based offset; defaults to 0.' },
        limit: { type: 'number', description: 'Page size; defaults to 25.' },
      },
      handler: (params) => {
        const words = params.query === undefined ? '' : text(params.query)
        return market().search(text(params.target), {
          text: words, sort: { kind: words.trim() === '' ? 'index' : 'relevance' },
          offset: params.offset === undefined ? FIRST_OFFSET : Number(params.offset),
          limit: params.limit === undefined ? PAGE_SIZE : Number(params.limit),
        })
      },
    },
    {
      name: 'plugin_market.list_versions',
      summary: 'List the versions of one plugin of an index, each with the install target to give install_bundle (--registry and --expected).',
      params: {
        target,
        name: { type: 'string', description: 'A plugin name from plugin_market.list_plugins.', required: true, positional: true },
      },
      handler: async (params) => {
        const listed = await market().entry(text(params.target), text(params.name))
        if (listed === undefined) throw new CommandError('not_found', `${text(params.name)} is not listed in ${text(params.target)}`)
        return listed
      },
    },
  ]
}

/** Register the verbs. They leave the command table with this plugin, which is off while the plugin market is. */
export function apply(ctx: Context): void {
  for (const spec of storeCommands(ctx)) ctx.commands.register(spec)
}
