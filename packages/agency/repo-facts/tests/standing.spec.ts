// Donors: Orca's catalog rule (standing from the catalog's address; "The publisher is the repository owner"); packages/agency/store-verbs/tests/stand-in.ts (`listing`, an index entry whose source is a Git repository).
import { parseMarketIndex } from '@agency-agency/plugin-market-index'
import { expect, it } from 'vitest'
import { standingOf } from '../src/index.ts'

const A = 'a'.repeat(40)
const B = 'b'.repeat(40)
const entry = (name: string, url: string, commit: string, path?: string) => ({
  name, versions: [{ version: '1.0.0', publishTimestamp: 1, source: { type: 'git', url, commit, ...path === undefined ? {} : { path } } }],
})
const index = parseMarketIndex({
  format: 1, title: 'T', plugins: [
    entry('agency-example-plugin', 'https://github.com/agency-agency/example-plugin', A),
    entry('someone-plugin', 'https://github.com/someone/plugin', B),
    entry('in-a-folder', 'https://github.com/someone/mono', A, 'packages/x'),
    { name: 'from-npm', versions: [{ version: '1.0.0', publishTimestamp: 1, source: { type: 'npm' } }] },
  ],
}, 'https://index.example/index.json')

it('is first-party for a listed commit of an agency-agency repository, whatever the spelling and letter case', () => {
  for (const source of [
    `github:agency-agency/example-plugin#${A}`, `github:Agency-Agency/Example-Plugin#${A.toUpperCase()}`,
    `git+https://github.com/agency-agency/example-plugin.git#${A}`, `git+ssh://git@github.com/agency-agency/example-plugin.git#${A}`,
  ]) expect(standingOf(source, index), source).toBe('first-party')
})

it('is listed for a listed commit of another owner, and the directory counts', () => {
  expect(standingOf(`github:someone/plugin#${B}`, index)).toBe('listed')
  expect(standingOf(`git+https://github.com/someone/mono.git#${A}&path:/packages/x`, index)).toBe('listed')
  expect(standingOf(`github:someone/mono#${A}`, index)).toBe('third-party')
})

it('is third-party for an unlisted commit of a listed repository, an unpinned or other source, and when the name matches but the repository does not', () => {
  for (const source of [
    `github:agency-agency/example-plugin#${B}`, 'github:agency-agency/example-plugin', 'github:agency-agency/example-plugin#main',
    `github:impostor/example-plugin#${A}`, 'agency-example-plugin@1.0.0', 'left-pad', '/tmp/x.tgz', 'https://x.example/p.tgz',
  ]) expect(standingOf(source, index), source).toBe('third-party')
})

it('is folder for a link: source, listed or not, and third-party for everything when the index could not be read', () => {
  expect(standingOf('link:/home/someone/plugin', index)).toBe('folder')
  expect(standingOf('link:/home/someone/plugin', undefined)).toBe('folder')
  expect(standingOf(`github:agency-agency/example-plugin#${A}`, undefined)).toBe('third-party')
})
