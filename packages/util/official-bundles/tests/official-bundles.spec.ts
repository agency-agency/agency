/** Shipped profile templates, and the offline catalogs that do not depend on installed provider packages or registry requests. */

import { describe, expect, it } from 'vitest'
import {
  CONNECTOR_BUNDLES, OFFICIAL_CONNECTOR_CATALOG,
  OFFICIAL_ON_DEMAND_CATALOG, ON_DEMAND_BUNDLES, OPTIONAL_BUNDLES, PROFILE_TEMPLATES, PROTECTED_PLUGINS,
} from '../src/index.ts'

describe('Official catalogs', () => {
  it('offers nothing on demand', () => {
    expect(ON_DEMAND_BUNDLES).toEqual([])
  })

  it('ships no optional bundle', () => {
    expect(OPTIONAL_BUNDLES).toEqual([])
  })

  it.each([
    ['on-demand', ON_DEMAND_BUNDLES, OFFICIAL_ON_DEMAND_CATALOG],
    ['connector', CONNECTOR_BUNDLES, OFFICIAL_CONNECTOR_CATALOG],
  ] as const)('embeds offline localized metadata for each %s bundle in list order', (_list, names, catalog) => {
    expect(catalog.map(entry => entry.packageName)).toEqual(names)
    for (const entry of catalog) {
      expect(entry.meta.icon).toMatch(/^data:image\/svg\+xml;base64,/)
      for (const text of [entry.meta.title, entry.meta.description]) {
        expect(text.en).toMatch(/\S/)
        expect(text.zh).toMatch(/\S/)
      }
      expect(entry).not.toHaveProperty('version')
    }
  })
})

describe('Shipped profile templates', () => {
  it('stack the store client bundle and agency\'s own bundle on base', () => {
    expect(PROFILE_TEMPLATES).toEqual({
      default: { bundles: ['@agency-agency/base', '@agency-agency/experimental-plugin-market-bundle', '@agency-agency/bundle'] },
    })
  })
})

describe('Protected plugins', () => {
  it('are the rows management itself needs, and no agent, model or web row', () => {
    expect([...PROTECTED_PLUGINS].sort()).toEqual([
      '@agency-agency/commands',
      '@agency-agency/commands-socket',
      '@agency-agency/hmr',
      '@agency-agency/host-plugin-inventory',
      '@agency-agency/inventory',
      '@agency-agency/plugin-commands',
      '@agency-agency/plugin-manager',
      '@deepseek-ai/cordis-plugin-include',
      '@deepseek-ai/cordis-plugin-loader',
      '@deepseek-ai/cordis-plugin-timer',
    ])
  })
})
