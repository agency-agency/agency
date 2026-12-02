// Donors: scripts/store-publish.spec.ts (this repository: an http server on loopback standing in for a service) and apps/plugin-market-generator/tests (an npm registry document and its tarballs).
// Changed: new. The registry is the stand-in of scripts/registry-stand-in.ts on loopback; nothing here uses the network.
import { describe, expect, it } from 'vitest'
import { serve } from '../packages/agency/repo-facts/tests/support.ts'
import { addRegistryForms } from './store-index.ts'
import { COMMIT, manifest, NAME, REPOSITORY, registry, type Release } from './registry-stand-in.ts'

const entry = (name: string, address: string, versions: string[]) => ({ name, versions: versions.map(version => ({ version, source: { type: 'git', url: address, commit: COMMIT } })) })
const documentOf = (...plugins: object[]) => ({ format: 1, plugins })

async function run(plugins: object[], packages: Record<string, Record<string, Release>>) {
  const found = await registry(packages)
  const lines: string[] = []
  const input = documentOf(...plugins)
  const before = JSON.stringify(input)
  const result = await addRegistryForms(input, { registry: found.url, warn: (line) => { lines.push(line) } })
  expect(JSON.stringify(input), 'the document it is given').toBe(before)
  const out = result.document.plugins as { versions: { version: string; package?: unknown }[] }[]
  return { ...result, lines, found, versions: out[0]?.versions ?? [] }
}

