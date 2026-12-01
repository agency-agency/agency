// Donors: deepseek-ai/deepseek-harness@841f76d3 packages/bundle/base/tests/base.spec.ts (the manifest's bundle.patch
// field names a parseable patch list; the row ids) and packages/experimental/plugin-market-bundle/tests/patch.spec.ts here.
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { resolve } from 'node:path'
import { expect, it } from 'vitest'
import { parseEntryYaml } from '@deepseek-ai/cordis-plugin-include'

it('inserts agency\'s own rows through the agency.bundle.patch manifest field, the console logger first and the socket off without a profile', () => {
  const root = fileURLToPath(new URL('..', import.meta.url))
  const manifest = JSON.parse(
    readFileSync(resolve(root, 'package.json'), 'utf8'),
  ) as {
    dependencies?: Record<string, string>
    agency?: { bundle?: { patch?: string } }
  }
  expect(manifest.agency?.bundle?.patch).toBe('./cordis.patch.yml')
  const parsed = parseEntryYaml(readFileSync(resolve(root, manifest.agency!.bundle!.patch!), 'utf8'))
  const rows = (parsed as { insert?: { id?: string; name?: string; disabled?: unknown }[] }[]).flatMap(patch => patch.insert ?? [])
  expect(rows.map(row => [row.id, row.name])).toEqual([
    ['logger-console', '@deepseek-ai/cordis-plugin-logger-console'],
    ['commands', '@agency-agency/commands'],
    ['commands-socket', '@agency-agency/commands-socket'],
    ['inventory', '@agency-agency/inventory'],
    ['plugin-commands', '@agency-agency/plugin-commands'],
    ['store-verbs', '@agency-agency/store-verbs'],
    ['cordis-accounts', '@agency-agency/account'],
  ])
  expect(rows.find(row => row.id === 'commands-socket')?.disabled).toEqual({ __jsExpr: "!ctx.get('profileContext')" })
  expect(rows.find(row => row.id === 'logger-console')).toMatchObject({ config: { colors: false, levels: { default: 3 }, showTime: '' } })
  expect(Object.keys(manifest.dependencies ?? {}).sort()).toEqual(rows.map(row => row.name).sort())
})
