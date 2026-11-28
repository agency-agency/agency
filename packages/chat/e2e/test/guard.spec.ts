// The run's sandbox gate: run-packages refuses (exit 2, before any socket) unless it runs with a private core under runtime-test.
import { spawnSync } from 'node:child_process'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { sandboxRefusal } from '../src/run-packages.ts'

const LAUNCHER = join(import.meta.dirname, '..', 'run-packages.mjs')

describe('the sandbox gate', () => {
  it('refuses without HC_SANDBOX_ROOT or HC_SOCKET', () => {
    expect(sandboxRefusal({})).toMatch(/HC_SANDBOX_ROOT is unset/)
    expect(sandboxRefusal({ HC_SANDBOX_ROOT: '/tmp/x' })).toMatch(/HC_SOCKET is unset/)
  })

  it('refuses the live session sockets by name, wherever it runs', () => {
    for (const name of ['default.sock', 'kitty-hc.sock']) {
      expect(sandboxRefusal({ HC_SANDBOX_ROOT: '/tmp/x', HC_SOCKET: `/run/user/1000/herdr-core/${name}`, XDG_RUNTIME_DIR: '/run/user/1000' })).toMatch(/live session/)
    }
  })

  it('the launcher exits 2 and opens nothing outside the sandbox', () => {
    const env = { ...process.env, HC_SANDBOX_ROOT: '', HC_SOCKET: '' }
    const run = spawnSync(process.execPath, [LAUNCHER], { env, encoding: 'utf8', timeout: 30_000 })
    expect(run.status).toBe(2)
    expect(run.stderr).toMatch(/refusing: HC_SANDBOX_ROOT is unset/)
    const live = spawnSync(process.execPath, [LAUNCHER], {
      env: { ...process.env, HC_SANDBOX_ROOT: '/tmp/none', HC_SOCKET: '/run/user/1000/herdr-core/default.sock' }, encoding: 'utf8', timeout: 30_000,
    })
    expect(live.status).toBe(2)
    expect(live.stderr).toMatch(/live session's socket/)
  })
})
