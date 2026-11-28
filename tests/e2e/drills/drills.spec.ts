// The drills (tests/e2e/drills/*.sh, plan P2 F22) as runtime specs, so `./check-runtime` runs them: each drill boots its
// own private hc core and floor through bin/agency-service and asserts through the agency CLI. This process is already
// inside ~/.local/bin/runtime-test, so each script runs its steps directly; the host-side checks around the wrapper run
// only when a drill (or tests/e2e/drills/run.sh) is started on its own. E2E_TRANSCRIPT_DIR=<dir> keeps each transcript.
import { spawn } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

const here = fileURLToPath(new URL('.', import.meta.url))

const DRILLS: [name: string, what: string][] = [
  ['cut', 'a core restart keeps the worker; a lost holder and a core stop cut it and relaunch; six cuts wait for a person'],
  ['closure', 'a person closes a Ticket only with a valid closure reason and target'],
  ['restart', 'a killed floor adopts its running worker on the next boot, and relaunches one lost meanwhile'],
  ['clean-restart', 'a floor stopped with a worker mid-work adopts that same worker on the next boot; counted after it, nothing is lost or doubled'],
  ['standing', 'a standing worker brought up once takes two Tickets in a row in the one terminal, and is its own again between them'],
  ['worktree', 'two Tickets whose recipe asks for a worktree each work in a git checkout of their own on one fixture repository, across a floor restart, and both checkouts are gone when the Tickets end'],
  ['fence', 'a floor killed while a worker runs, with a second terminal carrying the same labels, adopts the bound worker and stops the second with a reason on the Ticket'],
  ['exit', 'a worker that exits before it reports fails its task and waits for a person'],
  ['blocked', 'a blocked worker refuses a guarded send (exit 9) and is never killed'],
  ['silence', 'a silent worker gets idleNudgeMax reminders, then waits in needs-me'],
  ['scheduled', 'a scheduled occurrence record in the inbox is admitted by rule and runs; replayed after a restart, it starts nothing; a record with a typed workflow request runs its three-node workflow to the end'],
  ['mailbox', 'a message left for a worker types one doorbell line into its terminal, never the message; the worker reads and acknowledges it, and until then needs-me lists it'],
  ['workflow-merged', "a workflow's nodes are Tickets admitted by its run; a node whose Ticket ends merged succeeds with its report's summary"],
  ['workflow-hold', 'a run held between nodes stays held across a floor restart, with one node done and none running; resumed, it finishes with each node run once'],
]

function run(name: string): Promise<{ code: number | null; err: string }> {
  const dir = process.env['E2E_TRANSCRIPT_DIR']
  const args = dir ? ['--transcript', join(dir, `drill-${name}.txt`)] : []
  return new Promise((done) => {
    const child = spawn('bash', [join(here, `${name}.sh`), ...args], { stdio: ['ignore', 'ignore', 'pipe'] })
    let err = ''
    child.stderr.on('data', (chunk: Buffer) => { err += chunk.toString() })
    child.on('close', (exit) => { done({ code: exit, err }) })
  })
}

describe('the drills, each on its own private core and floor, through the agency CLI', () => {
  for (const [name, what] of DRILLS) {
    it(`${name}: ${what}`, async () => {
      const uid = process.getuid?.()
      expect(readFileSync('/proc/1/comm', 'utf8').trim()).toBe('bwrap')
      expect(process.env['XDG_RUNTIME_DIR']).toBe(`/run/user/${uid}`)
      expect(existsSync(`/run/user/${uid}/bus`)).toBe(false)
      expect(existsSync(`/run/user/${uid}/systemd/private`)).toBe(false)
      const { code, err } = await run(name)
      expect(code, err.slice(-6000)).toBe(0)
      expect(err).toMatch(/^STEPS OK$/m)
    }, 300_000)
  }
})
