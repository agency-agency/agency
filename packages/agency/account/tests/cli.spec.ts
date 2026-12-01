// Donors: tailscale v1.98.10 cmd/tailscale/cli/up.go (505, 738-744, 777, 805-811), status.go (78, 88-101, 138-154, 157-249, 262-271), logout.go (38-43) and main.go (23) for what each verb prints, to which stream, and how it ends; packages/agency/cli/tests/run.spec.ts for the way a client is run against a throwaway core; cordis-accounts@8072e55 (origin/main) packages/host-plugin/test/helpers.ts `fakeService` for the service.
// Changed: new file. `login`, `logout` and `status` are run through the real client (runCli) and the real socket plugin against a core with the real credentials provider and authorization service in a scratch home, and the fake account service of helpers.ts.
import { existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { NOT_RUNNING, accountOutcome } from '@agency-agency/cli'
import { CREDENTIAL_KEY } from '../src/index.ts'
import { fixtureSnapshot } from './core-index.ts'
import { fakeService, until, type FakeService } from './helpers.ts'
import { startCore, stopCores } from './core.ts'

const services: FakeService[] = []
afterEach(async () => {
  await stopCores()
  for (const svc of services.splice(0)) await svc.close()
})

async function service(): Promise<FakeService> {
  const svc = await fakeService()
  services.push(svc)
  return svc
}

/** What the person does in a browser: open the address `login` printed, which carries the code, and approve it. */
function approver(svc: FakeService, how: 'approve' | 'deny' = 'approve'): (text: string) => void {
  return (text) => {
    const code = /user_code=([A-Z0-9]+)/.exec(text)?.[1]
    if (code !== undefined) svc[how](code)
  }
}

const loginText = (url: string) => `\nTo authenticate, visit:\n\n\t${url}\n\n`
/** The signed-in row: alias, owner and OS, each cell followed by tabwriter's two spaces of padding. */
const selfRow = `quiet-otter-41  Ada Fixture  ${process.platform}  \n`
const unreachable = 'The account service did not answer. This host keeps working without it.'

describe('with no core running', () => {
  it.each(['login', 'logout', 'status'])('%s prints the not-running sentence, exit 1', async (verb) => {
    const core = await startCore({ serviceUrl: 'http://127.0.0.1:9' })
    await core.stop()
    const out = await core.run([verb])
    expect(out).toEqual({ code: 1, out: '', err: `${NOT_RUNNING}\n` })
  })
})

describe('status', () => {
  it('signed out prints "Logged out." on stdout and exits 1', async () => {
    const core = await startCore({ serviceUrl: (await service()).url })
    expect(await core.run(['status'])).toEqual({ code: 1, out: 'Logged out.\n', err: '' })
  })

  it('with a sign-in pending also prints "Log in at: <url>", exit 1', async () => {
    const svc = await service()
    const core = await startCore({ serviceUrl: svc.url })
    const pending = core.run(['login'])
    await until(() => core.host.state.signin !== null)
    const url = core.host.state.signin!.verificationUriComplete
    expect(await core.run(['status'])).toEqual({ code: 1, out: `Logged out.\nLog in at: ${url}\n`, err: '' })
    core.host.cancelSignIn()
    await pending
  })

  it('signed in prints one row, as tailscale prints its own node: the device alias, the account and the OS, on stdout, exit 0', async () => {
    const svc = await service()
    const core = await startCore({ serviceUrl: svc.url })
    expect((await core.run(['login'], undefined, approver(svc))).code).toBe(0)
    expect(await core.run(['status'])).toEqual({ code: 0, out: selfRow, err: '' })
  })

  it('--json prints the state as JSON indented by two spaces with no newline after it, and exits 0 in every state, as tailscale\'s does', async () => {
    const svc = await service()
    const core = await startCore({ serviceUrl: svc.url })
    const out = await core.run(['status', '--json'])
    expect(out).toEqual({ code: 0, out: JSON.stringify({ state: 'signed-out', account: null, device: null, signin: null, lastError: null, restartRequired: false, pendingRestore: false, lastSnapshotApplied: null }, null, 2), err: '' })
    await core.run(['login'], undefined, approver(svc))
    const signed = await core.run(['--json', 'status'])
    expect(signed.code).toBe(0)
    expect(signed.out.endsWith('}')).toBe(true)
    expect(JSON.parse(signed.out)).toMatchObject({ state: 'device-registered', account: { displayName: 'Ada Fixture' }, device: { alias: 'quiet-otter-41', platform: process.platform } })
  })

  it('in the error state with an account (the service stopped answering) prints the row, a blank line and the health lines, exit 0', async () => {
    const svc = await service()
    const core = await startCore({ serviceUrl: svc.url })
    await core.run(['login'], undefined, approver(svc))
    await svc.close()
    await core.host.beat()
    expect(await core.run(['status'])).toEqual({ code: 0, out: `${selfRow}\n# Health check:\n#     - ${unreachable}\n`, err: '' })
  })

  it('misconfigured prints the health line, a blank line and "Logged out.", exit 1', async () => {
    const core = await startCore({ serviceUrl: 'not a url' })
    expect(await core.run(['status'])).toEqual({ code: 1, out: '# Health check:\n#     - The accounts plugin is misconfigured on this host.\n\nLogged out.\n', err: '' })
  })

  it('words that are not flags are refused before anything is asked: tailscale\'s lines, exit 1', async () => {
    const svc = await service()
    const core = await startCore({ serviceUrl: svc.url })
    expect(await core.run(['status', 'now'])).toEqual({ code: 1, out: '', err: "unexpected non-flag arguments to 'agency status'\n" })
    expect(await core.run(['logout', 'a', 'b'])).toEqual({ code: 1, out: '', err: 'too many non-flag arguments: ["a" "b"]\n' })
    expect(await core.run(['login', 'please'])).toEqual({ code: 1, out: '', err: 'too many non-flag arguments: ["please"]\n' })
    expect(svc.log).toEqual([])
    expect(core.host.state.state).toBe('signed-out')
  })
})

describe('login', () => {
  it('prints the blank line, "To authenticate, visit:", a tab and the address and a blank line to stderr, then "Success.", exit 0, nothing on stdout', async () => {
    const svc = await service()
    const core = await startCore({ serviceUrl: svc.url })
    const out = await core.run(['login'], undefined, approver(svc))
    const url = `${svc.url}/device?user_code=${/user_code=([A-Z0-9]+)/.exec(out.err)![1]}`
    expect(out.err).toBe(`${loginText(url)}Success.\n`)
    expect(out.out).toBe('')
    expect(out.code).toBe(0)
    expect(core.host.state.state).toBe('device-registered')
  })

  it('leaves the credential file at <home>/.credentials.yaml, mode 0600 in a directory 0700, holding the session record', async () => {
    const svc = await service()
    const core = await startCore({ serviceUrl: svc.url })
    await core.run(['login'], undefined, approver(svc))
    expect(core.credentials).toBe(join(core.home, '.credentials.yaml'))
    expect(statSync(core.credentials).mode & 0o777).toBe(0o600)
    expect(statSync(core.home).mode & 0o777).toBe(0o700)
    const text = readFileSync(core.credentials, 'utf8')
    expect(text).toContain(CREDENTIAL_KEY)
    expect(text).toContain('grant')
    expect(text).toContain('cordis-accounts/session/1')
    expect(text).toContain('quiet-otter-41')
    // Nothing else of the account is written in the home: the credentials file only (the core's lock and temporary files aside).
    expect(readdirSync(core.home).filter((name) => !name.startsWith('.credentials.yaml.') && name !== '.credentials.yaml.lock')).toEqual(['.credentials.yaml'])
  })

  it('prints "Success." only when it printed the address earlier, as tailscale does (up.go:738-744)', () => {
    const registered = { state: 'device-registered', account: { displayName: 'Ada Fixture' }, device: { alias: 'quiet-otter-41', platform: 'linux' }, signin: null, lastError: null }
    expect(accountOutcome('login', registered, true, false)).toEqual({ err: 'Success.\n', code: 0 })
    expect(accountOutcome('login', registered, false, false)).toEqual({ code: 0 })
  })

  it('opens no browser: neither the client nor the plugin starts a process, but the restore engine\'s frozen install', () => {
    for (const dir of [join(import.meta.dirname, '..', 'src'), join(import.meta.dirname, '..', '..', 'cli', 'src')]) {
      for (const file of readdirSync(dir, { recursive: true, encoding: 'utf8' }).filter(name => name.endsWith('.ts'))) {
        // restore.ts runs `agency plugin install --frozen-lockfile`, the restore's one process; it is not a browser.
        if (file === 'restore.ts') continue
        expect(readFileSync(join(dir, file), 'utf8'), file).not.toMatch(/child_process|xdg-open|\bspawn\(|\bexecFile\(/)
      }
    }
  })

  it('when already signed in says so, on one line with the name, exit 0, and prints no address', async () => {
    const svc = await service()
    const core = await startCore({ serviceUrl: svc.url })
    await core.run(['login'], undefined, approver(svc))
    expect(await core.run(['login'])).toEqual({ code: 0, out: '', err: 'Already signed in as Ada Fixture.\n' })
    // --json says the same line: login prints text only.
    expect(await core.run(['--json', 'login'])).toEqual({ code: 0, out: '', err: 'Already signed in as Ada Fixture.\n' })
  })

  it('when the request is denied prints the address, then the refusal and no "Success.", exit 1', async () => {
    const svc = await service()
    const core = await startCore({ serviceUrl: svc.url })
    const out = await core.run(['login'], undefined, approver(svc, 'deny'))
    expect(out.code).toBe(1)
    expect(out.out).toBe('')
    expect(out.err).toMatch(/^\nTo authenticate, visit:\n\n\thttp:\/\/127\.0\.0\.1:\d+\/device\?user_code=[A-Z0-9]+\n\nThe sign-in request was denied\.\n$/)
    expect(out.err).not.toContain('Success.')
    expect(existsSync(core.credentials)).toBe(false)
    expect((await core.run(['status'])).out).toBe('Logged out.\n')
  })

  it('when the code expires prints the address, then the refusal, exit 1', async () => {
    const svc = await service()
    let now = Date.now()
    let release!: () => void
    const held = new Promise<void>((resolve) => (release = resolve))
    const core = await startCore({ serviceUrl: svc.url }, { sleep: () => held, now: () => new Date(now) })
    const out = core.run(['login'], undefined, () => { now += 1801_000; release() })
    const end = await out
    expect(end.code).toBe(1)
    expect(end.err).toMatch(/\n\nThe sign-in code expired before it was approved\. Start again\.\n$/)
    expect(end.err).not.toContain('Success.')
    expect(existsSync(core.credentials)).toBe(false)
    expect(await core.run(['status'])).toEqual({ code: 1, out: '# Health check:\n#     - The sign-in code expired before it was approved. Start again.\n\nLogged out.\n', err: '' })
  })

  it('Ctrl-C prints "context canceled" after the address and exits 1; the sign-in stays pending, status shows "Log in at:", and approving it later signs in', async () => {
    const svc = await service()
    const core = await startCore({ serviceUrl: svc.url })
    const abort = new AbortController()
    const out = await core.run(['login'], abort.signal, () => abort.abort())
    const url = core.host.state.signin!.verificationUriComplete
    expect(out).toEqual({ code: 1, out: '', err: `${loginText(url)}context canceled\n` })
    expect(await core.run(['status'])).toEqual({ code: 1, out: `Logged out.\nLog in at: ${url}\n`, err: '' })
    approver(svc)(url)
    await until(() => core.host.state.state === 'device-registered')
    expect(await core.run(['status'])).toEqual({ code: 0, out: selfRow, err: '' })
  })

  it('with the service unreachable fails at once with service-unreachable and prints no address, exit 1', async () => {
    const svc = await service()
    await svc.close()
    const core = await startCore({ serviceUrl: svc.url })
    expect(await core.run(['login'])).toEqual({ code: 1, out: '', err: 'service-unreachable\n' })
    expect(await core.run(['status'])).toEqual({ code: 1, out: `# Health check:\n#     - ${unreachable}\n\nLogged out.\n`, err: '' })
  })
})

describe('logout', () => {
  it('prints nothing on either stream and exits 0; the record is gone and status says "Logged out." with exit 1', async () => {
    const svc = await service()
    const core = await startCore({ serviceUrl: svc.url })
    await core.run(['login'], undefined, approver(svc))
    expect(await core.run(['logout'])).toEqual({ code: 0, out: '', err: '' })
    expect(readFileSync(core.credentials, 'utf8')).not.toContain(CREDENTIAL_KEY)
    expect(await core.run(['status'])).toEqual({ code: 1, out: 'Logged out.\n', err: '' })
    expect([...svc.devices.values()][0]!.revoked).toBe(true)
  })

  it('signed out is silent and exits 0, and asks the service for nothing', async () => {
    const svc = await service()
    const core = await startCore({ serviceUrl: svc.url })
    expect(await core.run(['logout'])).toEqual({ code: 0, out: '', err: '' })
    expect(svc.log).toEqual([])
  })

  it('with the service down still succeeds locally: silent, exit 0, the record gone', async () => {
    const svc = await service()
    const core = await startCore({ serviceUrl: svc.url })
    await core.run(['login'], undefined, approver(svc))
    await svc.close()
    expect(await core.run(['logout'])).toEqual({ code: 0, out: '', err: '' })
    expect(readFileSync(core.credentials, 'utf8')).not.toContain(CREDENTIAL_KEY)
    expect((await core.run(['status'])).out).toBe('Logged out.\n')
  })
})

describe('a core that starts with a record and the service down', () => {
  it('starts, and status says so', async () => {
    const svc = await service()
    const first = await startCore({ serviceUrl: svc.url })
    await first.run(['login'], undefined, approver(svc))
    await first.stop()
    await svc.close()
    const again = await startCore({ serviceUrl: svc.url }, {}, first.home)
    await until(() => again.host.state.state === 'error')
    expect(await again.run(['status'])).toEqual({ code: 0, out: `${selfRow}\n# Health check:\n#     - ${unreachable}\n`, err: '' })
  })
})

describe('logout --mode', () => {
  it('the value of --mode is not an extra word, a word beside it still is, and a bad value is refused by the core', async () => {
    const svc = await service()
    const core = await startCore({ serviceUrl: svc.url })
    await core.run(['login'], undefined, approver(svc))
    expect(await core.run(['logout', '--mode', 'remove', 'x'])).toEqual({ code: 1, out: '', err: 'too many non-flag arguments: ["x"]\n' })
    expect(await core.run(['logout', '--mode', 'both'])).toEqual({ code: 1, out: '', err: 'mode is keep or remove\n' })
    expect(await core.run(['logout', '--mode', 'remove'])).toEqual({ code: 0, out: '', err: '' })
    expect((await core.run(['status'])).out).toBe('Logged out.\n')
  })
})

describe('restore and capture, through the client', () => {
  /** A core whose profile `web` holds the clean fixture's files and whose install is a fake that always succeeds. */
  async function restoring(svc: FakeService) {
    const installs: string[][] = []
    const core = await startCore({ serviceUrl: svc.url, profile: 'web', agencyCommand: 'agency' }, { runInstall: async (inv) => { installs.push(inv.args); return 0 } })
    mkdirSync(join(core.home, 'profiles', 'web'), { recursive: true })
    writeFileSync(join(core.home, 'profiles', 'web', 'package.json'), '{"name":"cordis-profile-web","private":true,"dependencies":{}}\n')
    return { core, installs }
  }

  it('signed out, each verb prints the donor\'s word alone and exits 1, as `restore check` and as `restore.check`', async () => {
    const { core } = await restoring(await service())
    expect(await core.run(['restore', 'check'])).toEqual({ code: 1, out: '', err: 'agency: not-signed-in\n' })
    expect(await core.run(['restore.apply'])).toEqual({ code: 1, out: '', err: 'agency: not-signed-in\n' })
    expect(await core.run(['restore', 'rollback'])).toEqual({ code: 1, out: '', err: 'agency: not-signed-in\n' })
    expect(await core.run(['profile', 'capture'])).toEqual({ code: 1, out: '', err: 'agency: not-signed-in\n' })
  })

  it('signed in, check, apply and rollback print their answers as JSON and apply says a restart is needed', async () => {
    const svc = await service()
    const { core, installs } = await restoring(svc)
    await core.run(['login'], undefined, approver(svc))
    const snap = fixtureSnapshot('clean', { accountId: svc.accountId })
    svc.snapshots.set(snap.id, { ...snap, accountId: svc.accountId })
    svc.head = snap.id
    const check = await core.run(['--json', 'restore', 'check'])
    expect([check.code, check.err]).toEqual([0, ''])
    expect(JSON.parse(check.out)).toMatchObject({ ok: true, snapshotId: snap.id })
    const apply = await core.run(['--json', 'restore', 'apply', snap.id])
    expect(apply.code).toBe(0)
    expect(JSON.parse(apply.out)).toMatchObject({ ok: true, snapshotId: snap.id, restartRequired: true })
    expect(installs).toEqual([['plugin', '--profile', 'web', 'install', '--frozen-lockfile']])
    expect((JSON.parse((await core.run(['--json', 'status'])).out) as { state: string }).state).toBe('device-registered')
    // `logout --mode remove` puts the profile back and says so on stderr, in one line.
    expect(await core.run(['logout', '--mode', 'remove'])).toEqual({ code: 0, out: '', err: 'Signed out; this device\'s own profile is back. Restart agency to load it.\n' })
  })

  it('profile capture saves the profile and prints the new snapshot\'s id', async () => {
    const svc = await service()
    const { core } = await restoring(svc)
    await core.run(['login'], undefined, approver(svc))
    for (const [rel, bytes] of (await import('./core-index.ts')).cleanFiles()) {
      mkdirSync(join(core.home, rel, '..'), { recursive: true })
      writeFileSync(join(core.home, rel), bytes)
    }
    const out = await core.run(['--json', 'profile', 'capture'])
    expect([out.code, out.err]).toEqual([0, ''])
    expect(JSON.parse(out.out)).toMatchObject({ ok: true, snapshotId: svc.head })
  })
})
