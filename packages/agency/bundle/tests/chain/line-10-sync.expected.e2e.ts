// Donors: cordis-accounts@bf7414f packages/demo/src/journey.ts (the person's half of the journey over HTTP: sign in with each provider, approve a device, link, take over, remove a server, delete the account; the runner stays with the donor) and
// cordis-accounts@8072e55 packages/host-plugin/scripts/real-dsh-restore.ts (a real host against the real service); packages/agency/bundle/tests/chain/line-10-account.expected.e2e.ts for the launcher, the sandbox and `login`.
// Proof line 10 (README.md, "What is proved"), the sync half: what plugins an account holds is kept by the servers signed in to it. The service is the real one of services/accounts (self-hosted on SQLite; or, with
// AGENCY_ACCOUNTS_VARIANT=cloudflare, the Worker under workerd on a local D1; with the mock GitHub and Google either way) and the plugins come from its mock npm registry, all on loopback and started by this suite
// (`startStack` of ../service.ts); the person's browser is `Browser` of ../service.ts. Every call a server makes goes through the real `agency` launcher in a scratch home.
// The account and the service answer to each other as the wire contract says: the plugin list with its revision, the device code with the host name, the server's credential and the browser's session.
// A plugin from the mock registry is third-party, so a person's install of it is asked twice (`approved` of ../helper.ts); the account installs the plugins it holds by itself.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { hostname } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { SETTINGS_FILE } from '@agency-agency/account'
import { approved, checkout, fixtures, login, closedIndex, overlayPath, useIndex, sandbox, startCore, stopCore, agency, ask, tree, until, verb, type Core, type Sandbox } from '../helper.ts'
import { Browser, httpDevice, startStack, type Stack } from '../service.ts'

const GREETER = '@cordis-accounts/chain-greeter'
const EXTRA = '@cordis-accounts/chain-extra'

interface Entry { name: string; spec: string; source: string; location: string | null; enabled: boolean }
interface Listed { revision: number; plugins: Entry[] }

