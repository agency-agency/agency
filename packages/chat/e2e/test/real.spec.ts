// The real-Claude run (C12) never starts outside the sandbox: run-real refuses (exit 2) before any socket, port or
// claude process, so a stray `node real/run-real.mjs` spends no tokens and never meets the live core.
import { spawnSync } from 'node:child_process'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { realConfigDir } from '../real/run-real.ts'

const LAUNCHER = join(import.meta.dirname, '..', 'real', 'run-real.mjs')

describe('the real-Claude run\'s sandbox gate', () => {
  it('exits 2 outside the sandbox, before any socket, port or launch', () => {
    const run = spawnSync(process.execPath, [LAUNCHER], { env: { ...process.env, HC_SANDBOX_ROOT: '', HC_SOCKET: '' }, encoding: 'utf8', timeout: 30_000 })
    expect(run.status).toBe(2)
    expect(run.stderr).toMatch(/run-real: refusing: HC_SANDBOX_ROOT is unset/)
    const live = spawnSync(process.execPath, [LAUNCHER], {
      env: { ...process.env, HC_SANDBOX_ROOT: '/tmp/none', HC_SOCKET: '/run/user/1000/herdr-core/default.sock' }, encoding: 'utf8', timeout: 30_000,
    })
    expect(live.status).toBe(2)
    expect(live.stderr).toMatch(/live session's socket/)
  })
})

describe('the real-Claude run\'s account', () => {
  it('is named by E2E_CLAUDE_CONFIG_DIR, an absolute path, and by nothing else', () => {
    expect(realConfigDir({})).toBeNull()
    expect(realConfigDir({ E2E_CLAUDE_CONFIG_DIR: '' })).toBeNull()
    expect(realConfigDir({ E2E_CLAUDE_CONFIG_DIR: 'relative/dir' })).toBeNull()
    expect(realConfigDir({ CLAUDE_CONFIG_DIR: '/somewhere/else' })).toBeNull()
    expect(realConfigDir({ E2E_CLAUDE_CONFIG_DIR: '/path/to/claude-config' })).toBe('/path/to/claude-config')
  })
})
