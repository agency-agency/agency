// Donors: cordis-accounts@8072e55 (origin/main) packages/host-plugin/test/host-plugin.test.ts ("unsigned use makes no outbound request" 259-283 and the device-code sign-in 285-310)
// with its `fakeService` (packages/agency/account/tests/helpers.ts), packages/agency/account/tests/account.expected.e2e.ts (the verbs through the launcher); tailscale's
// `login`, `status` and `logout` as the account verbs print them (where the donor and tailscale differ, tailscale's way, exit codes included).
// Proof line 10 (README.md, "What is proved"): sign-in from the CLI the way `tailscale login` works, sign-out, and status; the core works signed out and with the account service unreachable; a second home signed in with the same account gets the plugins on the account.
// The service is the donor's fakeService, started by this suite on loopback. The step with two homes and plugins on the account needs the new service (GET and PUT /v1/plugins, the real one of services/accounts, with the mock registry of ../service.ts): it is a skipped case below, for the integration step to fill in once the branches are merged. The store client with the service unreachable uses the loopback
// stand-in index of packages/agency/store-verbs/tests/stand-in.ts, as line-09-store.expected.e2e.ts does.
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { fakeService, type FakeService } from '../../../account/tests/helpers.ts'
import { indexDocument, listing, serveIndex } from '../../../store-verbs/tests/stand-in.ts'
import { SETTINGS_FILE } from '@agency-agency/account'
import { agency, alive, login, sandbox, startCore, stopCore, tree, type Core } from '../helper.ts'

const box = sandbox()

