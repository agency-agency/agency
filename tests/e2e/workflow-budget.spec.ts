// The workflow-budget proof (tests/e2e/workflow-budget.sh, N4) as a runtime spec, so `./check-runtime` runs it: a 2-node
// workflow on a private hc core and floor whose fake workers write a usage-bearing Claude transcript, under --budget 300 (node
// two refused once node one spent 404 output tokens) and --budget 1000 (both run). No subscription: the --haiku mode is never
// run from here. The script runs its steps directly, as this process is already inside ~/.local/bin/runtime-test.
// E2E_TRANSCRIPT=<file> keeps the transcript and the floor's log.
import { spawn } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

const script = fileURLToPath(new URL('./workflow-budget.sh', import.meta.url))

describe('a workflow budget on a private floor, charged the tokens its node workers\' transcripts report', () => {
  it('refuses the second node once the first spent the budget, and runs both under a larger one', async () => {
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
    expect(err).toMatch(/"refused":"budget","spent":404,"total":300/)
    expect(err).toMatch(/"refused":"none","spent":808,"total":1000/)
  }, 300_000)
})
