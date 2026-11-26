// The live smoke (tests/e2e/live-smoke.sh) as a runtime spec, so `./check-runtime` runs it: `--private` starts a private hc
// core and floor and runs the smoke against them by --socket, the path the live run takes: say, accept under `fake`, the
// worker's terminal found on the core by `ls --label floor.ticket=<id>` and read with `get`, the Ticket completed and its
// terminal gone. This process is already inside ~/.local/bin/runtime-test, so the script runs its steps directly.
import { spawn } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

const script = fileURLToPath(new URL('./live-smoke.sh', import.meta.url))

describe('the live smoke, on a private core and floor', () => {
  it('sees the worker of its Ticket on the core by its floor.* labels, and the Ticket complete', async () => {
    const uid = process.getuid?.()
    expect(readFileSync('/proc/1/comm', 'utf8').trim()).toBe('bwrap')
    expect(process.env['XDG_RUNTIME_DIR']).toBe(`/run/user/${uid}`)
    expect(existsSync(`/run/user/${uid}/bus`)).toBe(false)
    const { code, err } = await new Promise<{ code: number | null; err: string }>((done) => {
      const child = spawn('bash', [script, '--private'], { stdio: ['ignore', 'ignore', 'pipe'] })
      let err = ''
      child.stderr.on('data', (chunk: Buffer) => { err += chunk.toString() })
      child.on('close', (exit) => { done({ code: exit, err }) })
    })
    expect(code, err.slice(-6000)).toBe(0)
    expect(err).toMatch(/^LIVE SMOKE OK$/m)
    expect(err).toMatch(/herdr-core get t\d+ {3}-> .*"floor\.ticket"/)
    expect(err).toMatch(/^STEPS OK$/m)
  }, 300_000)
})
