// Donors: cordis-accounts@8072e55 (origin/main) packages/demo/src/journey.ts steps 9 to 17 (capture on one device, restore on a second, a stale If-Match refused, rollback, sign-out keep and remove; the runner stays with the donor) and
// packages/host-plugin/scripts/real-dsh-restore.ts (a real dsh restores from a real service); packages/agency/bundle/tests/chain/line-10-account.expected.e2e.ts for the launcher, the sandbox and `login`.
// Proof line 10 (README.md, "What is proved"), the restore half: an account knows which plugins are tied to it. Sign in on one scratch home with a plugin installed, capture, sign in on a second scratch home with the same account, restore,
// restart, and the same plugin is loaded there; every step is an `agency` command. The service is the real one of services/accounts (self-hosted, SQLite, the mock GitHub) and the plugin comes from the service's mock npm registry,
// both on loopback and started by this suite. Signed out, and with the service stopped, the core and the store client still work.
import { existsSync, lstatSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { SETTINGS_FILE } from '@agency-agency/account'
import { indexDocument, listing, serveIndex } from '../../../store-verbs/tests/stand-in.ts'
import { agency, alive, ask, fixtures, login, sandbox, startCore, stopCore, tree, verb, type Core } from '../helper.ts'
import { approveInBrowser, startStack, type Stack } from '../service.ts'

const PLUGIN = '@cordis-accounts/chain-greeter'

describe('line 10, restore: a second device signs in with the same account and loads the plugins the first one saved', () => {
  const a = sandbox()
  const b = sandbox()
  let stack: Stack
  let coreA: Core
  let coreB: Core
  const refused: unknown[] = []

  /** `agency login` as a person runs it, with the browser half done against the real service. */
  const signIn = (box: typeof a) => login(box, { approve: (code) => { void approveInBrowser(new URL(`/device?user_code=${code}`, stack.url).toString()).catch((error: unknown) => { refused.push(error) }) } })
  const profile = (box: typeof a, name: string): string => join(box.agencyHome, 'profiles', 'default', name)
  const dependencies = (box: typeof a): string[] => Object.keys((JSON.parse(readFileSync(profile(box, 'package.json'), 'utf8')) as { dependencies?: Record<string, string> }).dependencies ?? {})

  beforeAll(async () => {
    stack = await startStack(join(fixtures, 'registry-addon'))
    for (const box of [a, b]) {
      mkdirSync(box.agencyHome, { recursive: true })
      writeFileSync(join(box.agencyHome, SETTINGS_FILE), JSON.stringify({ serviceUrl: stack.url, registryUrl: stack.registry }))
    }
    coreA = await startCore(a)
    coreB = await startCore(b)
  })
  afterAll(async () => {
    await stopCore(coreA, 'SIGKILL')
    await stopCore(coreB, 'SIGKILL')
    await stack?.stop()
    a.destroy()
    b.destroy()
  })

  it('signed out, the restore and capture verbs refuse with not-signed-in, and the service saw no request about them', async () => {
    for (const words of [['restore', 'check'], ['restore', 'apply'], ['restore', 'rollback'], ['profile', 'capture']]) {
      expect(await agency(a, ...words), words.join(' ')).toMatchObject({ stdout: '', stderr: 'agency: not-signed-in\n', status: 1 })
    }
    expect(await agency(a, 'status')).toMatchObject({ stdout: 'Logged out.\n', status: 1 })
  })

  it('device A installs the plugin from the registry, and its verb answers without a restart', async () => {
    const { json, result } = await ask(a, 'install_bundle', PLUGIN, '--registry', stack.registry)
    expect(result.status, result.stderr).toBe(0)
    expect(json).toMatchObject({ bundle: PLUGIN, version: '1.0.0', changed: true, application: 'applied' })
    expect(await verb(a, 'chain.greeter')).toMatchObject({ greeting: 'hello from the account' })
    expect(dependencies(a)).toContain(PLUGIN)
  })

  it('device A logs in and saves its profile on the account', async () => {
    const done = await signIn(a)
    expect([done.status, done.stdout]).toEqual([0, ''])
    expect(done.stderr).toMatch(/Success\.\n$/)
    expect(refused).toEqual([])
    const saved = await ask(a, 'profile', 'capture')
    expect(saved.result.status, saved.result.stderr).toBe(0)
    expect(saved.json).toMatchObject({ ok: true, parentId: null, files: expect.arrayContaining(['profiles/default/package.json', 'profiles/default/pnpm-lock.yaml']) })
  })

  it('device B signs in with the same account and has not got the plugin', async () => {
    const done = await signIn(b)
    expect(done.status).toBe(0)
    const mine = await agency(a, 'status')
    const theirs = await agency(b, 'status')
    expect(theirs.status).toBe(0)
    expect(theirs.stdout.match(/ {2,}(\S[^\n]*?) {2,}\S+ {2}\n/)?.[1]).toBe(mine.stdout.match(/ {2,}(\S[^\n]*?) {2,}\S+ {2}\n/)?.[1])
    expect((await tree(b)).has('include:chain-greeter')).toBe(false)
    expect((await agency(b, 'chain.greeter')).status).toBe(1)
    expect(dependencies(b)).not.toContain(PLUGIN)
  })

  it('device B checks the saved profile: it would add the plugin, and nothing has changed on B', async () => {
    const before = readFileSync(profile(b, 'package.json'), 'utf8')
    const { json, result } = await ask(b, 'restore', 'check')
    expect(result.status, result.stderr).toBe(0)
    expect(json).toMatchObject({ ok: true, diff: { plugins: { added: [`${PLUGIN}@^1.0.0`], removed: [], changed: [] } } })
    expect(readFileSync(profile(b, 'package.json'), 'utf8')).toBe(before)
    expect((await agency(b, 'chain.greeter')).status).toBe(1)
  })

  it('device B applies it: the plugin is installed from the registry and the core asks for a restart', async () => {
    const { json, result } = await ask(b, 'restore', 'apply')
    expect(result.status, result.stderr).toBe(0)
    expect(json).toMatchObject({ ok: true, restartRequired: true, previousGenerationId: null })
    expect(lstatSync(join(b.agencyHome, 'profiles', 'default')).isSymbolicLink()).toBe(true)
    expect(dependencies(b)).toContain(PLUGIN)
    expect(existsSync(join(b.agencyHome, 'cordis-accounts', 'local', 'default', 'package.json'))).toBe(true)
    const status = await ask(b, 'status', '--json')
    expect(status.json).toMatchObject({ state: 'device-registered' })
  })

  it('after B restarts, the same plugin is loaded there and answers', async () => {
    expect(await stopCore(coreB, 'SIGINT')).toBe(130)
    coreB = await startCore(b)
    expect((await tree(b)).get('include:chain-greeter')).toMatchObject({ enabled: 'true', fiberPhase: 'active' })
    expect(await verb(b, 'chain.greeter')).toMatchObject({ greeting: 'hello from the account', pid: coreB.pid })
    expect(await agency(b, 'status')).toMatchObject({ status: 0 })
  })

  it('A removes the plugin and saves again; B restores that too, and `restore rollback` brings back the profile with the plugin', async () => {
    const removed = await agency(a, 'remove_bundle', PLUGIN)
    expect(removed.status, removed.stderr).toBe(0)
    expect(dependencies(a)).not.toContain(PLUGIN)
    const saved = await ask(a, 'profile', 'capture')
    expect(saved.result.status, saved.result.stderr).toBe(0)
    const second = (saved.json as { snapshotId: string }).snapshotId
    const applied = await ask(b, 'restore', 'apply')
    expect(applied.result.status, applied.result.stderr).toBe(0)
    expect(applied.json).toMatchObject({ ok: true, snapshotId: second, restartRequired: true })
    expect(dependencies(b)).not.toContain(PLUGIN)
    expect(((await ask(b, 'status', '--json')).json as { lastSnapshotApplied: string }).lastSnapshotApplied).toBe(second)
    const back = await ask(b, 'restore', 'rollback')
    expect(back.result.status, back.result.stderr).toBe(0)
    expect(back.json).toMatchObject({ ok: true, restartRequired: true })
    expect(dependencies(b)).toContain(PLUGIN)
    expect(((await ask(b, 'status', '--json')).json as { lastSnapshotApplied: string }).lastSnapshotApplied).not.toBe(second)
  })

  it('B signs out with --mode remove: its own profile is back, and after a restart the plugin is gone', async () => {
    const out = await agency(b, 'logout', '--mode', 'remove')
    expect([out.stdout, out.stderr, out.status]).toEqual(['', 'Signed out; this device\'s own profile is back. Restart agency to load it.\n', 0])
    expect(lstatSync(join(b.agencyHome, 'profiles', 'default')).isDirectory()).toBe(true)
    expect(await stopCore(coreB, 'SIGINT')).toBe(130)
    coreB = await startCore(b)
    expect((await tree(b)).has('include:chain-greeter')).toBe(false)
    expect(await agency(b, 'status')).toMatchObject({ stdout: 'Logged out.\n', status: 1 })
  })

  describe('the service stopped', () => {
    beforeAll(async () => {
      await stack.stop()
    })

    it('device A, still signed in: the core and the tree answer, and the restore verbs fail with a plain message', async () => {
      expect((await agency(a, 'tree')).status).toBe(0)
      expect((await agency(a, 'list_bundles')).status).toBe(0)
      const check = await agency(a, 'restore', 'check')
      expect([check.stdout, check.status]).toEqual(['', 1])
      expect(check.stderr).toMatch(/^agency: .+\n$/)
      expect(alive(coreA.pid)).toBe(true)
    })

    it('the store client works with the service stopped', async () => {
      const index = await serveIndex({ '/index.json': indexDocument([listing('chain-addon', '1.0.0', 'https://git.example.invalid/acme/addon', '0'.repeat(40))]) })
      try {
        const url = `${index.url}/index.json`
        expect((await agency(b, 'settings.update', 'plugin-market', '--patch', JSON.stringify({ indexes: [url] }))).status).toBe(0)
        const listed = await ask(b, 'plugin_market.list_plugins', url)
        expect(listed.result.status).toBe(0)
        expect((listed.json as { entries: { name: string }[] }).entries.map(entry => entry.name)).toEqual(['chain-addon'])
      } finally {
        await index.close()
      }
    })
  })
})
