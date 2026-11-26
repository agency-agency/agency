import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { ScaffoldError, scaffoldPlugin } from '../src/index.ts'

let workDir: string

beforeEach(async () => {
  workDir = await mkdtemp(join(tmpdir(), 'agency-scaffold-'))
})

afterEach(async () => {
  await rm(workDir, { recursive: true, force: true })
})

describe('scaffoldPlugin', () => {
  it('creates expected files for a service plugin', async () => {
    const result = await scaffoldPlugin({
      dir: workDir,
      name: 'alpha-store',
      kind: 'service',
    })

    expect(result.root).toBe(join(workDir, 'alpha-store'))
    expect(result.created).toEqual([
      'package.json',
      'tsconfig.json',
      'vitest.config.ts',
      'src/index.ts',
      'test/alpha-store.spec.ts',
    ])

    for (const rel of result.created) {
      const content = await readFile(join(result.root, rel), 'utf8')
      expect(content.length).toBeGreaterThan(0)
    }
  })

  it('creates expected files for a function plugin', async () => {
    const result = await scaffoldPlugin({
      dir: workDir,
      name: 'beta-hook',
      kind: 'function',
    })

    expect(result.root).toBe(join(workDir, 'beta-hook'))
    expect(result.created).toEqual([
      'package.json',
      'tsconfig.json',
      'vitest.config.ts',
      'src/index.ts',
      'test/beta-hook.spec.ts',
    ])

    const specText = await readFile(join(result.root, 'test/beta-hook.spec.ts'), 'utf8')
    expect(specText).toContain("import * as plugin from '../src/index.ts'")
  })

  it('creates expected files for a bundle package', async () => {
    const result = await scaffoldPlugin({
      dir: workDir,
      name: 'bundle-sample',
      kind: 'bundle',
    })

    expect(result.root).toBe(join(workDir, 'bundle-sample'))
    expect(result.created).toEqual([
      'package.json',
      'cordis.patch.yml',
    ])

    const patch = await readFile(join(result.root, 'cordis.patch.yml'), 'utf8')
    expect(patch).toMatch(/^# @agency\/bundle-sample:/)
    expect(patch.endsWith('\n[]\n')).toBe(true)
  })

  it('enforces service export rule: default Service class and no other exports', async () => {
    const result = await scaffoldPlugin({
      dir: workDir,
      name: 'my-service',
      kind: 'service',
    })

    const source = await readFile(join(result.root, 'src/index.ts'), 'utf8')
    expect(source).toMatch(/export default class \w+ extends Service\b/)
    expect(source).toContain("from '@deepseek-ai/cordis'")
    expect(source).toContain("from '@deepseek-ai/schemastery'")
    expect(source).not.toMatch(/^export\s+(?!default\b)/m)
    expect(source).not.toMatch(/export\s*\{/)
    expect(source).not.toMatch(/export\s+(const|function|interface|type)\s+(name|inject|Config|apply)\b/)
  })

  it('enforces function export rule: named name/inject/Config/apply and no default export', async () => {
    const result = await scaffoldPlugin({
      dir: workDir,
      name: 'my-plugin',
      kind: 'function',
    })

    const source = await readFile(join(result.root, 'src/index.ts'), 'utf8')
    expect(source).toMatch(/^export const name = 'my-plugin'$/m)
    expect(source).toMatch(/^export const inject\b/m)
    expect(source).toMatch(/^export interface Config\b/m)
    expect(source).toMatch(/^export const Config\b/m)
    expect(source).toMatch(/^export function apply\(/m)
    expect(source).not.toMatch(/export\s+default\b/)
  })

  it('refuses an existing target directory with ScaffoldError(exists) and writes nothing', async () => {
    const existing = join(workDir, 'already-there')
    await mkdir(existing)
    const sentinel = join(existing, 'keep.txt')
    await writeFile(sentinel, 'untouched', 'utf8')

    await expect(scaffoldPlugin({
      dir: workDir,
      name: 'already-there',
      kind: 'service',
    })).rejects.toSatisfy((err: unknown) =>
      err instanceof ScaffoldError && err.code === 'exists',
    )

    expect(await readdir(existing)).toEqual(['keep.txt'])
    expect(await readFile(sentinel, 'utf8')).toBe('untouched')
  })

  it.each([
    '',
    'Upper',
    '1leading-digit',
    'has_underscore',
    'has.dot',
    '../escape',
    'nested/path',
    '-leading-dash',
  ])('refuses invalid name %j with ScaffoldError(invalid-name) without creating anything', async (badName) => {
    await expect(scaffoldPlugin({
      dir: workDir,
      name: badName,
      kind: 'function',
    })).rejects.toSatisfy((err: unknown) =>
      err instanceof ScaffoldError && err.code === 'invalid-name',
    )

    expect(await readdir(workDir)).toEqual([])
  })

  it('writes valid package.json, tsconfig.json, vitest.config.ts, and bundle manifest', async () => {
    const pluginRes = await scaffoldPlugin({
      dir: workDir,
      name: 'valid-plugin',
      kind: 'function',
      description: 'Custom plugin description',
    })

    const pluginPkg = JSON.parse(await readFile(join(pluginRes.root, 'package.json'), 'utf8'))
    expect(pluginPkg).toEqual({
      name: '@agency/valid-plugin',
      version: '0.1.0',
      private: true,
      description: 'Custom plugin description',
      license: 'MIT',
      type: 'module',
      exports: { '.': './src/index.ts' },
      scripts: { test: 'vitest run', typecheck: 'tsc -p tsconfig.json' },
      dependencies: {
        '@deepseek-ai/cordis': 'catalog:',
        '@deepseek-ai/schemastery': 'catalog:',
      },
      devDependencies: {
        '@types/node': 'catalog:',
        typescript: 'catalog:',
        vitest: 'catalog:',
      },
    })

    const tsconfig = JSON.parse(await readFile(join(pluginRes.root, 'tsconfig.json'), 'utf8'))
    expect(tsconfig).toEqual({
      extends: '../../../tsconfig.base.json',
      include: ['src', 'test', 'scripts', 'vitest.config.ts'],
    })

    const vitestCfg = await readFile(join(pluginRes.root, 'vitest.config.ts'), 'utf8')
    expect(vitestCfg).toContain("include: ['test/**/*.spec.ts']")
    expect(vitestCfg).toContain("exclude: ['**/node_modules/**', '**/*.rt.spec.ts']")
    expect(vitestCfg).toContain("pool: 'forks'")
    // no pool size: the generator stamps no number that limits how many workers run at once
    expect(vitestCfg).not.toMatch(/maxWorkers|maxThreads|maxForks|maxConcurrency/)

    const bundleRes = await scaffoldPlugin({
      dir: workDir,
      name: 'valid-bundle',
      kind: 'bundle',
    })
    const bundlePkg = JSON.parse(await readFile(join(bundleRes.root, 'package.json'), 'utf8'))
    expect(bundlePkg.agency).toEqual({
      manifestVersion: 1,
      bundle: {
        patch: './cordis.patch.yml',
        required: [],
      },
    })
    expect(bundlePkg.files).toEqual(['cordis.patch.yml'])
    expect(bundlePkg.exports).toEqual({
      './package.json': './package.json',
      './cordis.patch.yml': './cordis.patch.yml',
    })
  })

  it('defaults scope to @agency and respects a custom scope', async () => {
    const defaultRes = await scaffoldPlugin({
      dir: workDir,
      name: 'default-scoped',
      kind: 'service',
    })
    const defaultPkg = JSON.parse(await readFile(join(defaultRes.root, 'package.json'), 'utf8'))
    expect(defaultPkg.name).toBe('@agency/default-scoped')

    const customRes = await scaffoldPlugin({
      dir: workDir,
      name: 'custom-scoped',
      scope: '@example',
      kind: 'bundle',
    })
    const customPkg = JSON.parse(await readFile(join(customRes.root, 'package.json'), 'utf8'))
    expect(customPkg.name).toBe('@example/custom-scoped')
    const customPatch = await readFile(join(customRes.root, 'cordis.patch.yml'), 'utf8')
    expect(customPatch).toMatch(/^# @example\/custom-scoped:/)
  })
})
