// Donors: scripts/names/forward.pl of this repository (the name table's `$L` and its two rules for DSH package names); deepseek-ai/deepseek-harness@841f76d3 packages/boot/app-boot/tests (a bundle's `patch` as one file or a list) and vendor/include tests (`parseEntryYaml` with `!!js`).
// Changed: new. The list of lifted packages in src/dsh.ts is a copy of the name table's: the first case reads forward.pl and fails when they differ.
import { readFileSync } from 'node:fs'
import { expect, it } from 'vitest'
import { agencyName, dshPackages, LIFTED, namedPatchFiles, patchFacts, patchFiles } from '../src/dsh.ts'

it('the lifted packages are the name table\'s own list, in its order', () => {
  const table = readFileSync(new URL('../../../../scripts/names/forward.pl', import.meta.url), 'utf8')
  const listed = /\$L = '([^']+)'/.exec(table)?.[1]
  expect(listed).toBeDefined()
  expect(LIFTED).toEqual(listed!.split('|'))
})

it('names a DSH package by the name table: lifted packages and the DSH command have agency names, the rest none', () => {
  expect(agencyName('@deepseek-ai/dsh-plugin-manager')).toBe('@agency-agency/plugin-manager')
  expect(agencyName('@deepseek-ai/dsh-settings')).toBe('@agency-agency/settings')
  expect(agencyName('@deepseek-ai/dsh')).toBe('@agency-agency/agency')
  expect(agencyName('@deepseek-ai/dsh-agent')).toBeNull()
  // agency has a package of its own named `commands`; DSH's `dsh-commands` is not lifted, so agency does not have it.
  expect(agencyName('@deepseek-ai/dsh-commands')).toBeNull()
  expect(agencyName('@deepseek-ai/dsh-plugin-manager-x')).toBeNull()
})

it('finds each DSH package once among names and module paths, and leaves everything else out', () => {
  expect(dshPackages(['@deepseek-ai/dsh-agent', '@deepseek-ai/cordis', 'react', '@deepseek-ai/dsh-plugin-manager/src/x.ts', '@deepseek-ai/dsh-agent', '@deepseek-ai/dsh', 'dsh-ace-music', '@deepseek-ai/dshx'])).toEqual([
    { name: '@deepseek-ai/dsh', agency: '@agency-agency/agency' },
    { name: '@deepseek-ai/dsh-agent', agency: null },
    { name: '@deepseek-ai/dsh-plugin-manager', agency: '@agency-agency/plugin-manager' },
  ])
})

it('reads the patch files a bundle names, one or several, inside the package only', () => {
  expect(patchFiles({ patch: './cordis.patch.yml' })).toEqual(['cordis.patch.yml'])
  expect(patchFiles({ patch: ['a.yml', './b/c.yml'] })).toEqual(['a.yml', 'b/c.yml'])
  expect(patchFiles({ patch: '../outside.yml' })).toEqual([])
  expect(patchFiles({ patch: '/etc/passwd' })).toEqual([])
  expect(patchFiles({ patch: 3 })).toEqual([])
  expect(patchFiles(undefined)).toEqual([])
  expect(namedPatchFiles({ patch: ['./a.yml', '../outside.yml', '/etc/passwd'] })).toEqual(['a.yml', '../outside.yml', '/etc/passwd'])
})

it('lists the rows a patch inserts, group members included, and the rows it changes, without loading anything', () => {
  const facts = patchFacts([
    "- insert:\n    - id: one\n      name: '@deepseek-ai/dsh-mcp-client'\n      disabled: !!js \"!ctx.get('x')\"\n    - id: g\n      name: group\n      group: true\n      config:\n        - id: two\n          name: ./two.mjs\n",
    '- id: plugin-manager\n  config:\n    registry: https://registry.example/\n',
    'not: [a list',
    'just: a map\n',
  ])
  expect(facts).toEqual({
    rows: [{ id: 'one', name: '@deepseek-ai/dsh-mcp-client' }, { id: 'g', name: 'group' }, { id: 'two', name: './two.mjs' }],
    overrides: ['plugin-manager'],
  })
})
