// Runtime specs run only inside ~/.local/bin/runtime-test: a private /run/user tree in its own PID namespace.
// This spec fails first if `./check-runtime` was bypassed and the runtime project ran against the live session.
import { existsSync, readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

describe('runtime-test isolation', () => {
  it('runs in a private PID namespace with an empty /run/user tree', () => {
    const uid = process.getuid?.()
    expect(readFileSync('/proc/1/comm', 'utf8').trim()).toBe('bwrap')
    expect(process.env['XDG_RUNTIME_DIR']).toBe(`/run/user/${uid}`)
    expect(existsSync(`/run/user/${uid}/bus`)).toBe(false)
    expect(existsSync(`/run/user/${uid}/systemd/private`)).toBe(false)
  })
})