describe('line 10, sync: a plugin installed on one server is installed on every server signed in to the account', () => {
  const a = sandbox()
  const b = sandbox()
  const c = sandbox()
  let stack: Stack
  let coreA: Core
  let coreB: Core
  let coreC: Core
  /** What the person's browser, signed in with GitHub as `ada`, sees of the account. */
  let ada: Browser
  const refused: unknown[] = []
  const shown: Record<string, any>[] = []

  /** `agency login` on a server, approved by `person`'s browser: the approval page is looked up first, as the page does. */
  const signIn = (box: Sandbox, person: Browser) => login(box, {
    approve: (code) => {
      void person.approve(code).then((request) => { shown.push(request) }).catch((error: unknown) => { refused.push(error) })
    },
  })
  const plugins = async (person: Browser): Promise<Listed> => (await person.get('/v1/plugins')).body as Listed
  /** The account's list once `done` accepts it. */
  const listed = (person: Browser, done: (list: Listed) => boolean): Promise<Listed> => until(() => plugins(person), done, 200)
  const names = (list: Listed): string[] => list.plugins.map(entry => entry.name).sort()
  /** The credential a server holds: the account service's token in the server's own credentials file. */
  // The record is YAML, in block or in flow style (`{ sessionToken: …, accountId: … }`): the token ends before a comma or a brace.
  const credential = (box: Sandbox): string => /sessionToken:\s*["']?([^\s,"'}]+)/.exec(readFileSync(join(box.agencyHome, '.credentials.yaml'), 'utf8'))![1]!
  const bearer = (token: string, method: string, path: string, body?: unknown): Promise<Response> => fetch(new URL(path, stack.url), {
    method, headers: { authorization: `Bearer ${token}`, ...body === undefined ? {} : { 'content-type': 'application/json' } }, ...body === undefined ? {} : { body: JSON.stringify(body) },
  })
  const alias = async (box: Sandbox): Promise<string> => /This server: (\S+) /.exec((await agency(box, 'status')).stdout)![1]!

  beforeAll(async () => {
    stack = await startStack(join(fixtures, 'registry-addon'), join(fixtures, 'registry-extra'))
    // The service is told by the settings file, which is where a person would put it.
    for (const box of [a, b, c]) {
      mkdirSync(box.agencyHome, { recursive: true })
      writeFileSync(join(box.agencyHome, SETTINGS_FILE), JSON.stringify({ serviceUrl: stack.url }))
      useIndex(box, await closedIndex())
      // The hand-edited overlay makes a server look at the service every second, so a test does not wait a minute for a heartbeat.
      writeFileSync(overlayPath(box), '- id: cordis-accounts\n  config:\n    heartbeatMs: 1000\n')
    }
    ada = new Browser(stack.url)
    coreA = await startCore(a)
    coreB = await startCore(b)
    coreC = await startCore(c)
  })
  afterAll(async () => {
    for (const core of [coreA, coreB, coreC]) await stopCore(core, 'SIGKILL')
    await stack?.stop()
    for (const box of [a, b, c]) box.destroy()
  })

  it('signed out, home A installs a plugin from the registry: it loads, and status says Logged out.', async () => {
    const { json, result } = await approved(a, 'install_bundle', GREETER, '--registry', stack.registry)
    expect(result.status, result.stderr).toBe(0)
    expect(json).toMatchObject({ bundle: GREETER, version: '1.0.0', changed: true, application: 'applied' })
    expect(await verb(a, 'chain.greeter')).toMatchObject({ greeting: 'hello from the account' })
    expect(await agency(a, 'status')).toMatchObject({ stdout: 'Logged out.\n', status: 1 })
  })

  it('signed out, home B installs another plugin of its own', async () => {
    const { result } = await approved(b, 'install_bundle', EXTRA, '--registry', stack.registry)
    expect(result.status, result.stderr).toBe(0)
    expect(await verb(b, 'chain.extra')).toMatchObject({ greeting: 'hello from the extra' })
  })

  it('home A signs in with GitHub; the approval page named this machine, where it asked from and when', async () => {
    await ada.signIn('github', 'ada')
    const done = await signIn(a, ada)
    expect(refused).toEqual([])
    expect([done.status, done.stdout]).toEqual([0, ''])
    expect(done.stderr).toMatch(/Success\.\n$/)
    expect(shown).toHaveLength(1)
    const request = shown[0]!.request as { hostname: string; ip: string; location: unknown; requestedAt: string }
    expect(request.hostname).toBe(hostname())
    expect(request.ip).toMatch(/^(127\.0\.0\.1|::1|::ffff:127\.0\.0\.1)$/)
    expect(request.location).toEqual(stack.location)
    expect(Math.abs(Date.now() - Date.parse(request.requestedAt))).toBeLessThan(120_000)
    expect((await agency(a, 'status')).stdout).toMatch(/^Signed in as ada-gh@github\.\n/)
  })

  it('the plugin A already had is on the account, exactly as the contract says', async () => {
    const list = await listed(ada, l => l.plugins.length === 1)
    // install_bundle saves a registry package as exactly the version it read, so the account holds that version.
    expect(list.plugins[0]).toEqual({ name: GREETER, spec: '1.0.0', source: 'registry', location: new URL(stack.registry).href, enabled: true })
    expect(list.revision).toBeGreaterThan(0)
    expect((await ada.get('/v1/plugins')).headers.get('etag')).toBe(`"${String(list.revision)}"`)
  })

  it('switching it off, then on, then removing it follow on the account, each at a higher revision', async () => {
    const before = (await plugins(ada)).revision
    expect((await ask(a, 'set_bundle', GREETER, '--no-enabled')).result.status).toBe(0)
    const off = await listed(ada, l => l.plugins[0]?.enabled === false)
    expect(off.revision).toBeGreaterThan(before)
    expect((await ask(a, 'set_bundle', GREETER, '--enabled')).result.status).toBe(0)
    const on = await listed(ada, l => l.plugins[0]?.enabled === true)
    expect(on.revision).toBeGreaterThan(off.revision)
    expect((await ask(a, 'remove_bundle', GREETER)).result.status).toBe(0)
    const gone = await listed(ada, l => l.plugins.length === 0)
    expect(gone.revision).toBeGreaterThan(on.revision)
    const { result } = await approved(a, 'install_bundle', GREETER, '--registry', stack.registry)
    expect(result.status, result.stderr).toBe(0)
    expect(names(await listed(ada, l => l.plugins.length === 1))).toEqual([GREETER])
  })

  it('home B, fresh, signs in with the same account: the plugin is installed and loaded with no command and no restart, and B\'s own is added to the account', async () => {
    const done = await signIn(b, ada)
    expect(refused).toEqual([])
    expect(done.status).toBe(0)
    const rows = await until(() => tree(b), t => t.get('include:chain-greeter')?.fiberPhase === 'active', 300)
    expect(rows.get('include:chain-greeter')).toMatchObject({ enabled: 'true', fiberPhase: 'active' })
    expect(await verb(b, 'chain.greeter')).toMatchObject({ greeting: 'hello from the account', pid: coreB.pid })
    expect(await verb(b, 'chain.extra')).toMatchObject({ pid: coreB.pid })
    expect(names(await listed(ada, l => l.plugins.length === 2))).toEqual([EXTRA, GREETER])
    expect(await until(async () => (await agency(b, 'status')).stdout, out => out.includes('Plugins: in sync'), 200)).toMatch(/^Signed in as ada-gh@github\./)
  })

  it('A, a revision behind B, switches its plugin off: the service answers 412 with the current list, A merges and writes again, and neither change is lost', async () => {
    const before = await plugins(ada)
    expect(names(before)).toEqual([EXTRA, GREETER])
    expect((await ask(a, 'set_bundle', GREETER, '--no-enabled')).result.status).toBe(0)
    const after = await listed(ada, l => l.plugins.find(entry => entry.name === GREETER)?.enabled === false)
    expect(names(after)).toEqual([EXTRA, GREETER])
    expect(after.plugins.find(entry => entry.name === EXTRA)).toMatchObject({ enabled: true })
    expect(after.revision).toBeGreaterThan(before.revision)
    expect((await ask(a, 'set_bundle', GREETER, '--enabled')).result.status).toBe(0)
    expect((await listed(ada, l => l.plugins.find(entry => entry.name === GREETER)?.enabled === true)).revision).toBeGreaterThan(after.revision)
  })

  it('A starts again and has B\'s plugin: the account is read at start', async () => {
    expect(await stopCore(coreA, 'SIGINT')).toBe(130)
    coreA = await startCore(a)
    const rows = await until(() => tree(a), t => t.get('include:chain-extra')?.fiberPhase === 'active', 300)
    expect(rows.get('include:chain-extra')).toMatchObject({ enabled: 'true' })
    expect(await verb(a, 'chain.extra')).toMatchObject({ pid: coreA.pid })
  })

  describe('Google and GitHub, one account', () => {
    let google: Browser
    it('an unlinked Google identity signs in to a separate, empty account', async () => {
      google = new Browser(stack.url)
      await google.signIn('google', 'ada')
      const mine = (await ada.get('/v1/me')).body as { id: string }
      const theirs = (await google.get('/v1/me')).body as { id: string }
      expect(theirs.id).not.toBe(mine.id)
      expect((await plugins(google))).toEqual({ revision: 0, plugins: [] })
    })

    it('linking it from the GitHub account is offered as a takeover of the empty one; after "are you sure", both sign-ins are one account', async () => {
      const end = await ada.link('google', 'ada')
      expect(end).toMatch(/error=account_already_linked_to_different_user/)
      const offer = await ada.get('/v1/me/takeover')
      expect(offer.status).toBe(200)
      expect(offer.body).toMatchObject({ refusal: null, identity: { provider: 'google' }, account: { plugins: 0, devices: 0 } })
      const done = await ada.post('/v1/me/takeover')
      expect(done.status, JSON.stringify(done.body)).toBe(200)
      const links = (await ada.get('/v1/me/links')).body as { provider: string }[]
      expect(links.map(link => link.provider).sort()).toEqual(['github', 'google'])
      expect((await google.get('/v1/me')).status).toBe(401)
    })

    it('a server signed in with Google reaches the same account, and gets its plugins', async () => {
      const person = new Browser(stack.url)
      await person.signIn('google', 'ada')
      expect(((await person.get('/v1/me')).body as { id: string }).id).toBe(((await ada.get('/v1/me')).body as { id: string }).id)
      const done = await signIn(c, person)
      expect(refused).toEqual([])
      expect(done.status).toBe(0)
      expect((await agency(c, 'status')).stdout).toMatch(/^Signed in as ada-gh@github\./)
      const rows = await until(() => tree(c), t => t.get('include:chain-greeter')?.fiberPhase === 'active' && t.get('include:chain-extra')?.fiberPhase === 'active', 300)
      expect(rows.get('include:chain-greeter')).toMatchObject({ enabled: 'true' })
      expect(((await ada.get('/v1/devices')).body as unknown[]).length).toBe(3)
    })

    it('an account that holds something is refused: nothing is taken over and nothing is lost', async () => {
      const bram = new Browser(stack.url)
      await bram.signIn('github', 'bram')
      await httpDevice(stack.url, bram, 'bram-box')
      // bram's Google identity makes a separate, empty account; joining it to bram's GitHub one would have to take over an account that holds a server.
      const empty = new Browser(stack.url)
      await empty.signIn('google', 'bram')
      const end = await empty.link('github', 'bram')
      expect(end).toMatch(/error=account_already_linked_to_different_user/)
      const offer = await empty.get('/v1/me/takeover')
      expect(offer.body).toMatchObject({ refusal: 'account_not_empty', account: { devices: 1 } })
      const done = await empty.post('/v1/me/takeover')
      expect(done.status).toBe(409)
      expect(done.body).toMatchObject({ error: 'account_not_empty' })
      expect((await empty.delete('/v1/me/takeover')).body).toEqual({ ok: true })
      expect((await empty.get('/v1/me/takeover')).status).toBe(404)
      expect((await bram.get('/v1/me')).status).toBe(200)
      expect(((await bram.get('/v1/devices')).body as unknown[]).length).toBe(1)
    })
  })

  describe('a person who only has Google', () => {
    const e = sandbox()
    let coreE: Core
    let person: Browser
    beforeAll(async () => {
      mkdirSync(e.agencyHome, { recursive: true })
      writeFileSync(join(e.agencyHome, SETTINGS_FILE), JSON.stringify({ serviceUrl: stack.url }))
      useIndex(e, await closedIndex())
      coreE = await startCore(e)
    })
    afterAll(async () => {
      await stopCore(coreE, 'SIGKILL')
      e.destroy()
    })

    it('a login denied on the approval page prints one plain line, exits 1, and keeps no credential', async () => {
      person = new Browser(stack.url)
      await person.signIn('google', 'bram')
      const done = await login(e, { approve: (code) => { void person.deny(code).catch((error: unknown) => { refused.push(error) }) } })
      expect(refused).toEqual([])
      expect([done.stdout, done.status]).toEqual(['', 1])
      expect(done.stderr).toMatch(/\n\nThe sign-in request was denied\.\n$/)
      expect(await agency(e, 'status')).toMatchObject({ stdout: 'Logged out.\n', status: 1 })
      expect(existsSync(join(e.agencyHome, '.credentials.yaml')) ? readFileSync(join(e.agencyHome, '.credentials.yaml'), 'utf8') : '').not.toContain('sessionToken')
    })

    it('a server signed in through Google alone says who by the name Google gave, and is not given a GitHub login', async () => {
      const done = await signIn(e, person)
      expect(refused).toEqual([])
      expect(done.status).toBe(0)
      const status = await until(() => agency(e, 'status'), r => r.stdout.includes('Plugins: in sync'), 200)
      expect(status.stdout).toMatch(/^Signed in as Bram Fixture\.\n/)
      expect(status.stdout).not.toContain('@github')
    })

    it('status names the service, and this server by the name the account page lists it under; a second login says who on one line and exits 0', async () => {
      const devices = (await person.get('/v1/devices')).body as { alias: string }[]
      expect(devices).toHaveLength(1)
      const status = await agency(e, 'status')
      const literal = (text: string): string => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
      expect(status.status).toBe(0)
      expect(status.stdout).toMatch(new RegExp(`^Signed in as Bram Fixture\\.\\nService: ${literal(stack.url)}\\nThis server: ${literal(devices[0]!.alias)} \\(\\w+\\)\\nPlugins: in sync at revision 0\\.\\n$`))
      expect(await agency(e, 'login')).toEqual({ stdout: '', stderr: 'Already signed in as Bram Fixture.\n', status: 0 })
    })

    it('logout removes this server from the account and forgets the credential; the plugins stay installed', async () => {
      const { result } = await approved(e, 'install_bundle', GREETER, '--registry', stack.registry)
      expect(result.status, result.stderr).toBe(0)
      expect(names(await listed(person, l => l.plugins.length === 1))).toEqual([GREETER])
      const token = credential(e)
      expect((await bearer(token, 'GET', '/v1/plugins')).status).toBe(200)
      expect(await agency(e, 'logout')).toEqual({ stdout: '', stderr: '', status: 0 })
      const devices = (await person.get('/v1/devices')).body as { revokedAt?: string }[]
      expect(devices.map(device => typeof device.revokedAt)).toEqual(['string'])
      expect((await bearer(token, 'GET', '/v1/plugins')).status).toBe(401)
      expect(await agency(e, 'status')).toMatchObject({ stdout: 'Logged out.\n', status: 1 })
      expect(await verb(e, 'chain.greeter')).toMatchObject({ greeting: 'hello from the account' })
      expect(names(await plugins(person))).toEqual([GREETER])
    })
  })

  describe('the server\'s credential and the account page', () => {
    it('the server\'s credential cannot delete the account, link or unlink a sign-in, or remove another server', async () => {
      const token = credential(a)
      const name = await alias(b)
      const del = await bearer(token, 'DELETE', '/v1/me')
      expect([del.status, await del.json()]).toEqual([403, { error: 'browser_session_required' }])
      const takeover = await bearer(token, 'POST', '/v1/me/takeover', {})
      expect(takeover.status).toBe(403)
      const others = (await ada.get('/v1/devices')).body as { id: string; alias: string }[]
      const other = others.find(device => device.alias === name)!
      expect((await bearer(token, 'POST', `/v1/devices/${other.id}/revoke`, {})).status).toBeGreaterThanOrEqual(400)
      expect((await ada.get('/v1/me')).status).toBe(200)
      expect(((await ada.get('/v1/devices')).body as unknown[]).length).toBe(3)
    })

    it('removing server C on the account page signs it out, and it says so', async () => {
      const name = await alias(c)
      const device = ((await ada.get('/v1/devices')).body as { id: string; alias: string }[]).find(d => d.alias === name)!
      const removed = await ada.post(`/v1/devices/${device.id}/revoke`, {})
      expect(removed.status, JSON.stringify(removed.body)).toBe(200)
      const out = await until(() => agency(c, 'status'), r => r.status === 1, 300)
      expect(out.stdout).toMatch(/Logged out\.\n$/)
      expect(out.stdout).toContain('This server was removed from the account. Log in again to add it back.')
      expect((await agency(c, 'tree')).status).toBe(0)
    })

    it('the wire contract, called by hand with a server\'s credential: ETag, 428, 412 with the current list, 422 naming the entry, 413 over the ceiling, and no write from a browser', async () => {
      const wire = await httpDevice(stack.url, ada, 'wire-box')
      const call = (method: string, headers: Record<string, string>, body?: unknown): Promise<Response> => fetch(new URL('/v1/plugins', stack.url), {
        method, headers: { authorization: `Bearer ${wire.token}`, ...body === undefined ? {} : { 'content-type': 'application/json' }, ...headers }, ...body === undefined ? {} : { body: JSON.stringify(body) },
      })
      const got = await call('GET', {})
      const current = await got.json() as Listed
      expect([got.status, got.headers.get('etag')]).toEqual([200, `"${String(current.revision)}"`])
      expect(Object.keys(current).sort()).toEqual(['plugins', 'revision'])
      for (const entry of current.plugins) expect(Object.keys(entry).sort()).toEqual(['enabled', 'location', 'name', 'source', 'spec'])
      expect((await call('PUT', {}, { plugins: current.plugins })).status).toBe(428)
      const stale = await call('PUT', { 'if-match': '"0"' }, { plugins: [] })
      expect(stale.status).toBe(412)
      expect(stale.headers.get('etag')).toBe(`"${String(current.revision)}"`)
      expect(await stale.json()).toEqual(current)
      const same = await call('PUT', { 'if-match': `"${String(current.revision)}"` }, { plugins: current.plugins })
      expect(same.status).toBe(200)
      expect(((await same.json()) as Listed).revision).toBe(current.revision + 1)
      const bad = await call('PUT', { 'if-match': `"${String(current.revision + 1)}"` }, { plugins: [{ name: EXTRA, spec: '^1.0.0', source: 'registry', location: 'https://person:secret@registry.example', enabled: true }] })
      const refusal = await bad.text()
      expect(bad.status).toBe(422)
      expect(JSON.parse(refusal)).toMatchObject({ entry: 0, check: expect.any(String) })
      expect(refusal).not.toContain('secret')
      const many = Array.from({ length: 1001 }, (_, i) => ({ name: `plugin-${String(i)}`, spec: '1.0.0', source: 'registry', location: null, enabled: true }))
      expect((await call('PUT', { 'if-match': `"${String(current.revision + 1)}"` }, { plugins: many })).status).toBe(413)
      expect((await ada.send('PUT', '/v1/plugins', { plugins: [] })).status).toBe(403)
      expect(await plugins(ada)).toMatchObject({ revision: current.revision + 1 })
    })

    it('deleting the account asks for a fresh sign-in, removes everything, and the other servers report signed out', async () => {
      const token = credential(a)
      expect((await bearer(token, 'GET', '/v1/plugins')).status).toBe(200)
      const again = new Browser(stack.url)
      await again.signIn('github', 'ada')
      const gone = await again.delete('/v1/me')
      expect(gone.status, JSON.stringify(gone.body)).toBe(200)
      expect(gone.body).toMatchObject({ ok: true })
      expect((await again.get('/v1/me')).status).toBe(401)
      for (const box of [a, b]) {
        const out = await until(() => agency(box, 'status'), r => r.status === 1, 300)
        expect(out.stdout).toMatch(/Logged out\.\n$/)
      }
      expect((await bearer(token, 'GET', '/v1/plugins')).status).toBe(401)
      // Signing in again with the same provider makes a new, empty account.
      const fresh = new Browser(stack.url)
      await fresh.signIn('github', 'ada')
      expect(await plugins(fresh)).toEqual({ revision: 0, plugins: [] })
    })

    it('the plugins stay installed on the servers that were signed out', async () => {
      expect(await verb(a, 'chain.greeter')).toMatchObject({ greeting: 'hello from the account' })
      expect(await verb(b, 'chain.extra')).toMatchObject({ greeting: 'hello from the extra' })
    })
  })

  describe('the service stopped', () => {
    // A home that was never signed in, pointed at the service address after the service is gone. (Home A cannot show this step: the plugins it took from the account came from the mock registry, which goes with the stack, and the plugin manager resolves them again at its next install.)
    const d = sandbox()
    let coreD: Core
    beforeAll(async () => {
      await stack.stop()
      mkdirSync(d.agencyHome, { recursive: true })
      writeFileSync(join(d.agencyHome, SETTINGS_FILE), JSON.stringify({ serviceUrl: stack.url }))
      useIndex(d, await closedIndex())
      coreD = await startCore(d)
    })
    afterAll(async () => {
      await stopCore(coreD, 'SIGKILL')
      d.destroy()
    })

    it('signed out, the core runs, status says Logged out., and a plugin installs from a folder and loads', async () => {
      expect((await agency(d, 'tree')).status).toBe(0)
      expect(await agency(d, 'status')).toMatchObject({ stdout: 'Logged out.\n', status: 1 })
      const { result } = await ask(d, 'install_bundle', checkout(d, 'probe'))
      expect(result.status, result.stdout + result.stderr).toBe(0)
      expect(await verb(d, 'chain.probe')).toMatchObject({ greeting: 'hello' })
    })

    it('a login prints one plain line and exits 1, and the plugin is still there', async () => {
      const out = await agency(d, 'login')
      expect([out.stdout, out.stderr, out.status]).toEqual(['', 'The account service did not answer. This host keeps working without it.\n', 1])
      expect(await verb(d, 'chain.probe')).toMatchObject({ greeting: 'hello' })
    })
  })
})
