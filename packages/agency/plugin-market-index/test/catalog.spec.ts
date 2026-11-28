import { readdir, readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { isPackageName, marketInstallTarget, parseMarketIndex } from '../src/index.ts'

const COMMIT = '0123456789abcdef0123456789abcdef01234567'

describe('an index read for installing', () => {
  it('gives an exact install target for every listed version, never a range or a branch', () => {
    const index = parseMarketIndex({
      format: 1,
      title: 'Fixture',
      plugins: [
        { name: '@scope/npm-plugin', versions: [
          { version: '1.2.3', publishTimestamp: 1, source: { type: 'npm', registry: 'https://registry.example/' } },
          { version: '1.10.0-rc.1', publishTimestamp: 2, source: { type: 'npm' } },
        ] },
        { name: 'git-plugin', versions: [
          { version: '0.1.0', publishTimestamp: 3, source: { type: 'git', url: 'https://github.com/o/r', commit: COMMIT, path: 'packages/p' } },
        ] },
      ],
    }, 'https://index.example/index.json')
    const targets = index.plugins.flatMap(plugin => plugin.versions.map(version => marketInstallTarget(plugin.name, version)))
    expect(targets).toEqual([
      { spec: '@scope/npm-plugin@1.10.0-rc.1' },
      { spec: '@scope/npm-plugin@1.2.3', registry: 'https://registry.example/' },
      { spec: `git+https://github.com/o/r.git#${COMMIT}&path:/packages/p` },
    ])
  })

  it('holds plugin names to the npm package name rule', () => {
    expect(['@scope/name', 'name', 'a.b_c~d-e'].every(isPackageName)).toBe(true)
    expect(['Name', '@scope/', '../name', '', 'n'.repeat(215)].some(isPackageName)).toBe(false)
  })
})

describe('reading the catalog', () => {
  it('imports nothing that installs or loads a plugin: only semver and its own modules', async () => {
    const src = fileURLToPath(new URL('../src', import.meta.url))
    const specifiers = new Set<string>()
    for (const file of await readdir(src)) {
      const text = await readFile(join(src, file), 'utf8')
      for (const match of text.matchAll(/(?:\bfrom|\bimport)\s*\(?\s*'([^']+)'/gu)) specifiers.add(match[1]!)
    }
    expect([...specifiers].sort()).toEqual(['./types.ts', 'semver'])
  })
})
