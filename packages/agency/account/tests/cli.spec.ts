// Donors: tailscale v1.98.10 cmd/tailscale/cli/up.go (505, 738-744, 777, 805-811), status.go (78, 88-101, 138-154, 157-249, 262-271), logout.go (38-43) and main.go (23) for what each verb prints, to which stream, and how it ends; packages/agency/cli/tests/run.spec.ts for the way a client is run against a throwaway core; cordis-accounts@8072e55 (origin/main) packages/host-plugin/test/helpers.ts `fakeService` for the service.
// Changed: new file. `login`, `logout` and `status` are run through the real client (runCli) and the real socket plugin against a core with the real credentials provider and authorization service in a scratch home, and the fake account service of helpers.ts.
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { NOT_RUNNING, accountOutcome } from '@agency-agency/cli'
import { CREDENTIAL_KEY } from '../src/index.ts'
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
/** What a signed-in `status` prints with no plugin manager in the core: who, the service, this server, and that the list was not read. */
const selfLines = (svc: FakeService): string => `Signed in as ada@github.\nService: ${svc.url}\nThis server: quiet-otter-41 (${process.platform})\nPlugins: not read from the account yet.\n`
const unreachable = 'The account service did not answer. This host keeps working without it.'

describe('logout from a second terminal while login waits', () => {
  it('prints nothing and exits 0; the waiting login prints that the sign-in was withdrawn and exits 1', async () => {
    const svc = await service()
    const core = await startCore({ serviceUrl: svc.url })
    const pending = core.run(['login'])
    await until(() => core.host.state.signin !== null)
    expect(await core.run(['logout'])).toEqual({ code: 0, out: '', err: '' })
    expect(await pending).toMatchObject({ code: 1, out: '', err: expect.stringMatching(/\n\nThe sign-in was withdrawn\.\n$/) })
    expect(await core.run(['status'])).toEqual({ code: 1, out: 'Logged out.\n', err: '' })
  })
})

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

  it('signed in prints who (login@github), the service address, this server and the state of the plugin list, on stdout, exit 0', async () => {
    const svc = await service()
    const core = await startCore({ serviceUrl: svc.url })
    expect((await core.run(['login'], undefined, approver(svc))).code).toBe(0)
    expect(await core.run(['status'])).toEqual({ code: 0, out: selfLines(svc), err: '' })
  })

  it('--json prints the state as JSON indented by two spaces and one newline after it, and exits 0 in every state', async () => {
    const svc = await service()
    const core = await startCore({ serviceUrl: svc.url })
    const out = await core.run(['status', '--json'])
    expect(out).toEqual({ code: 0, out: JSON.stringify({ state: 'signed-out', account: null, service: svc.url, device: null, signin: null, lastError: null, plugins: null, missingKeys: [] }, null, 2) + '\n', err: '' })
    await core.run(['login'], undefined, approver(svc))
    const signed = await core.run(['--json', 'status'])
    expect(signed.code).toBe(0)
    expect(signed.out.endsWith('}\n')).toBe(true)
    expect(JSON.parse(signed.out)).toMatchObject({ state: 'device-registered', account: { displayName: 'Ada Fixture', identity: 'ada@github' }, service: svc.url, device: { alias: 'quiet-otter-41', platform: process.platform }, missingKeys: [] })
  })

  it('in the error state with an account (the service stopped answering) prints the lines, a blank line and the health lines, exit 0', async () => {
    const svc = await service()
    const core = await startCore({ serviceUrl: svc.url })
    await core.run(['login'], undefined, approver(svc))
    await svc.close()
    await core.host.beat()
    expect(await core.run(['status'])).toEqual({ code: 0, out: `${selfLines(svc)}\n# Health check:\n#     - ${unreachable}\n`, err: '' })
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
    const registered = { state: 'device-registered', account: { displayName: 'Ada Fixture', identity: 'ada@github' }, device: { alias: 'quiet-otter-41', platform: 'linux' }, signin: null, lastError: null }
    expect(accountOutcome('login', registered, true, false)).toEqual({ err: 'Success.\n', code: 0 })
    expect(accountOutcome('login', registered, false, false)).toEqual({ code: 0 })
  })

  it('opens no browser: neither the client nor the plugin starts a process', () => {
    for (const dir of [join(import.meta.dirname, '..', 'src'), join(import.meta.dirname, '..', '..', 'cli', 'src')]) {
      for (const file of readdirSync(dir, { recursive: true, encoding: 'utf8' }).filter(name => name.endsWith('.ts'))) {
        expect(readFileSync(join(dir, file), 'utf8'), file).not.toMatch(/child_process|xdg-open|\bspawn\(|\bexecFile\(/)
      }
    }
  })

  it('when already signed in says so, on one line with the name, exit 0, and prints no address', async () => {
    const svc = await service()
    const core = await startCore({ serviceUrl: svc.url })
    await core.run(['login'], undefined, approver(svc))
    expect(await core.run(['login'])).toEqual({ code: 0, out: '', err: 'Already signed in as ada@github.\n' })
    // --json says the same line: login prints text only.
    expect(await core.run(['--json', 'login'])).toEqual({ code: 0, out: '', err: 'Already signed in as ada@github.\n' })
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
    expect(await core.run(['status'])).toEqual({ code: 0, out: selfLines(svc), err: '' })
  })

  it('with the service unreachable fails at once with one plain sentence and prints no address, exit 1', async () => {
    const svc = await service()
    await svc.close()
    const core = await startCore({ serviceUrl: svc.url })
    expect(await core.run(['login'])).toEqual({ code: 1, out: '', err: `${unreachable}\n` })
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

  it('signed out says so on stderr and exits 0, and asks the service for nothing', async () => {
    const svc = await service()
    const core = await startCore({ serviceUrl: svc.url })
    expect(await core.run(['logout'])).toEqual({ code: 0, out: '', err: 'Already logged out.\n' })
    expect(svc.log).toEqual([])
  })

  it('with the service down still forgets the credential: it says the service did not answer, exit 0, the record gone', async () => {
    const svc = await service()
    const core = await startCore({ serviceUrl: svc.url })
    await core.run(['login'], undefined, approver(svc))
    await svc.close()
    expect(await core.run(['logout'])).toEqual({ code: 0, out: '', err: 'Logged out here. The account service did not answer, so this server may still be listed on the account page.\n' })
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
    expect(await again.run(['status'])).toEqual({ code: 0, out: `${selfLines(svc)}\n# Health check:\n#     - ${unreachable}\n`, err: '' })
  })
})

describe('status: the lines about the plugin list and the keys', () => {
  const head = 'Signed in as ada@github.\nService: https://account.agency.agency\nThis server: quiet-otter-41 (linux)\n'
  const view = (plugins: unknown, missingKeys: unknown = []) => ({
    state: 'device-registered', account: { displayName: 'Ada Fixture', identity: 'ada@github' }, service: 'https://account.agency.agency',
    device: { alias: 'quiet-otter-41', platform: 'linux' }, signin: null, lastError: null, plugins, missingKeys,
  })
  const none = { pending: [], failed: [], notListed: [] }
  const say = (v: unknown) => accountOutcome('status', v, false, false)

  it('in sync: "Plugins: in sync at revision N.", exit 0, and no Missing keys line', () => {
    expect(say(view({ revision: 7, ...none }))).toEqual({ out: `${head}Plugins: in sync at revision 7.\n`, code: 0 })
  })

  it('not read yet: says so', () => {
    expect(say(view({ revision: null, ...none })).out).toBe(`${head}Plugins: not read from the account yet.\n`)
    expect(say(view(null)).out).toBe(`${head}Plugins: not read from the account yet.\n`)
  })

  it('a change waiting for the service: names the plugins', () => {
    expect(say(view({ revision: 7, pending: ['a-plugin', 'b-plugin'], failed: [], notListed: [] })).out).toBe(`${head}Plugins: not in sync at revision 7; waiting to send: a-plugin, b-plugin.\n`)
  })

  it('a plugin that did not install: names it and why', () => {
    expect(say(view({ revision: 7, pending: [], failed: [{ name: 'c-plugin', reason: 'did not install: network' }], notListed: [] })).out)
      .toBe(`${head}Plugins: not in sync at revision 7:\n  c-plugin: did not install: the registry did not answer\n`)
  })

  it.each([
    ['did not install: not-found', 'did not install: the package is not in the registry'],
    ['did not install: no-matching-version', 'did not install: the registry has no version that matches'],
    ['did not start: operation-error', 'did not start: the plugin manager reported an error; the core\'s log has the details'],
    ['could not be switched off: failed', 'could not be switched off: it failed'],
    ['did not replace this server\'s copy: network; this server\'s copy did not come back: timeout', 'did not replace this server\'s copy: the registry did not answer; this server\'s copy did not come back: it took too long'],
    ['did not install: the commit declares the package a, not b', 'did not install: the commit declares the package a, not b'],
    ['did not install: unexpected-package other', 'did not install: the package that installed is other, not the one the account lists'],
    ['did not install: unexpected-package', 'did not install: the package that installed is not the one the account lists'],
    ['did not replace this server\'s copy: unexpected-package other; this server\'s copy did not come back: network', 'did not replace this server\'s copy: the package that installed is other, not the one the account lists; this server\'s copy did not come back: the registry did not answer'],
    ['did not install: incompatible-version', 'did not install: it does not support this version of agency'],
    ['did not start: unsupported-platform', 'did not start: it does not support this server\'s platform'],
    ['did not install: invalid-spec', 'did not install: its install spec could not be read'],
    ['did not install: ambiguous-install', 'did not install: the install did not add exactly one package'],
    ['could not be switched off: management-required', 'could not be switched off: agency needs it to manage its plugins'],
    ['could not be switched on: unsupported-platform', 'could not be switched on: it does not support this server\'s platform'],
    ['did not replace this server\'s copy: bundle-in-use', 'did not replace this server\'s copy: this server\'s copy is still running'],
    ['did not replace this server\'s copy: stop-profile', 'did not replace this server\'s copy: this server\'s copy can only be removed while agency is stopped'],
    ['did not replace this server\'s copy: not-removable', 'did not replace this server\'s copy: this server\'s copy cannot be removed'],
    ['did not install: a-word-the-table-lacks', 'did not install: a-word-the-table-lacks'],
  ])('a failed plugin reads "%s" as "%s"', (reason, words) => {
    expect(say(view({ revision: 7, pending: [], failed: [{ name: 'h-plugin', reason }], notListed: [] })).out).toBe(`${head}Plugins: not in sync at revision 7:\n  h-plugin: ${words}\n`)
  })

  it('a plugin left off the account does not break the sync, and is named', () => {
    expect(say(view({ revision: 7, pending: [], failed: [], notListed: [{ name: 'd-plugin', reason: 'credentials' }] })).out)
      .toBe(`${head}Plugins: in sync at revision 7.\n  d-plugin: left off the account (its address carries a user name, password or token, and those never leave this server)\n`)
  })

  it.each([
    ['invalid-spec', 'its install spec could not be read'],
    ['tarball', 'it was installed from a tarball address, which an account cannot list'],
    ['alias', 'it was installed under another package\'s name, which an account cannot list'],
    ['git-not-pinned', 'its Git address names no commit; install it again from a full commit to list it'],
    ['git-path', 'it came from a folder inside a Git repository, which an account cannot list'],
    ['refused: location', 'the account service did not accept its address'],
    ['refused: duplicate', 'the account service did not accept its name, which the list already holds'],
    ['refused: the account keeps at most 1000 plugins', 'the account keeps at most 1000 plugins'],
    ['refused: the account keeps a list of at most 256 KB', 'the account keeps a list of at most 256 KB'],
    ['refused: the account\'s list is full', 'the account\'s list is full'],
    ['another server removed it from the account', 'another server removed it from the account'],
  ])('a plugin left off the account for "%s" is named in words', (reason, words) => {
    expect(say(view({ revision: 7, ...none, notListed: [{ name: 'g-plugin', reason }] })).out).toBe(`${head}Plugins: in sync at revision 7.\n  g-plugin: left off the account (${words})\n`)
  })

  it('a third-party plugin is named as third-party; an index that could not be read says so once', () => {
    expect(say(view({ revision: 7, ...none, thirdParty: ['e-plugin', 'f-plugin'], index: null })).out)
      .toBe(`${head}Plugins: in sync at revision 7.\n  e-plugin: third-party\n  f-plugin: third-party\n`)
    expect(say(view({ revision: 7, ...none, thirdParty: ['e-plugin'], index: 'the index answered HTTP 404' })).out)
      .toBe(`${head}Plugins: in sync at revision 7.\n  e-plugin: third-party\n  agency's index could not be read (the index answered HTTP 404): every plugin that is not a folder shows as third-party\n`)
    expect(say(view({ revision: 7, ...none, thirdParty: [], index: 'the index answered HTTP 404' })).out).toBe(`${head}Plugins: in sync at revision 7.\n`)
  })

  it('the keys the plugins expect that this machine does not have are named under "Missing keys:"', () => {
    expect(say(view({ revision: 7, ...none }, [{ plugin: 'llm-x', key: 'apiKey' }, { plugin: 'llm-x', key: 'auth.token' }])).out)
      .toBe(`${head}Plugins: in sync at revision 7.\nMissing keys:\n  llm-x: apiKey\n  llm-x: auth.token\n`)
  })

  it('an account with no GitHub login is named by its display name', () => {
    expect(say({ ...view({ revision: 1, ...none }), account: { displayName: 'Ada Fixture' } }).out?.startsWith('Signed in as Ada Fixture.\n')).toBe(true)
  })

  it('signed out because the server was removed from the account: the reason as a health line, then "Logged out.", exit 1', () => {
    const removed = { state: 'signed-out', account: null, service: 'https://account.agency.agency', device: null, signin: null, plugins: null, missingKeys: [], lastError: { code: 'revoked', message: 'This server was removed from the account. Log in again to add it back.' } }
    expect(say(removed)).toEqual({ out: '# Health check:\n#     - This server was removed from the account. Log in again to add it back.\n\nLogged out.\n', code: 1 })
  })
})
