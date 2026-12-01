// Donors: deepseek-ai/deepseek-harness@841f76d3 apps/cli/tests/plugin-compatibility.expected.e2e.ts (the built launcher
// started as `node --expose-internals lib/bin.js` with a scratch AGENCY_HOME); cordis-accounts@8072e55 (origin/main)
// packages/host-plugin/test/host-plugin.test.ts: "unsigned use makes no outbound request" (259-283) and the device-code
// sign-in (285-310), with its fake service (helpers.ts here), pointed at by the settings file the plugin reads.
// Here the row is the one agency's bundle mounts in the default profile, and the verbs go through the launcher's
// client mode: `agency status`, `agency login`, `agency logout`, printed as tailscale prints them.
import { spawn, type ChildProcess } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterAll, beforeAll, onTestFinished, expect, it } from 'vitest'
import { SETTINGS_FILE } from '../src/index.ts'
import { fakeService, type FakeService } from './helpers.ts'

const bin = fileURLToPath(new URL('../../../../apps/cli/lib/bin.js', import.meta.url))
// Directly under /tmp, as tests/chain's helper does: the socket path below it must fit sun_path, and TMPDIR can be deep (nix develop nests it).
const scratch = mkdtempSync(join(realpathSync('/tmp'), 'agency-account-e2e-'))
const runtime = join(scratch, 'run')
const socket = join(runtime, 'agency-core', 'default.sock')
const env: NodeJS.ProcessEnv = { ...process.env }
delete env.AGENCY_CORE_SOCKET
Object.assign(env, {
  HOME: join(scratch, 'home'), AGENCY_HOME: join(scratch, 'home', '.agency', 'core'), XDG_RUNTIME_DIR: runtime,
  XDG_CONFIG_HOME: join(scratch, 'config'), XDG_DATA_HOME: join(scratch, 'data'), XDG_STATE_HOME: join(scratch, 'state'),
  XDG_CACHE_HOME: join(scratch, 'cache'),
})
for (const dir of [env.AGENCY_HOME!, runtime]) mkdirSync(dir, { recursive: true, mode: 0o700 })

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

let svc: FakeService
let core: ChildProcess

beforeAll(async () => {
  svc = await fakeService()
  writeFileSync(join(env.AGENCY_HOME!, SETTINGS_FILE), JSON.stringify({ serviceUrl: svc.url }))
  core = spawn(process.execPath, ['--expose-internals', bin], { env, stdio: ['ignore', 'ignore', 'pipe'] })
  let said = ''
  core.stderr!.on('data', (chunk: Buffer) => { said += chunk.toString('utf8') })
  let exited = false
  core.once('exit', () => { exited = true })
  while (!existsSync(socket)) {
    if (exited) throw new Error(`the core exited before listening:\n${said}`)
    await new Promise(resolve => setTimeout(resolve, 100))
  }
})

afterAll(async () => {
  core?.kill('SIGKILL')
  await svc?.close()
  rmSync(scratch, { recursive: true, force: true })
})

it('loads signed out with no outbound request; login, status and logout work through the launcher', async () => {
  const signedOut = await agency('status')
  expect([signedOut.stdout, signedOut.status]).toEqual(['Logged out.\n', 1])
  expect(svc.log).toEqual([])

  const login = spawn(process.execPath, ['--expose-internals', bin, 'login'], { env, stdio: ['ignore', 'pipe', 'pipe'] })
  onTestFinished(() => { login.kill('SIGKILL') })
  let stderr = ''
  let stdout = ''
  login.stdout!.on('data', (chunk: Buffer) => { stdout += chunk.toString('utf8') })
  const ended = new Promise<number | null>(resolve => login.once('exit', code => resolve(code)))
  const address = await new Promise<string>((resolve) => {
    login.stderr!.on('data', (chunk: Buffer) => {
      stderr += chunk.toString('utf8')
      const found = /\nTo authenticate, visit:\n\n\t(\S+)\n\n/.exec(stderr)
      if (found) resolve(found[1]!)
    })
  })
  expect(address).toMatch(new RegExp(`^${svc.url}/device\\?user_code=`))
  svc.approve(new URL(address).searchParams.get('user_code')!)
  expect(await ended).toBe(0)
  expect(stderr).toMatch(/Success\.\n$/)
  expect(stdout).toBe('')

  const signedIn = await agency('status')
  expect(signedIn.status).toBe(0)
  expect(signedIn.stdout).toMatch(/^Signed in as ada@github\.\nService: \S+\nThis server: quiet-otter-41 \(\w+\)\nPlugins: /)

  const logout = await agency('logout')
  expect([logout.stdout, logout.stderr, logout.status]).toEqual(['', '', 0])
  expect(await agency('status')).toMatchObject({ stdout: 'Logged out.\n', status: 1 })
  expect(await agency('logout')).toMatchObject({ stdout: '', stderr: 'Already logged out.\n', status: 0 })
})
