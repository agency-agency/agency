// Donors: deepseek-ai/deepseek-harness@841f76d3 apps/cli/tests/plugin-compatibility.expected.e2e.ts (the built launcher started as a
// child process with a scratch home, its exit code and output asserted) and packages/agency/bundle/tests/core.expected.e2e.ts (the
// start-and-stop helper, now in ../helper.ts).
// Proof line 1 (README.md, "What is proved"): `agency`, from the binary under test, starts a core, and a second `agency` call reaches it over the socket.
// A second core on the same profile is refused. Only what a person types is used: bare `agency`, then `agency <verb>` from a second process.
import { existsSync, statSync } from 'node:fs'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { agency, alive, sandbox, startCore, stopCore, type Core } from '../helper.ts'

const box = sandbox()

describe('line 1: agency starts a core and a second agency call reaches it', () => {
  let core: Core
  beforeAll(async () => { core = await startCore(box) })
  afterAll(async () => { await stopCore(core, 'SIGKILL'); box.destroy() })

  it('bare agency listens on the profile socket, an owned 0600 socket in a 0700 folder', () => {
    expect(statSync(box.socket).isSocket()).toBe(true)
    expect(statSync(box.socket).mode & 0o777).toBe(0o600)
    expect(statSync(box.run + '/agency-core').mode & 0o777).toBe(0o700)
  })

  it('a second agency call reaches the running core and prints what it loaded', async () => {
    const tree = await agency(box, 'tree')
    expect(tree.status).toBe(0)
    expect(tree.stdout).toMatch(/^entryId +moduleName +enabled +fiberPhase +diagnostic$/m)
    expect(tree.stdout).toMatch(/^include:commands-socket +\S+ +true +active +-$/m)
    expect(core.child.exitCode).toBeNull()
  })

  it('a second agency with no verb, on the same profile, is refused, and the first core keeps answering', async () => {
    const second = await agency(box)
    expect(second.status).toBe(1)
    expect(second.stderr).toContain('commands-socket (required)')
    expect(second.stderr).toContain(`a core already listens on ${box.socket}`)
    expect((await agency(box, 'tree')).status).toBe(0)
    expect(alive(core.pid)).toBe(true)
  })

  it('stopping the core removes the socket, and agency then says that no core is running', async () => {
    expect(await stopCore(core, 'SIGINT')).toBe(130)
    expect(existsSync(box.socket)).toBe(false)
    expect(alive(core.pid)).toBe(false)
    const gone = await agency(box, 'tree')
    expect([gone.stderr, gone.status]).toEqual(["failed to connect to local agency core; it doesn't appear to be running\n", 1])
  })
})
