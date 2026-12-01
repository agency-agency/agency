// No donor: a spec for scripts/check-boundary (itself without a donor), in the shape of scripts/workspace-package-globs.spec.ts
// (dsh@841f76d3): a scratch tree, the real script copied into it, its exit code and output read.
import { execFileSync } from 'node:child_process'
import { copyFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { expect, it, onTestFinished } from 'vitest'

const script = join(dirname(fileURLToPath(import.meta.url)), 'check-boundary')

/** Build a scratch repository with one package `@agency-agency/own`, then run the script in it. */
function run(source: string, manifest: Record<string, unknown> = {}): { code: number, output: string } {
  const root = mkdtempSync(join(tmpdir(), 'agency-boundary-'))
  onTestFinished(() => rmSync(root, { recursive: true, force: true }))
  mkdirSync(join(root, 'scripts'), { recursive: true })
  copyFileSync(script, join(root, 'scripts', 'check-boundary'))
  writeFileSync(join(root, 'package.json'), JSON.stringify({ name: 'root', private: true }))
  mkdirSync(join(root, 'packages', 'util', 'own', 'src'), { recursive: true })
  writeFileSync(join(root, 'packages', 'util', 'own', 'package.json'), JSON.stringify({ name: '@agency-agency/own', ...manifest }))
  writeFileSync(join(root, 'packages', 'util', 'own', 'src', 'index.ts'), source)
  try {
    const output = execFileSync(process.execPath, [join(root, 'scripts', 'check-boundary')], { encoding: 'utf8', stdio: 'pipe' })
    return { code: 0, output }
  } catch (error) {
    const failed = error as { status: number, stderr: string, stdout: string }
    return { code: failed.status, output: failed.stderr + failed.stdout }
  }
}

it('passes a package that imports only packages of the repository', () => {
  expect(run("import { x } from '@agency-agency/own'\nexport const y = x\n").code).toBe(0)
})

it('fails an import of a dsh package that is not a package of the repository, under either name', () => {
  for (const name of ['@deepseek-ai/dsh-widgets', '@deepseek-ai/dsh', '@agency-agency/widgets/sub']) {
    const result = run(`import { x } from '${name}'\n`)
    expect(result.code).toBe(1)
    expect(result.output).toContain('a dsh package that is not a package of this repository')
  }
})

it('fails a manifest that names such a package, in any section', () => {
  const result = run('export {}\n', { peerDependencies: { '@deepseek-ai/dsh-widgets': '1.0.0' } })
  expect(result.code).toBe(1)
  expect(result.output).toContain('peerDependencies names @deepseek-ai/dsh-widgets')
})

it('still fails the agent and web packages it banned before', () => {
  expect(run("import 'openai'\n").code).toBe(1)
  expect(run('export {}\n', { dependencies: { '@agency-agency/web': '1.0.0' } }).code).toBe(1)
})