describe('addRegistryForms: a version the registry holds', () => {
  it('gets `package` with the registry\'s integrity, and says so; a version the registry lacks is named', async () => {
    const found = await run([entry(NAME, REPOSITORY, ['1.0.0', '0.9.0'])], { [NAME]: { '1.0.0': {} } })
    expect(found.problems).toEqual([])
    expect(found.versions[0]?.package).toEqual({ type: 'npm', integrity: expect.stringMatching(/^sha512-[A-Za-z0-9+/]{86}==$/u) as string })
    expect(Object.keys(found.versions[0]?.package as object)).toEqual(['type', 'integrity'])
    expect(found.versions[1]).not.toHaveProperty('package')
    expect(found.lines).toEqual([
      expect.stringMatching(/^store-index: listed @agency-agency\/widget 1\.0\.0 with its registry form \(sha512-/u),
      'store-index: listed @agency-agency/widget 0.9.0 without its registry form: the registry has no version 0.9.0',
    ])
  })

  it('is listed the moment it is published: the registry\'s age is not a rule', async () => {
    const found = await run([entry(NAME, REPOSITORY, ['1.0.0'])], { [NAME]: { '1.0.0': { published: new Date().toISOString() } } })
    expect(found.versions[0]).toHaveProperty('package')
  })

  it('takes a peer dependency of "*" on an agency package and a prerelease version', async () => {
    const found = await run([entry(NAME, REPOSITORY, ['2.0.0-beta.1'])], { [NAME]: { '2.0.0-beta.1': { manifest: manifest({ peerDependencies: { '@agency-agency/base': '*' } }, NAME, '2.0.0-beta.1') } } })
    expect(found.versions[0]).toHaveProperty('package')
  })

  it.each([
    ['deprecated', { manifest: manifest({ deprecated: 'use another' }) }, 'it is deprecated'],
    ['private', { manifest: manifest({ private: true }) }, 'it is private'],
    ['without agency.bundle', { manifest: manifest({ agency: {} }) }, 'it declares no agency.bundle'],
    ['with an engine range', { manifest: manifest({ engines: { agency: '^1.0.0' } }) }, 'it declares engines.agency ("^1.0.0")'],
    ['with a peer range on an agency package', { manifest: manifest({ peerDependencies: { '@agency-agency/base': '^1.0.0' } }) }, 'it has a peer dependency on @agency-agency/base@^1.0.0'],
    ['with a preinstall script', { manifest: manifest({ scripts: { preinstall: 'x' } }) }, 'it declares preinstall'],
    ['with an install script', { manifest: manifest({ scripts: { install: 'x' } }) }, 'it declares install'],
    ['with a postinstall script', { manifest: manifest({ scripts: { postinstall: 'x' } }) }, 'it declares postinstall'],
    ['with no publish time', { published: null }, 'the registry gives it no publish time'],
    ['whose integrity is not sha512', { integrity: 'sha1-AAAAAAAAAAAAAAAAAAAAAAAAAAA=' }, 'its registry integrity is not a sha512- value'],
    ['whose tarball is not the bytes its integrity covers', { integrity: `sha512-${'A'.repeat(86)}==` }, 'tarball does not match its registry integrity'],
    ['whose tarball holds another package', { files: { 'package.json': JSON.stringify(manifest({}, '@agency-agency/other')) } }, 'tarball package.json does not name @agency-agency/widget@1.0.0'],
    ['whose tarball has an install script the document hides', { files: { 'package.json': JSON.stringify(manifest({ scripts: { postinstall: 'x' } })) } }, 'its tarball\'s package.json: it declares postinstall'],
    ['whose tarball lacks its entry file', { manifest: manifest({ main: 'lib/index.js' }), files: { 'package.json': JSON.stringify(manifest({ main: 'lib/index.js' })) } }, 'its tarball holds no file for lib/index.js (main), so it would install and not start'],
    ['whose tarball the registry no longer serves', { tarballStatus: 404 }, 'tarball answered HTTP 404'],
  ] as const)('is named and gets no `package` when it is %s', async (_label, release, why) => {
    const found = await run([entry(NAME, REPOSITORY, ['1.0.0'])], { [NAME]: { '1.0.0': release as Release } })
    expect(found.problems).toEqual([])
    expect(found.versions[0]).not.toHaveProperty('package')
    expect(found.lines).toEqual([expect.stringContaining(`store-index: listed ${NAME} 1.0.0 without its registry form: `)])
    expect(found.lines[0]).toContain(why)
  })

  it('judges each version alone: one that fails does not take the others with it', async () => {
    const found = await run([entry(NAME, REPOSITORY, ['1.0.0', '1.1.0'])], { [NAME]: { '1.0.0': {}, '1.1.0': { manifest: manifest({ deprecated: 'x' }, NAME, '1.1.0') } } })
    expect(found.versions.map(version => 'package' in version)).toEqual([true, false])
  })

  it('names a package the registry does not hold, and is not a failure', async () => {
    const found = await run([entry(NAME, REPOSITORY, ['1.0.0'])], {})
    expect(found.problems).toEqual([])
    expect(found.lines).toEqual([`store-index: listed ${NAME} 1.0.0 without its registry form: the registry has no package ${NAME}`])
  })
})

describe('addRegistryForms: whose plugin asks the registry at all', () => {
  it('leaves alone a package that is unscoped, in another scope, or from a repository of another owner, and never asks the registry', async () => {
    const plugins = [
      entry('agency-widget', REPOSITORY, ['1.0.0']),
      entry('@acme/widget', REPOSITORY, ['1.0.0']),
      entry(NAME, 'https://github.com/acme/widget', ['1.0.0']),
      entry('@agency-agency/a/b', REPOSITORY, ['1.0.0']),
    ]
    const found = await run(plugins, { 'agency-widget': { '1.0.0': {} }, '@acme/widget': { '1.0.0': {} }, [NAME]: { '1.0.0': {} } })
    expect(found.found.requests).toEqual([])
    expect(found.lines).toEqual([])
    expect(JSON.stringify(found.document)).not.toContain('"package"')
  })
})

describe('addRegistryForms: a registry that cannot be read is not an answer', () => {
  it('stops with a `read` problem when it answers a failure, and puts nothing on the version', async () => {
    const found = await registry({ [NAME]: { '1.0.0': {} } })
    found.mode.packument = 503
    const result = await addRegistryForms(documentOf(entry(NAME, REPOSITORY, ['1.0.0'])), { registry: found.url, warn: () => undefined })
    expect(result.problems).toEqual([expect.objectContaining({ entry: NAME, rule: 'read', source: REPOSITORY, message: expect.stringContaining('registry answered HTTP 503') as string })])
    expect(JSON.stringify(result.document)).not.toContain('"package"')
  })

  it('stops when it cannot be reached', async () => {
    const result = await addRegistryForms(documentOf(entry(NAME, REPOSITORY, ['1.0.0'])), { registry: 'http://127.0.0.1:1/', warn: () => undefined })
    expect(result.problems).toEqual([expect.objectContaining({ entry: NAME, rule: 'read' })])
  })

  it('stops when the document is not JSON', async () => {
    const answer = await serve((_request, response) => { response.writeHead(200, { 'content-type': 'text/html' }); response.end('<html>') })
    const result = await addRegistryForms(documentOf(entry(NAME, REPOSITORY, ['1.0.0'])), { registry: answer.url, warn: () => undefined })
    expect(result.problems).toEqual([expect.objectContaining({ entry: NAME, rule: 'read' })])
  })

  it('stops when a tarball cannot be fetched because the registry fails, where a 404 for it is only an answer about that version', async () => {
    const found = await registry({ [NAME]: { '1.0.0': { tarballStatus: 503 } } })
    const result = await addRegistryForms(documentOf(entry(NAME, REPOSITORY, ['1.0.0'])), { registry: found.url, warn: () => undefined })
    expect(result.problems).toEqual([expect.objectContaining({ entry: NAME, rule: 'read', message: expect.stringContaining('tarball answered HTTP 503') as string })])
  })
})
