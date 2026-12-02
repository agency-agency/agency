// Donors: deepseek-ai/deepseek-harness@841f76d3 packages/boot/plugin-market/src/index.ts (`search` 222-246 and `entry` 256-259: the page and the entry the market answers; `listingOf` 483-507: each version with its install target, its compatibility and the default version; `installationOf` 509-518) and packages/boot/plugin-market/src/search.ts (`MarketSearch.select`: every word must match a word of some field of a plugin, the order `index` or `relevance`).
// Changed: the market answers only for an index in its configured list and has no entry point that takes a parsed document (its document reader is private, and `MarketSearch` is not part of its public face), so the verbs that name no index read agency's index here, through repo-facts, and answer in the market's own shapes. The matching is plain: lower-cased words, each a prefix of a word of the name, title, description, author, keywords, category or label titles, in index order for no text and the number of matching words first otherwise; DSH's fuzzy matching (edit distance, CJK pairs) is not carried. A version's compatibility is `compatible` (agency's index lists no `engines.agency`, and a version of another index that has one is shown with its requirement), `update` is false, and an installation's status is `not-installed`, `provided`, `installed` or `different-version`, with `update-available` when the installed version is a lower dotted number.
import { marketInstallTarget, type MarketIndex, type MarketPlugin } from '@agency-agency/plugin-market-index'

type Text = MarketPlugin['title']

export interface InstalledBundle {
  readonly name: string
  readonly installed: boolean
  readonly availability?: string
  readonly version?: string
  /** The spec the profile saved for it, as the plugin manager's `listBundles` gives it. */
  readonly source?: string
}

export interface OwnVersion {
  readonly version: string
  readonly publishTimestamp: number
  readonly source: MarketPlugin['versions'][number]['source']
  readonly engines: MarketPlugin['versions'][number]['engines']
  readonly install: { readonly spec: string; readonly registry?: string }
  readonly compatibility: { readonly compatible: true } | { readonly compatible: false; readonly requirements: { readonly agency: string } }
  readonly update: false
}

export interface OwnEntry extends Omit<MarketPlugin, 'versions'> {
  readonly versions: readonly OwnVersion[]
  readonly defaultVersion?: string
  readonly installation: { readonly status: string; readonly installedVersion?: string }
}

export interface OwnPage {
  readonly url: string
  readonly title: Text
  readonly description?: Text
  readonly metadata: MarketIndex['metadata']
  readonly fetchedAt: number
  readonly entries: readonly OwnEntry[]
  readonly total: number
  readonly nextOffset: number | null
}

const words = (text: string): string[] => text.normalize('NFKC').toLowerCase().match(/[\p{L}\p{M}\p{N}]+/gu) ?? []
const variants = (text: Text): string[] => text === undefined ? [] : typeof text === 'string' ? [text] : Object.values(text)

/** The dotted numbers of a version, without a prerelease or build part. */
const core = (version: string): number[] => version.split(/[-+]/u)[0]?.split('.').map(Number) ?? []

function lower(installed: string, listed: string): boolean {
  const [a, b] = [core(installed), core(listed)]
  for (let at = 0; at < Math.max(a.length, b.length); at += 1) {
    const [x, y] = [a[at] ?? 0, b[at] ?? 0]
    if (x !== y) return x < y
  }
  return false
}

/** The words of one plugin that a query word may begin. */
function searchable(index: MarketIndex, plugin: MarketPlugin): string[] {
  const { category, keywords, labels } = plugin.metadata
  const declared = (map: Readonly<Record<string, { readonly title: Text }>>, id: string): string[] => variants(map[id]?.title)
  return [
    plugin.name, ...variants(plugin.title), ...variants(plugin.description), plugin.author ?? '', ...keywords,
    ...category === undefined ? [] : declared(index.metadata.categories, category),
    ...labels.flatMap(label => declared(index.metadata.labels, label)),
  ].flatMap(words)
}

/** One plugin as the market lists it, with the profile's bundles. */
export function annotate(plugin: MarketPlugin, bundles: readonly InstalledBundle[]): OwnEntry {
  const versions = plugin.versions.map((version): OwnVersion => ({
    ...version,
    install: marketInstallTarget(plugin.name, version),
    compatibility: version.engines.agency === undefined ? { compatible: true } : { compatible: false, requirements: { agency: version.engines.agency } },
    update: false,
  }))
  const compatible = versions.filter(version => version.compatibility.compatible)
  const stable = plugin.versions.some(version => !version.version.includes('-'))
  const defaultVersion = compatible.find(version => !stable || !version.version.includes('-'))?.version
  const measured = defaultVersion ?? versions[0]?.version ?? ''
  const bundle = bundles.find(candidate => candidate.name === plugin.name)
  let installation: OwnEntry['installation'] = { status: 'not-installed' }
  if (bundle !== undefined && (bundle.installed || bundle.availability === 'installation')) {
    if (!bundle.installed) installation = { status: 'provided', ...bundle.version === undefined ? {} : { installedVersion: bundle.version } }
    else if (bundle.version === undefined) installation = { status: 'different-version' }
    else if (bundle.version === measured) installation = { status: 'installed', installedVersion: bundle.version }
    else installation = { status: lower(bundle.version, measured) ? 'update-available' : 'different-version', installedVersion: bundle.version }
  }
  return { ...plugin, versions, ...defaultVersion === undefined ? {} : { defaultVersion }, installation }
}

/**
 * One page of the plugins of a parsed index that match a text, as the market's `search` answers.
 * @param url - the index address.
 * @param index - the parsed index.
 * @param query - the text, the relevance order or the index order, and the page.
 * @param bundles - the profile's bundles, for each entry's installation.
 */
export function searchOwn(url: string, index: MarketIndex, query: { text: string; offset: number; limit: number }, bundles: readonly InstalledBundle[]): OwnPage {
  if (!Number.isSafeInteger(query.offset) || query.offset < 0) throw new RangeError('offset must be a non-negative integer')
  if (!Number.isInteger(query.limit) || query.limit < 1 || query.limit > 100) throw new RangeError('limit must be an integer from 1 to 100')
  const terms = words(query.text)
  const scored = index.plugins.map((plugin, position) => {
    const have = searchable(index, plugin)
    const hits = terms.map(term => have.some(word => word.startsWith(term)))
    return { plugin, position, score: hits.filter(Boolean).length, all: hits.every(Boolean) }
  }).filter(candidate => terms.length === 0 || candidate.all)
  const matching = terms.length === 0 ? scored : scored.sort((a, b) => Number(b.plugin.name.toLowerCase().includes(terms[0] as string)) - Number(a.plugin.name.toLowerCase().includes(terms[0] as string)) || a.position - b.position)
  const page = matching.slice(query.offset, query.offset + query.limit)
  const next = query.offset + page.length
  return {
    url, title: index.title, ...index.description === undefined ? {} : { description: index.description },
    metadata: index.metadata, fetchedAt: Date.now(),
    entries: page.map(candidate => annotate(candidate.plugin, bundles)),
    total: matching.length, nextOffset: next < matching.length ? next : null,
  }
}
