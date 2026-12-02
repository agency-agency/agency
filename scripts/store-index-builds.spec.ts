// Donors: scripts/store-index.spec.ts in this repository (a plugin repository in a scratch folder, routed from its https address, and `build` over it); deepseek-ai/deepseek-harness@841f76d3 apps/plugin-market-generator/tests/git.spec.ts (the generator's `generate` over a routed repository with the `file` transport, a required Git filter that marks any checkout, and its metrics left out).
// Changed: new. A plugin whose code is built at install (a `prepare` script, its entry file not committed) is read by the generator and listed by `build` as any plugin is: nothing of the repository is checked out or run.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { generate } from '../apps/plugin-market-generator/src/generate.ts'
import { FILE, repository, routeAddresses, scratch } from '../packages/agency/repo-facts/tests/support.ts'
import { manifest as registryManifest, registry as registryStandIn } from './registry-stand-in.ts'
import { build } from './store-index.ts'

vi.mock('../apps/plugin-market-generator/src/metrics.ts', async original => ({
  ...await original<typeof import('../apps/plugin-market-generator/src/metrics.ts')>(),
  metricReader: () => async (entry: import('../apps/plugin-market-generator/src/generate.ts').GeneratedEntry) => entry,
}))

const ADDRESS = 'https://github.com/agency-agency/built-widget'

describe('store-index: a plugin that builds at install', () => {
  it('is read without anything of the repository checked out or run, and is listed at its version tag', { timeout: 60_000 }, async () => {
    const marks = scratch()
    const ran = join(marks, 'prepare-ran')
    const checkedOut = join(marks, 'checked-out')
    const fixture = repository()
    fixture.write({
      'package.json': JSON.stringify({
        name: 'built-widget', version: '1.0.0', description: 'A plugin whose code is built at install.', license: 'MIT', type: 'module',
        main: 'lib/index.js', exports: { '.': './lib/index.js' }, files: ['lib', 'cordis.patch.yml'],
        scripts: { prepare: 'node build.mjs' }, devDependencies: { typescript: '*' },
        agency: { bundle: { patch: './cordis.patch.yml' } },
      }),
      'cordis.patch.yml': '- insert:\n    - id: built-widget\n      name: built-widget\n',
      'src/index.ts': 'export const name = \'built-widget\'\n',
      // What anything that ran the build would leave: the mark, and the entry file.
      'build.mjs': `import { mkdirSync, writeFileSync } from 'node:fs'\nwriteFileSync(${JSON.stringify(ran)}, 'ran')\nmkdirSync('lib', { recursive: true })\nwriteFileSync('lib/index.js', '')\n`,
      '.gitignore': 'lib/\n',
      '.gitattributes': '* filter=marker\n',
    })
    const commit = fixture.commit()
    fixture.git(['tag', 'v1.0.0'])
    expect(existsSync(join(fixture.dir, 'lib'))).toBe(false)
    // A checkout of any file runs this required filter, which leaves its own mark.
    const slashed = checkedOut.replaceAll('\\', '/')
    routeAddresses({ [ADDRESS]: fixture }, `[filter "marker"]\n\tsmudge = touch '${slashed}'; cat\n\tclean = touch '${slashed}'; cat\n\trequired = true\n`)

    const warnings: string[] = []
    const generated = await generate({
      sources: [{ kind: 'git', line: ADDRESS, url: ADDRESS }], cacheDir: scratch(), registry: 'https://registry.invalid/', recordRegistry: false,
      title: 'agency', inlineIconBytes: 1024, limits: { timeoutMs: 20_000, maxTarballBytes: 1 << 20 }, concurrency: 1, gitTransports: ['file'],
      warn: (message) => { warnings.push(message) },
    })
    expect([generated.failures, warnings]).toEqual([[], []])

    const root = scratch()
    const store = join(root, 'store')
    const sources = join(store, 'sources.txt')
    mkdirSync(store)
    writeFileSync(sources, `${ADDRESS}\n`)
    const problems = await build(root, { git: FILE, warn: (message) => { warnings.push(message) }, generate: (_sources, output) => { writeFileSync(output, JSON.stringify(generated.index)); return 0 } })
    expect(problems).toEqual([])
    const written = JSON.parse(readFileSync(join(store, 'index.json'), 'utf8')) as { plugins: { name: string; versions: { version: string; source: { url: string; commit: string } }[] }[] }
    expect(written.plugins.map(plugin => [plugin.name, plugin.versions.map(version => [version.version, version.source.url, version.source.commit])]))
      .toEqual([['built-widget', [['1.0.0', ADDRESS, commit]]]])

    // Nothing ran the build, and nothing checked a file out.
    expect([existsSync(ran), existsSync(checkedOut), existsSync(join(fixture.dir, 'lib'))]).toEqual([false, false, false])
  })
})

