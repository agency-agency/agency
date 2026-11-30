/**
 * Under --expose-internals the package binding is read without loading the builtin addon, which unpacks itself into
 * the temporary directory (VENDORED.md P7). Donor: the child-process case "terminates scope lookup after invalidating
 * the filesystem root without modifying it" in tests/package-manifest.spec.ts, with tests/fixtures/package-root-scope.mjs,
 * at deepseek-harness 841f76d3.
 */
import { spawnSync } from 'node:child_process'
import { mkdtempSync, readdirSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, onTestFinished } from 'vitest'

it('writes nothing to the temporary directory when it reads Node internals under --expose-internals', () => {
  const temporary = mkdtempSync(join(tmpdir(), 'agency-hmr-temporary-'))
  onTestFinished(() => { rmSync(temporary, { recursive: true, force: true }) })
  const source = new URL('../src/package-manifest.ts', import.meta.url).href
  const manifest = join(temporary, 'missing', 'package.json')
  const script = `const { PackageManifests } = await import(${JSON.stringify(source)})
const manifests = new PackageManifests()
manifests.invalidate(${JSON.stringify(manifest)})
manifests.dispose()`
  const result = spawnSync(process.execPath, ['--expose-internals', '--input-type=module', '--eval', script], {
    env: { ...process.env, TMPDIR: temporary }, encoding: 'utf8',
  })
  expect(result.status, result.stderr).toBe(0)
  expect(readdirSync(temporary)).toEqual([])
})
