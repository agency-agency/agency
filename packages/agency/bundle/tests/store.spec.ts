// Donors: deepseek-ai/deepseek-harness@841f76d3 packages/experimental/plugin-market-bundle/tests/patch.spec.ts (a patch file read through the manifest and parsed with parseEntryYaml) and vendor/include/src/patch.ts (`applyPatches`, run here over the market's row exactly as the profile does); the rules of the curated store (store/ and scripts/store-index.ts).
// Changed: new. agency's bundle patch sets the market's indexes to agency's index; the committed index passes the rules; each rule fails on the entry it forbids.
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { applyEntryPatches, parseEntryYaml, type PatchOptions } from '@deepseek-ai/cordis-plugin-include'
import { AGENCY_INDEX_URL } from '@agency-agency/repo-facts'
import { checkCommitted, checkIndex, describeProblem, FIRST_PARTY_LABEL, ROOT } from '../../../../scripts/store-index.ts'

const bundleRoot = fileURLToPath(new URL('..', import.meta.url))
const patches = parseEntryYaml(readFileSync(resolve(bundleRoot, 'cordis.patch.yml'), 'utf8')) as PatchOptions[]

describe('the default index', () => {
  it('sets the market\'s indexes to agency\'s index and leaves the rest of the market\'s row alone', () => {
    // The row as the store bundle inserts it (packages/experimental/plugin-market-bundle/cordis.patch.yml).
    const market = { id: 'plugin-market', name: '@agency-agency/plugin-market', disabled: { __jsExpr: "!ctx.get('profileContext')" } }
    const { data } = applyEntryPatches([market as never], patches)
    expect(data.find(row => row.id === 'plugin-market')).toEqual({ ...market, config: { indexes: [AGENCY_INDEX_URL] } })
  })

  it('is the address repo-facts calls agency\'s index, which is where store/index.json is served', () => {
    const patch = patches.find(candidate => (candidate as { id?: string }).id === 'plugin-market') as { config?: { indexes?: string[] } } | undefined
    expect(patch?.config?.indexes).toEqual([AGENCY_INDEX_URL])
    expect(AGENCY_INDEX_URL).toBe('https://raw.githubusercontent.com/agency-agency/agency/main/store/index.json')
  })
})

describe('the committed index', () => {
  it('passes the rules of the curated store and lists the example plugin', () => {
    expect(checkCommitted(ROOT).map(describeProblem)).toEqual([])
    const index = JSON.parse(readFileSync(resolve(ROOT, 'store', 'index.json'), 'utf8')) as { plugins: { name: string }[] }
    expect(index.plugins.map(plugin => plugin.name)).toContain('agency-example-plugin')
  })
})

const commit = 'a'.repeat(40)
const repository = 'https://github.com/acme/widget'

/** An index of one entry with the members a store entry has; `change` adjusts the entry or its first version. */
function indexOf(change: (plugin: Record<string, unknown>, version: Record<string, unknown>) => void = () => undefined, owner = 'acme'): string {
  const url = `https://github.com/${owner}/widget`
  const version: Record<string, unknown> = { version: '1.0.0', publishTimestamp: 1, source: { type: 'git', url, commit } }
  const plugin: Record<string, unknown> = {
    name: 'widget', title: 'widget', description: 'A widget.', versions: [version], publisher: owner,
    ...owner === 'agency-agency' ? { metadata: { labels: [FIRST_PARTY_LABEL] } } : {},
  }
  change(plugin, version)
  return JSON.stringify({ format: 1, title: 'agency', metadata: { labels: { [FIRST_PARTY_LABEL]: { title: 'First-party' } } }, plugins: [plugin] })
}

const rules = (contents: string, sources: string[] = [repository]) => checkIndex(contents, sources).map(problem => `${problem.entry}: ${problem.rule}`)

describe('the rules of the curated store', () => {
  it('passes an entry pinned to a full commit at the root of a listed repository', () => {
    expect(rules(indexOf())).toEqual([])
    expect(rules(indexOf(undefined, 'agency-agency'), ['https://github.com/agency-agency/widget'])).toEqual([])
  })

  it('fails an entry with a path, because the account cannot carry a subdirectory', () => {
    expect(rules(indexOf((_plugin, version) => { (version.source as Record<string, unknown>).path = 'packages/widget' }))).toEqual(['widget: root'])
  })

  it('fails an entry with an engine range, whatever the range', () => {
    expect(rules(indexOf((_plugin, version) => { version.engines = { agency: '*' } }))).toEqual(['widget: no-engines'])
    expect(rules(indexOf((_plugin, version) => { version.engines = { agency: '>=1.0.0' } }))).toEqual(['widget: no-engines'])
  })

  it('fails an entry that is not pinned to a full commit, which the lifted parser itself refuses', () => {
    for (const bad of ['abc1234', 'A'.repeat(40), 'a'.repeat(41)]) {
      const contents = indexOf((_plugin, version) => { (version.source as Record<string, unknown>).commit = bad })
      expect(rules(contents)).toEqual(['index: parse'])
      expect(checkIndex(contents, [repository])[0]?.message).toMatch(/40-hex-digit commit/)
    }
  })

  it('fails an entry that is not a Git repository', () => {
    const registry = indexOf((_plugin, version) => { version.source = { type: 'npm' } })
    expect(rules(registry)).toEqual(['widget: git-source'])
  })

  it('fails an index the lifted parser refuses, and text that is not an index', () => {
    expect(rules('{"format":2,"plugins":[]}')).toEqual(['index: parse'])
    expect(rules('not json')).toEqual(['index: parse'])
  })

  it('fails an entry of a repository the source list does not name', () => {
    expect(rules(indexOf(), ['https://github.com/acme/other'])).toEqual(['widget: listed-source'])
  })

  it('computes the first-party label from the repository owner, both ways', () => {
    expect(rules(indexOf(plugin => { plugin.metadata = { labels: [FIRST_PARTY_LABEL] } }))).toEqual(['widget: first-party-label'])
    expect(rules(indexOf(plugin => { delete plugin.metadata }, 'agency-agency'), ['https://github.com/agency-agency/widget'])).toEqual(['widget: first-party-label'])
  })

  it('requires the publisher to be the repository owner, never what the manifest said', () => {
    expect(rules(indexOf(plugin => { plugin.publisher = 'agency-agency' }))).toEqual(['widget: publisher'])
  })

  it('names the entry and the rule in each line it prints', () => {
    const [problem] = checkIndex(indexOf((_plugin, version) => { version.engines = { agency: '1' } }), [repository])
    expect(describeProblem(problem!)).toMatch(/^store-index: widget: no-engines: .*engines/)
  })
})
