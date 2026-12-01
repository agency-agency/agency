// Donors: deepseek-ai/deepseek-harness@841f76d3 apps/plugin-market-generator/tests/discovery.spec.ts (package.json fixtures with a bundle key); Orca's `cover` and `screenshots` members.
import { expect, it } from 'vitest'
import { RepoFactsError, manifestFacts } from '../src/index.ts'

const bytes = (value: unknown) => new TextEncoder().encode(JSON.stringify(value))

it('reads the facts of an agency plugin and the listing members', () => {
  const facts = manifestFacts(bytes({
    name: 'p', version: '1.2.3', description: 'd', license: 'MIT', repository: { type: 'git', url: 'git+https://x.example/o/r.git' },
    author: { name: 'Ann' }, bugs: { url: 'https://x.example/o/r/issues' }, categories: ['Tools', 7, 'Themes'],
    engines: { node: '>=24', bad: 1 }, peerDependencies: { '@agency-agency/agency': '*' }, dependencies: { left: '1.0.0' },
    scripts: { postinstall: 'node x', test: 'vitest', prepare: 'tsc' },
    agency: {
      bundle: { patch: './p.yml' }, cover: { path: 'assets/c.png', alt: 'Cover' },
      screenshots: [{ path: 'a.png', alt: 'A', caption: 'cap', theme: 'dark' }, { path: 'b.png' }, { path: 'c.png', alt: 'C', theme: 'sepia' }],
    },
  }))
  expect(facts).toEqual({
    name: 'p', version: '1.2.3', description: 'd', agencyBundle: true, dshBundle: false,
    engines: { node: '>=24' }, peers: { '@agency-agency/agency': '*' }, dependencies: { left: '1.0.0' },
    scripts: { postinstall: 'node x', prepare: 'tsc' }, license: 'MIT', repository: 'git+https://x.example/o/r.git', author: 'Ann',
    categories: ['Tools', 'Themes'], bugs: 'https://x.example/o/r/issues', cover: { path: 'assets/c.png', alt: 'Cover' },
    screenshots: [{ path: 'a.png', alt: 'A', caption: 'cap', theme: 'dark' }, { path: 'c.png', alt: 'C' }],
  })
})

it('tells a DSH plugin from an agency plugin, and reads a bare package', () => {
  expect(manifestFacts(bytes({ name: 'd', dsh: { bundle: { patch: 'x' } } }))).toMatchObject({ agencyBundle: false, dshBundle: true })
  expect(manifestFacts(bytes({ name: 'n', agency: {} }))).toMatchObject({ agencyBundle: false, dshBundle: false })
  expect(manifestFacts(bytes({ author: 'Bo <b@x.example>', license: { type: 'ISC' }, bugs: 'https://x.example/i', repository: 'github:o/r' })))
    .toMatchObject({ author: 'Bo <b@x.example>', license: 'ISC', bugs: 'https://x.example/i', repository: 'github:o/r', categories: [], screenshots: [], engines: {}, scripts: {} })
})

it('refuses bytes that are not a JSON object', () => {
  for (const text of ['not json', '[]', 'null']) {
    expect(() => manifestFacts(new TextEncoder().encode(text)), text).toThrow(RepoFactsError)
  }
})
