// Donors: deepseek-ai/deepseek-harness@841f76d3 apps/cli/tests/plugin-compatibility.expected.e2e.ts (the built launcher
// started as `node --expose-internals lib/bin.js` with a scratch AGENCY_HOME, its exit code and output asserted).
// The cases: bare `agency` starts a core on the profile `default` that a second `agency` call reaches over the socket
// (proof line 1 in README.md), `agency tree` (line 2), the protected rows (line 5), and the second core, the unknown verb, the
// stopped core and the two stop signals, SIGINT and SIGTERM. The socket path is rpc's rule under XDG_RUNTIME_DIR.
import { spawn, type ChildProcess } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterAll, beforeAll, onTestFinished, describe, expect, it } from 'vitest'

const bin = fileURLToPath(new URL('../../../../apps/cli/lib/bin.js', import.meta.url))
// Directly under /tmp, as tests/chain's helper does: the socket path below it must fit sun_path, and TMPDIR can be deep (nix develop nests it).
const scratch = mkdtempSync(join(realpathSync('/tmp'), 'agency-core-e2e-'))
const runtime = join(scratch, 'run')
const socket = join(runtime, 'agency-core', 'default.sock')
const env: NodeJS.ProcessEnv = { ...process.env }
delete env.AGENCY_CORE_SOCKET
Object.assign(env, {
  HOME: join(scratch, 'home'), AGENCY_HOME: join(scratch, 'home', '.agency', 'core'), XDG_RUNTIME_DIR: runtime,
  XDG_CONFIG_HOME: join(scratch, 'config'), XDG_DATA_HOME: join(scratch, 'data'), XDG_STATE_HOME: join(scratch, 'state'),
  XDG_CACHE_HOME: join(scratch, 'cache'),
})
for (const dir of [env.HOME!, runtime]) mkdirSync(dir, { recursive: true, mode: 0o700 })

/** `agency …` from a second process; killed when the test ends, so a hang fails the test at the config's timeout. */
function agency(...args: string[]): Promise<{ stdout: string; stderr: string; status: number | null }> {
  const child = spawn(process.execPath, ['--expose-internals', bin, ...args], { env, stdio: ['ignore', 'pipe', 'pipe'] })
  onTestFinished(() => { child.kill('SIGKILL') })
  let stdout = ''
  let stderr = ''
  child.stdout!.on('data', (chunk: Buffer) => { stdout += chunk.toString('utf8') })
  child.stderr!.on('data', (chunk: Buffer) => { stderr += chunk.toString('utf8') })
  return new Promise(resolve => child.once('close', status => resolve({ stdout, stderr, status })))
}

interface Core { child: ChildProcess; exit: Promise<number | null>; stderr: () => string }

/** Bare `agency` in the background; resolves once its socket exists. */
async function startCore(): Promise<Core> {
  const child = spawn(process.execPath, ['--expose-internals', bin], { env, stdio: ['ignore', 'ignore', 'pipe'] })
  let stderr = ''
  child.stderr!.on('data', (chunk: Buffer) => { stderr += chunk.toString('utf8') })
  const exit = new Promise<number | null>(resolve => child.once('exit', code => resolve(code)))
  let exited = false
  void exit.then(() => { exited = true })
  while (!existsSync(socket)) {
    if (exited) throw new Error(`the core exited before listening:\n${stderr}`)
    await new Promise(resolve => setTimeout(resolve, 100))
  }
  return { child, exit, stderr: () => stderr }
}

describe('a core started by bare agency, reached by a second agency call', () => {
  let core: Core

  beforeAll(async () => { core = await startCore() })
  afterAll(() => {
    core?.child.kill('SIGKILL')
    rmSync(scratch, { recursive: true, force: true })
  })

  it('listens on $XDG_RUNTIME_DIR/agency-core/default.sock, an owned 0600 socket in a 0700 folder', async () => {
    expect(statSync(socket).isSocket()).toBe(true)
    expect(statSync(socket).mode & 0o777).toBe(0o600)
    expect(statSync(join(runtime, 'agency-core')).mode & 0o777).toBe(0o700)
  })

  it('agency tree shows every row of the default profile active', async () => {
    const tree = await agency('tree')
    expect(tree.status).toBe(0)
    for (const row of ['plugin-manager', 'timer', 'hmr', 'config-editor', 'settings', 'authorization', 'credentials', 'plugin-market',
      'commands', 'commands-socket', 'inventory', 'plugin-commands', 'store-verbs', 'cordis-accounts']) {
      expect(tree.stdout).toMatch(new RegExp(`^include:${row} +\\S+ +true +active +-$`, 'm'))
    }
  })

  it('agency list_plugins lists the rows, the management rows read-only', async () => {
    const listed = await agency('list_plugins')
    expect(listed.status).toBe(0)
    const rows = JSON.parse(listed.stdout) as { entryId: string; readOnlyReason?: string }[]
    for (const id of ['plugin-manager', 'commands', 'commands-socket', 'inventory', 'plugin-commands']) {
      expect(rows.find(row => row.entryId === `include:${id}`)?.readOnlyReason).toBe('management-required')
    }
    expect(rows.find(row => row.entryId === 'include:cordis-accounts')).not.toHaveProperty('readOnlyReason')
  })

  it('agency status prints Logged out. and exits 1', async () => {
    const status = await agency('status')
    expect([status.stdout, status.status]).toEqual(['Logged out.\n', 1])
  })

  it('a second agency on the same home and profile exits 1 with the socket\'s message, and the first keeps answering', async () => {
    const second = await agency()
    expect(second.status).toBe(1)
    expect(second.stderr).toContain('commands-socket (required)')
    expect(second.stderr).toContain(`a core already listens on ${socket}`)
    expect((await agency('tree')).status).toBe(0)
  })

  it('switching off the plugin manager row, the socket row or agency\'s bundle is refused', async () => {
    for (const args of [['set_plugin', 'include:plugin-manager'], ['set_plugin', 'include:commands-socket'], ['set_bundle', '@agency-agency/bundle']]) {
      const refused = await agency(...args, '--no-enabled', '--json')
      expect(refused.status).toBe(1)
      expect(JSON.parse(refused.stdout)).toMatchObject({ changed: false, application: 'failed', error: { code: 'management-required' } })
      expect((await agency(...args, '--no-enabled')).stderr).toBe(`agency: ${args[1]!} cannot be switched off or removed: agency needs it to manage its plugins.\n`)
    }
    expect((await agency('tree')).stdout).toMatch(/^include:plugin-manager +\S+ +true +active/m)
  })

  it('an unknown verb exits 1 and lists the core\'s commands', async () => {
    const unknown = await agency('frobnicate')
    expect(unknown.status).toBe(1)
    expect(unknown.stderr).toMatch(/^agency: no command frobnicate\n/)
    expect(unknown.stderr).toMatch(/^ {2}tree {4}/m)
  })

  it('SIGINT stops the core with 130 and removes the socket; agency tree then prints the not-running sentence and exits 1', async () => {
    core.child.kill('SIGINT')
    expect(await core.exit).toBe(130)
    expect(existsSync(socket)).toBe(false)
    const tree = await agency('tree')
    expect([tree.stderr, tree.status]).toEqual(["failed to connect to local agency core; it doesn't appear to be running\n", 1])
  })

  it('SIGTERM stops a core with 0 and removes the socket', async () => {
    const second = await startCore()
    second.child.kill('SIGTERM')
    expect(await second.exit).toBe(0)
    expect(existsSync(socket)).toBe(false)
  })
})
