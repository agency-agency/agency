// Donors: pnpm 11.28.5, as seen running it on a commit-pinned Git package with a `prepare` script: the `allowBuilds` key it names when it refuses to prepare one (`@acme/built@git+https://git.example.invalid/acme/built.git#<commit>` for a clone, `glob@https://codeload.github.com/isaacs/node-glob/tar.gz/<commit>` for a public GitHub repository); Node.js's package entry points (`main`, `exports`).
import { expect, it } from 'vitest'
import { entryWords, missingEntries, ownBuildKey, packageEntries } from '../src/index.ts'

const A = 'a'.repeat(40)
const B = 'b'.repeat(40)

it('reads main with the files Node takes for it, and each file exports names but a types condition\'s and a pattern\'s', () => {
  expect(packageEntries({ main: './lib/index.js' })).toEqual([{
    field: 'main', path: 'lib/index.js',
    files: ['lib/index.js', 'lib/index.js.js', 'lib/index.js.json', 'lib/index.js.node', 'lib/index.js/index.js', 'lib/index.js/index.json', 'lib/index.js/index.node'],
  }])
  expect(packageEntries({ main: 'lib' })[0]?.files).toContain('lib/index.js')
  expect(packageEntries({
    main: 'lib/index.js',
    exports: {
      '.': { types: './lib/index.d.ts', import: './lib/index.js', require: ['./lib/index.cjs', './lib/fallback.cjs'] },
      './extra': './lib/extra.js', './features/*': './lib/features/*.js', './gone': null, './package.json': './package.json',
    },
  }).map(entry => `${entry.field} ${entry.path}`)).toEqual([
    'main lib/index.js', 'exports lib/index.js', 'exports lib/index.cjs', 'exports lib/fallback.cjs', 'exports lib/extra.js', 'exports package.json',
  ])
  expect(packageEntries({ exports: './index.mjs' })).toEqual([{ field: 'exports', path: 'index.mjs', files: ['index.mjs'] }])
})

it('takes index.js when a package names neither main nor exports, and nothing outside the package', () => {
  expect(packageEntries({ name: 'p' })).toEqual([{ field: 'main', path: 'index.js', files: ['index.js'] }])
  expect(packageEntries({ main: '../outside.js', exports: { '.': '/abs.js', './x': '../y.js' } })).toEqual([])
  expect(packageEntries(null)).toEqual([{ field: 'main', path: 'index.js', files: ['index.js'] }])
})

it('says which entries have none of their files, in words', () => {
  const entries = packageEntries({ main: 'lib/index.js', exports: { '.': './lib/index.js', './cli': './lib/cli.js' } })
  const missing = missingEntries(entries, file => file === 'lib/index.js')
  expect(missing.map(entry => entry.path)).toEqual(['lib/cli.js'])
  expect(entryWords(missingEntries(entries, () => false))).toBe('lib/index.js (main), lib/index.js (exports) and lib/cli.js (exports)')
  expect(entryWords(missing)).toBe('lib/cli.js (exports)')
})

it('finds the key pnpm names for the plugin\'s own build, cloned or as its host\'s tarball, whatever the spelling of the repository', () => {
  const cloned = `@acme/built@git+https://git.example.invalid/acme/built.git#${A}`
  expect(ownBuildKey(['other@1.0.0', cloned], '@acme/built', `git+https://git.example.invalid/acme/built.git#${A}`)).toBe(cloned)
  const tarball = `glob@https://codeload.github.com/isaacs/node-glob/tar.gz/${A}`
  for (const spec of [`github:isaacs/node-glob#${A}`, `github:Isaacs/Node-Glob#${A}`, `git+https://github.com/isaacs/node-glob.git#${A}`, `git+ssh://git@github.com/isaacs/node-glob.git#${A}`]) {
    expect(ownBuildKey([tarball], 'glob', spec), spec).toBe(tarball)
  }
  // pnpm saves the SSH form for an HTTPS repository it cannot read: it names the same repository.
  expect(ownBuildKey([`glob@git+ssh://git@github.com/isaacs/node-glob.git#${A}`], 'glob', `github:isaacs/node-glob#${A}`)).toBeDefined()
  expect(ownBuildKey([`p@https://bitbucket.org/o/r/get/${A}.tar.gz`], 'p', `git+https://bitbucket.org/o/r.git#${A}`)).toBeDefined()
  expect(ownBuildKey([`p@https://gitlab.com/o/r/-/archive/${A}/r-${A}.tar.gz`], 'p', `git+https://gitlab.com/o/r.git#${A}`)).toBeDefined()
  // A directory of the repository counts.
  expect(ownBuildKey([`p@git+https://git.example.invalid/o/mono.git#${A}&path:packages/p`], 'p', `git+https://git.example.invalid/o/mono.git#${A}&path:/packages/p`)).toBeDefined()
  expect(ownBuildKey([`p@https://codeload.github.com/o/mono/tar.gz/${A}#path:packages/p`], 'p', `github:o/mono#${A}&path:packages/p`)).toBeDefined()
})

it('never takes a key of another package, another commit, another repository or another directory, or a key that is not one package', () => {
  const spec = `github:acme/built#${A}`
  for (const key of [
    `@acme/other@https://codeload.github.com/acme/built/tar.gz/${A}`,
    `@acme/built@https://codeload.github.com/acme/built/tar.gz/${B}`,
    `@acme/built@https://codeload.github.com/evil/built/tar.gz/${A}`,
    `@acme/built@git+https://git.example.invalid/acme/built.git#${A}`,
    `@acme/built@https://codeload.github.com/acme/built/tar.gz/${A}#path:packages/x`,
    `@acme/built@https://codeload.github.com/acme/built/tar.gz/${A}#${B}`,
    '@acme/built@1.0.0', '@acme/built', '@acme/built@*', `@acme/built-x@https://codeload.github.com/acme/built/tar.gz/${A}`,
  ]) expect(ownBuildKey([key], '@acme/built', spec), key).toBeUndefined()
  // A spec that pins no commit allows nothing.
  expect(ownBuildKey([`@acme/built@https://codeload.github.com/acme/built/tar.gz/${A}`], '@acme/built', 'github:acme/built#main')).toBeUndefined()
})
