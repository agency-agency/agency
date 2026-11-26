// The lifecycle proof (tests/e2e/lifecycle.sh) as a runtime spec, so `./check-runtime` runs it: ticket retry (and retry under
// another recipe), ticket handoff, ticket block and resolve, workflow abort and ps --all, through the agency CLI on a private
// hc core and floor. The script runs its steps directly, as this process is already inside ~/.local/bin/runtime-test; the
// host-side checks around the wrapper run only when the script is started on its own. E2E_TRANSCRIPT=<file> keeps the
// transcript and the floor's log.
import { spawn } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

const script = fileURLToPath(new URL('./lifecycle.sh', import.meta.url))

describe('a person\'s Ticket and workflow verbs after the accept, on a private core, through the agency CLI', () => {
  it('retries, hands off, blocks and resolves Tickets, aborts a run, and lists every ended worker with ps --all', async () => {
    const uid = process.getuid?.()
    expect(readFileSync('/proc/1/comm', 'utf8').trim()).toBe('bwrap')
    expect(process.env['XDG_RUNTIME_DIR']).toBe(`/run/user/${uid}`)
    expect(existsSync(`/run/user/${uid}/bus`)).toBe(false)
    expect(existsSync(`/run/user/${uid}/systemd/private`)).toBe(false)
    const { code, err } = await new Promise<{ code: number | null; err: string }>((done) => {
      const child = spawn('bash', [script], { stdio: ['ignore', 'ignore', 'pipe'] })
      let err = ''
      child.stderr.on('data', (chunk: Buffer) => { err += chunk.toString() })
      child.on('close', (exit) => { done({ code: exit, err }) })
    })
    expect(code, err.slice(-6000)).toBe(0)
    expect(err).toMatch(/^STEPS OK$/m)
  }, 300_000)
})
