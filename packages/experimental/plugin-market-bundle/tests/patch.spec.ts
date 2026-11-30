/**
 * The bundle's patch inserts the market service and no web page.
 * Shape: deepseek-ai/deepseek-harness@841f76d3 packages/bundle/base/tests/base.spec.ts; dsh has no test for this bundle.
 */

import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { resolve } from 'node:path'
import { expect, it } from 'vitest'
import { parseEntryYaml } from '@deepseek-ai/cordis-plugin-include'

it('inserts the plugin-market row and no web page through the agency.bundle.patch manifest field', () => {
  const root = fileURLToPath(new URL('..', import.meta.url))
  const manifest = JSON.parse(
    readFileSync(resolve(root, 'package.json'), 'utf8'),
  ) as {
    dependencies?: Record<string, string>
    agency?: { bundle?: { patch?: string } }
  }
  const parsed = parseEntryYaml(readFileSync(resolve(root, manifest.agency!.bundle!.patch!), 'utf8'))
  const rows = (parsed as { insert?: { id?: string; name?: string }[] }[]).flatMap(patch => patch.insert ?? [])
  expect(rows.map(row => [row.id, row.name])).toEqual([['plugin-market', '@agency-agency/plugin-market']])
  expect(Object.keys(manifest.dependencies ?? {})).toEqual(['@agency-agency/plugin-market'])
})
