// Donors: scripts/store-index.spec.ts in this repository (a plugin repository in a scratch folder, routed from its https address, and `build` over it); deepseek-ai/deepseek-harness@841f76d3 apps/plugin-market-generator/tests/git.spec.ts (the generator's `generate` over a routed repository with the `file` transport, a required Git filter that marks any checkout, and its metrics left out).
// Changed: new. A plugin whose code is built at install (a `prepare` script, its entry file not committed) is read by the generator and listed by `build` as any plugin is: nothing of the repository is checked out or run.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { generate } from '../apps/plugin-market-generator/src/generate.ts'
import { FILE, repository, routeAddresses, scratch } from '../packages/agency/repo-facts/tests/support.ts'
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
