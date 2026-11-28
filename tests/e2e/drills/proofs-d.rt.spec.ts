// Proofs of lines 4 to 6 of D (the morning checklist), each a drill script on its own private hc core and floor, run through
// the agency CLI. This process is already inside ~/.local/bin/runtime-test, so each script runs its steps directly; the host
// checks around the wrapper run only when a script is started on its own. E2E_TRANSCRIPT_DIR=<dir> keeps each transcript.
//   line 4  proof-workflow-merged.sh   workflow nodes become Tickets by rule; a node whose Ticket ends merged is a success
//   line 5  proof-scheduled.sh         a scheduled record in the inbox is admitted by rule; its replay after a restart starts nothing
//   line 6  proof-restart.sh           a clean stop with a worker mid-work: the same worker is adopted, nothing is doubled
// Run one: ./check-runtime tests/e2e/drills/proofs-d.rt.spec.ts -t restart
import { spawn } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

const here = fileURLToPath(new URL('.', import.meta.url))

const PROOFS: [line: number, script: string, what: string][] = [
  [6, 'proof-restart', 'restart: the floor stops with a worker mid-work and starts again; the same worker is adopted, nothing is lost or doubled, its report ends the Ticket'],
  [5, 'proof-scheduled', 'scheduled: an occurrence record in a temporary inbox is admitted by rule and runs; the same record replayed after a restart starts nothing'],
  [4, 'proof-workflow-merged', 'workflow: nodes become Tickets by rule, and a node whose Ticket ends merged counts as success and returns its report summary'],
]

function run(script: string): Promise<{ code: number | null; err: string }> {
  const dir = process.env['E2E_TRANSCRIPT_DIR']
  const args = dir ? ['--transcript', join(dir, `${script}.txt`)] : []
  return new Promise((done) => {
    const child = spawn('bash', [join(here, `${script}.sh`), ...args], { stdio: ['ignore', 'ignore', 'pipe'] })
    let err = ''
    child.stderr.on('data', (chunk: Buffer) => { err += chunk.toString() })
    child.on('close', (exit) => { done({ code: exit, err }) })
  })
}

describe('lines 4 to 6 of D, on a private core and floor, through the agency CLI', () => {
  for (const [line, script, what] of PROOFS) {
    it(`line ${line}, ${what}`, async () => {
      const uid = process.getuid?.()
      expect(readFileSync('/proc/1/comm', 'utf8').trim()).toBe('bwrap')
      expect(process.env['XDG_RUNTIME_DIR']).toBe(`/run/user/${uid}`)
      expect(existsSync(`/run/user/${uid}/bus`)).toBe(false)
      expect(existsSync(`/run/user/${uid}/systemd/private`)).toBe(false)
      const { code, err } = await run(script)
      expect(code, err.slice(-6000)).toBe(0)
      expect(err).toMatch(/^STEPS OK$/m)
    }, 300_000)
  }
})
