import { afterEach, describe, expect, it } from 'vitest'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))
const repo = resolve(here, '../../../..')
const bin = join(repo, 'bin', 'agency')
const manifest = JSON.parse(readFileSync(join(repo, 'packages', 'cli', 'package.json'), 'utf8')) as { version: string }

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

const roots: string[] = []
afterEach(() => { for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true }) })
function temp(): string {
  const root = mkdtempSync(join(tmpdir(), 'agency-main-noargs-XXXXXX'))
  roots.push(root)
  return root
}

describe('agency, the one binary, with no running program', () => {
  it('prints the start-here page, which is more than one line, for no arguments', () => {
    const { code, stdout } = runBin([], isolatedEnv(temp()))
    expect(code).toBe(0)
    expect(stdout.startsWith('agency: the factory floor on herdr-core. Start here:')).toBe(true)
    expect(stdout.split('\n').length).toBeGreaterThan(5)
  })

  it('prints exactly agency <version> and one newline for --version', () => {
    const { code, stdout } = runBin(['--version'], isolatedEnv(temp()))
    expect(code).toBe(0)
    expect(stdout).toBe(`agency ${manifest.version}\n`)
  })

  it('hands a word that is no verb of its own to the generic client, which looks for the program on the one socket', () => {
    const root = temp()
    const { code, stdout, stderr } = runBin(['commands', 'ls'], isolatedEnv(root))
    expect(code).toBe(5)
    expect(stdout).toBe('')
    expect(stderr).toContain(`core is not running at ${join(root, 'agency-floor', 'floor.sock')}`)
  })

  it('runs a verb of its own table the same way as before: a refusal names the socket it could not reach', () => {
    const root = temp()
    const { code, stderr } = runBin(['ticket', 'ls'], isolatedEnv(root))
    expect(code).toBe(5)
    expect(stderr).toContain('unavailable')
  })
})
