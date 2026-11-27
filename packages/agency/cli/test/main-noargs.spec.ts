import { afterEach, describe, expect, it } from 'vitest'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))
const repo = resolve(here, '../../../..')
const bin = join(repo, 'bin', 'agency-core')
const manifest = JSON.parse(readFileSync(join(repo, 'packages', 'agency', 'cli', 'package.json'), 'utf8')) as { version: string }

function runBin(argv: readonly string[], env: Record<string, string>): { code: number; stdout: string; stderr: string } {
  let code = 0
  let stdout = ''
  let stderr = ''
  try {
    stdout = execFileSync(bin, [...argv], { env, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] })
  } catch (error) {
    const failed = error as { status?: number; stdout?: string; stderr?: string }
    code = failed.status ?? 1
    stdout = failed.stdout ?? ''
    stderr = failed.stderr ?? ''
  }
  return { code, stdout, stderr }
}

function isolatedEnv(root: string): Record<string, string> {
  return {
    PATH: process.env.PATH ?? '',
    HOME: root,
    XDG_STATE_HOME: root,
    XDG_CONFIG_HOME: root,
    XDG_RUNTIME_DIR: root,
  }
}

describe('agency-core with no arguments', () => {
  it('exits 0 and prints the generic client help, which is more than one line', () => {
    const root = mkdtempSync(join(tmpdir(), 'agency-core-main-noargs-XXXXXX'))
    try {
      const env = isolatedEnv(root)
      const { code, stdout } = runBin([], env)
      expect(code).toBe(0)
      // the generic client's help, not the version line it printed before; the core it looked for is the temp one
      expect(stdout.startsWith('Usage: agency-core ')).toBe(true)
      expect(stdout).toContain(`core is not running at ${join(root, 'agency-core', 'core.sock')}`)
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  it('prints exactly agency-core <version> and one newline for --version', () => {
    const root = mkdtempSync(join(tmpdir(), 'agency-core-main-noargs-XXXXXX'))
    try {
      const env = isolatedEnv(root)
      const { code, stdout } = runBin(['--version'], env)
      expect(code).toBe(0)
      expect(stdout).toBe(`agency-core ${manifest.version}\n`)
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })
})