/** What the generator writes for `sources`, run as it is over fixtures read through the `file` transport. */
async function generated(sources: string[]): Promise<unknown> {
  const made = await generate({
    sources: sources.map(url => ({ kind: 'git' as const, line: url, url })), cacheDir: scratch(), registry: 'https://registry.invalid/', recordRegistry: false,
    title: 'agency', inlineIconBytes: 1024, limits: { timeoutMs: 20_000, maxTarballBytes: 1 << 20 }, concurrency: 1, gitTransports: ['file'], warn: () => undefined,
  })
  return made.index
}

function plugin(name: string, tag = 'v1.0.0') {
  const fixture = repository()
  fixture.write({ 'package.json': JSON.stringify({ name, version: '1.0.0', main: 'index.js', agency: { bundle: { patch: './cordis.patch.yml' } } }), 'index.js': 'export {}\n' })
  const commit = fixture.commit()
  fixture.git(['tag', tag])
  return { fixture, commit }
}

async function made(sources: string[], index: unknown, registry?: string) {
  const root = scratch()
  mkdirSync(join(root, 'store'))
  writeFileSync(join(root, 'store', 'sources.txt'), `${sources.join('\n')}\n`)
  const lines: string[] = []
  const problems = await build(root, { git: FILE, ...registry === undefined ? {} : { registry }, warn: (line) => { lines.push(line) }, generate: (_sources, output) => { writeFileSync(output, JSON.stringify(index)); return 0 } })
  return { problems, lines, index: existsSync(join(root, 'store', 'index.json')) ? JSON.parse(readFileSync(join(root, 'store', 'index.json'), 'utf8')) as { plugins: { name: string; versions: { package?: unknown }[] }[] } : undefined }
}

describe('store-index: two repositories with one package name', () => {
  it('lists the first and fails the second as duplicate-name, naming the repository that has the name', { timeout: 60_000 }, async () => {
    const one = 'https://github.com/agency-agency/one'
    const two = 'https://github.com/acme/two'
    routeAddresses({ [one]: plugin('shared').fixture, [two]: plugin('shared').fixture })
    const index = await generated([one, two])
    expect((index as { plugins: { name: string }[] }).plugins.map(entry => entry.name)).toEqual(['shared'])
    const { problems, index: written } = await made([one, two], index)
    expect(written).toBeUndefined()
    expect(problems).toEqual([expect.objectContaining({ entry: two, rule: 'duplicate-name', source: two, message: expect.stringContaining(`its package is named shared, which ${one} already lists`) as string })])
  })
})

describe('store-index: a first-party plugin of the registry\'s scope', () => {
  it('is listed with `package` where the registry holds the version, and without it where the registry holds nothing', { timeout: 60_000 }, async () => {
    const address = 'https://github.com/agency-agency/scoped'
    const one = plugin('@agency-agency/scoped')
    routeAddresses({ [address]: one.fixture })
    const index = await generated([address])
    const registry = await registryStandIn({ '@agency-agency/scoped': { '1.0.0': { manifest: registryManifest({}, '@agency-agency/scoped') } } })
    const listed = await made([address], index, registry.url)
    expect(listed.problems).toEqual([])
    expect(listed.index?.plugins[0]?.versions[0]?.package).toEqual({ type: 'npm', integrity: expect.stringMatching(/^sha512-/u) as string })
    const none = await made([address], index, (await registryStandIn({})).url)
    expect(none.problems).toEqual([])
    expect(none.index?.plugins[0]?.versions[0]).not.toHaveProperty('package')
    expect(none.lines).toEqual(['store-index: listed @agency-agency/scoped 1.0.0 without its registry form: the registry has no package @agency-agency/scoped'])
  })
})