describe('line 10: login, status and logout against the account service, and the core without it', () => {
  let svc: FakeService
  let core: Core
  beforeAll(async () => {
    svc = await fakeService()
    mkdirSync(box.agencyHome, { recursive: true })
    writeFileSync(join(box.agencyHome, SETTINGS_FILE), JSON.stringify({ serviceUrl: svc.url }))
    core = await startCore(box)
  })
  afterAll(async () => {
    await stopCore(core, 'SIGKILL')
    await svc?.close()
    box.destroy()
  })

  it('signed out: status says Logged out. and exits 1, and the service saw no request', async () => {
    const status = await agency(box, 'status')
    expect([status.stdout, status.stderr, status.status]).toEqual(['Logged out.\n', '', 1])
    expect(svc.log).toEqual([])
  })

  it('signed out: logout says so and exits 0', async () => {
    const out = await agency(box, 'logout')
    expect([out.stdout, out.stderr, out.status]).toEqual(['', 'Already logged out.\n', 0])
  })

  it('a login that is denied prints the address, then one plain line, and exits 1 with no credential kept', async () => {
    const done = await login(box, { approve: code => { svc.deny(code) } })
    expect(done.status).toBe(1)
    expect(done.stdout).toBe('')
    expect(done.stderr).toMatch(/\n\nThe sign-in request was denied\.\n$/)
    expect(done.stderr).not.toContain('Success.')
    expect(await agency(box, 'status')).toMatchObject({ stdout: 'Logged out.\n', status: 1 })
  })

  it('login prints an address on the service, waits for the approval, and ends with Success. on exit 0', async () => {
    const done = await login(box, svc)
    expect(done.address).toMatch(new RegExp(`^${svc.url}/device\\?user_code=`))
    expect(done.status).toBe(0)
    expect(done.stderr).toMatch(/Success\.\n$/)
    expect(done.stdout).toBe('')
  })

  it('status then names the person as login@github, the service address, this server and the state of the plugin list, and exits 0', async () => {
    // The plugin list is read after the sign-in, so "in sync" can be a moment behind.
    let status = await agency(box, 'status')
    for (let tries = 0; tries < 50 && !status.stdout.includes('Plugins: in sync'); tries++) {
      await new Promise(resolve => setTimeout(resolve, 200))
      status = await agency(box, 'status')
    }
    expect(status.status).toBe(0)
    expect(status.stdout).toMatch(new RegExp(`^Signed in as ada@github\\.\nService: ${svc.url.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\nThis server: quiet-otter-41 \\(\\w+\\)\nPlugins: in sync at revision \\d+\\.\n$`))
  })

  it('a second login while signed in says so on one line, names the account, and exits 0 with no new request for an address', async () => {
    const asked = svc.log.length
    const again = await agency(box, 'login')
    expect([again.stdout, again.stderr, again.status]).toEqual(['', 'Already signed in as ada@github.\n', 0])
    expect(svc.log.slice(asked).map(entry => entry.path)).not.toContain('/api/auth/device/code')
  })

  // Not run until the integration step. It needs the new service (the real one of services/accounts with GET and PUT /v1/plugins, from the service branch) and the mock registry of ../service.ts, which this suite does not start: a plugin installed in this home reaches the account, and a second scratch home that signs in with the same account has it installed and loaded with no command and no restart.
  it.skip('integration step: a plugin installed in one home is installed and loaded in a second home signed in with the same account, with no command and no restart', () => {})

  describe('the service stopped', () => {
    beforeAll(async () => {
      await svc.close()
      expect(await stopCore(core, 'SIGINT')).toBe(130)
    })

    it('the core still starts, with the account row in the tree', async () => {
      core = await startCore(box)
      expect(alive(core.pid)).toBe(true)
      expect((await tree(box)).get('include:cordis-accounts')).toMatchObject({ enabled: 'true', fiberPhase: 'active' })
      expect((await agency(box, 'tree')).status).toBe(0)
    })

    it('status still names the person and says the service did not answer, as a health check line', async () => {
      const status = await agency(box, 'status')
      expect(status.stdout).toMatch(/^Signed in as ada@github\.\nService: \S+\nThis server: quiet-otter-41 \(\w+\)\nPlugins: not read from the account yet\.\n/)
      expect(status.stdout).toContain('\n# Health check:\n#     - The account service did not answer. This host keeps working without it.\n')
    })

    // Signed in with a health warning exits 0, as tailscale's status of a running node with health lines does (status.go:246-249).
    it('status signed in with a health warning exits 0', async () => {
      expect((await agency(box, 'status')).status).toBe(0)
    })

    it('the store client works with the account service unreachable: an index is set, read and listed', async () => {
      const index = await serveIndex({ '/index.json': indexDocument([listing('chain-addon', '1.0.0', 'https://git.example.invalid/acme/addon', '0'.repeat(40))]) })
      try {
        const url = `${index.url}/index.json`
        const set = await agency(box, 'settings.update', 'plugin-market', '--patch', JSON.stringify({ indexes: [url] }))
        expect([set.status, set.stderr]).toEqual([0, ''])
        const listed = await agency(box, 'plugin_market.list_plugins', url)
        expect(listed.status).toBe(0)
        expect((JSON.parse(listed.stdout) as { entries: { name: string }[] }).entries.map(entry => entry.name)).toEqual(['chain-addon'])
        expect(index.requests).toContain('/index.json')
      } finally {
        await index.close()
      }
    })

    it('logout works: it forgets the credential, says the service did not answer, exits 0, and the device is signed out', async () => {
      const out = await agency(box, 'logout')
      expect([out.stdout, out.stderr, out.status]).toEqual(['', 'Logged out here. The account service did not answer, so this server may still be listed on the account page.\n', 0])
      expect(await agency(box, 'status')).toMatchObject({ stdout: 'Logged out.\n', status: 1 })
    })

    it('a login with the service stopped prints one plain line, no address, and exits 1', async () => {
      const out = await agency(box, 'login')
      expect([out.stdout, out.stderr, out.status]).toEqual(['', 'The account service did not answer. This host keeps working without it.\n', 1])
    })

    it('signed out with the service still stopped: the core answers, and status says why the last login failed, then Logged out., exit 1', async () => {
      expect((await agency(box, 'tree')).status).toBe(0)
      expect(await agency(box, 'status')).toMatchObject({ stdout: '# Health check:\n#     - The account service did not answer. This host keeps working without it.\n\nLogged out.\n', status: 1 })
    })
  })
})
