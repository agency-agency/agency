/** Edit a package's `main` after Node cached it; only `--expose-internals` is available, no builtin addon. */
import assert from 'node:assert/strict'
import { mkdirSync, symlinkSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { join } from 'node:path'
import { PackageManifests } from '../../src/package-manifest.ts'

const [root] = process.argv.slice(2)
const dir = join(root, 'packages', 'pkg')
const manifest = join(dir, 'package.json')
mkdirSync(dir, { recursive: true })
mkdirSync(join(root, 'importer', 'node_modules'), { recursive: true })
symlinkSync(dir, join(root, 'importer', 'node_modules', 'pkg'))
writeFileSync(join(root, 'importer', 'package.json'), '{}')
writeFileSync(join(root, 'importer', 'entry.cjs'), '')
for (const name of ['a', 'b']) writeFileSync(join(dir, `${name}.cjs`), `module.exports = { marker: '${name}' }`)
writeFileSync(manifest, JSON.stringify({ name: 'pkg', main: './a.cjs' }))
const importerRequire = createRequire(join(root, 'importer', 'entry.cjs'))
assert.equal(importerRequire.resolve('pkg'), join(dir, 'a.cjs'))
const manifests = new PackageManifests()
try {
  writeFileSync(manifest, JSON.stringify({ name: 'pkg', main: './b.cjs' }))
  manifests.invalidate(manifest)
  assert.equal(importerRequire.resolve('pkg'), join(dir, 'b.cjs'))
  process.stdout.write('main follows the edited manifest\n')
} finally {
  manifests.dispose()
}
