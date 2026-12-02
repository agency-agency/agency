// Donors: Orca's catalog rule (standing from the catalog's address; "The publisher is the repository owner"); packages/agency/store-verbs/tests/stand-in.ts (`listing`, an index entry whose source is a Git repository).
// Changed: a registry package's standing (`registryStandingOf`, `listedPackage`) is tested from the side of a stranger: look-alike names, other bytes under a listed name and version, an index that could not be read, and a `package` member the client must not believe.
import { parseMarketIndex } from '@agency-agency/plugin-market-index'
import { expect, it } from 'vitest'
import { inFirstPartyScope, listedPackage, registryStandingOf, standingOf } from '../src/index.ts'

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

/** What `fetchAgencyIndex` gives: the parsed index and the raw entries, whose `package` members the parser drops. */
function listingOf(plugins: Record<string, unknown>[]) {
  const document = { format: 1, title: 'T', plugins }
  return { index: parseMarketIndex(document, 'https://index.example/index.json'), entries: plugins }
}
const READ = `sha512-${'Rr'.repeat(43)}==`
const OTHER = `sha512-${'o'.repeat(86)}==`
const built = (name: string, more: Record<string, unknown> = {}, source: Record<string, unknown> = { type: 'git', url: `https://github.com/agency-agency/${name.split('/').at(-1) ?? ''}`, commit: A }) => ({
  name, versions: [{ version: '1.0.0', publishTimestamp: 1, source, package: { type: 'npm', integrity: READ }, ...more }],
})
const registry = listingOf([built('@agency-agency/registry-plugin'), built('@acme/listed-plugin', {}, { type: 'git', url: 'https://github.com/acme/listed-plugin', commit: B })])

it('is first-party for a registry package agency\'s index lists by name, version and equal integrity in the @agency-agency scope, and listed in another scope', () => {
  expect(registryStandingOf({ name: '@agency-agency/registry-plugin', version: '1.0.0', integrity: READ }, registry)).toBe('first-party')
  expect(registryStandingOf({ name: '@acme/listed-plugin', version: '1.0.0', integrity: READ }, registry)).toBe('listed')
  expect(listedPackage(registry, '@agency-agency/registry-plugin', '1.0.0')).toEqual({ integrity: READ })
})

it('is third-party for other bytes under a listed name and version, for none, and for a version or a name the index does not list with a package', () => {
  for (const found of [
    { name: '@agency-agency/registry-plugin', version: '1.0.0', integrity: OTHER },
    { name: '@agency-agency/registry-plugin', version: '1.0.0' },
    // Integrity is compared as written: base64 tells letter case apart.
    { name: '@agency-agency/registry-plugin', version: '1.0.0', integrity: READ.toLowerCase() },
    { name: '@agency-agency/registry-plugin', version: '1.0.1', integrity: READ },
    { name: '@agency-agency/other-plugin', version: '1.0.0', integrity: READ },
  ]) expect(registryStandingOf(found, registry), JSON.stringify(found)).toBe('third-party')
})

it('is never first-party under a look-alike of the scope, even listed with the integrity read, and the scope is one exact segment', () => {
  // Names a stranger can publish on npmjs.org: listed with the integrity read, the most they get is `listed`.
  for (const name of ['@agency-agnecy/registry-plugin', 'agency-registry-plugin', 'registry-plugin', '@agency-agency-x/registry-plugin', '@agency/registry-plugin']) {
    expect(inFirstPartyScope(name), name).toBe(false)
    expect(registryStandingOf({ name, version: '1.0.0', integrity: READ }, listingOf([built(name)])), name).toBe('listed')
    expect(registryStandingOf({ name, version: '1.0.0', integrity: READ }, registry), name).toBe('third-party')
  }
  // Spellings that are no npm name, or are not this scope: letter case, a Cyrillic letter, the scope alone, a path.
  for (const name of ['@Agency-Agency/registry-plugin', '@agency-agen\u0441y/registry-plugin', '@agency-agency', '@agency-agency/', 'agency-agency/registry-plugin', '@agency-agency/a/b']) {
    expect(inFirstPartyScope(name), name).toBe(false)
    expect(registryStandingOf({ name, version: '1.0.0', integrity: READ }, registry), name).toBe('third-party')
  }
  expect(inFirstPartyScope('@agency-agency/registry-plugin')).toBe(true)
})

it('is third-party for everything when agency\'s index could not be read', () => {
  expect(registryStandingOf({ name: '@agency-agency/registry-plugin', version: '1.0.0', integrity: READ }, undefined)).toBe('third-party')
})

it('believes no package member but the one the format says: on a Git version, of type npm, with a sha512 integrity and nothing else', () => {
  const believed = (member: unknown, source: Record<string, unknown> = { type: 'git', url: 'https://github.com/agency-agency/registry-plugin', commit: A }) => {
    const listing = listingOf([{ name: '@agency-agency/registry-plugin', versions: [{ version: '1.0.0', publishTimestamp: 1, source, package: member }] }])
    return registryStandingOf({ name: '@agency-agency/registry-plugin', version: '1.0.0', integrity: READ }, listing)
  }
  expect(believed({ type: 'npm', integrity: READ })).toBe('first-party')
  for (const member of [
    { type: 'npm', integrity: READ, registry: 'https://registry.example/' }, { type: 'git', integrity: READ }, { integrity: READ }, { type: 'npm' },
    { type: 'npm', integrity: `sha1-${'r'.repeat(27)}=` }, { type: 'npm', integrity: `sha512-${'r'.repeat(85)}==` }, { type: 'npm', integrity: `${READ} sha512-${'o'.repeat(86)}==` },
    { type: 'npm', integrity: 1 }, 'npm', [READ], null,
  ]) expect(believed(member), JSON.stringify(member)).toBe('third-party')
  // On a version whose own source is the registry, the parser keeps the version and the member is not believed.
  expect(believed({ type: 'npm', integrity: READ }, { type: 'npm' })).toBe('third-party')
  // An entry the parser drops (a version that is not exact SemVer) cannot carry one either: the parsed index is asked first.
  const unparsed = { index: registry.index, entries: [...registry.entries, { name: '@agency-agency/unlisted', versions: [{ version: '1.0.0', package: { type: 'npm', integrity: READ } }] }] }
  expect(registryStandingOf({ name: '@agency-agency/unlisted', version: '1.0.0', integrity: READ }, unparsed)).toBe('third-party')
})
