// Donors: cordis-accounts@8072e55 (origin/main) packages/host-plugin/test/host-plugin.test.ts ("unsigned use makes no outbound request" 259-283 and the device-code sign-in 285-310)
// with its `fakeService` (packages/agency/account/tests/helpers.ts), packages/agency/account/tests/account.expected.e2e.ts (the verbs through the launcher); tailscale's
// `login`, `status` and `logout` as the account verbs print them (where the donor and tailscale differ, tailscale's way, exit codes included).
// Proof line 10 (README.md, "What is proved"): sign-in from the CLI the way `tailscale login` works, sign-out, and status; the core works signed out and with the account service unreachable.
// The service is the donor's fakeService, started by this suite on loopback. The store client with the service unreachable uses the loopback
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

  it('login prints an address on the service, waits for the approval, and ends with Success. on exit 0', async () => {
    const done = await login(box, svc)
    expect(done.address).toMatch(new RegExp(`^${svc.url}/device\\?user_code=`))
    expect(done.status).toBe(0)
    expect(done.stderr).toMatch(/Success\.\n$/)
    expect(done.stdout).toBe('')
  })

  it('status then names the account and this device, and exits 0', async () => {
    const status = await agency(box, 'status')
    expect(status.status).toBe(0)
    expect(status.stdout).toMatch(/^quiet-otter-41 {2,}Ada Fixture {2,}\S+/m)
  })

  it('a second login while signed in says so on one line, names the account, and exits 0 with no new request for an address', async () => {
    const asked = svc.log.length
    const again = await agency(box, 'login')
    expect([again.stdout, again.stderr, again.status]).toEqual(['', 'Already signed in as Ada Fixture.\n', 0])
    expect(svc.log.slice(asked).map(entry => entry.path)).not.toContain('/api/auth/device/code')
  })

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

    it('status still names the account and says the service did not answer, as a health check line', async () => {
      const status = await agency(box, 'status')
      expect(status.stdout).toMatch(/^quiet-otter-41 {2,}Ada Fixture {2,}\S+/m)
      expect(status.stdout).toContain('# Health check:\n#     - The account service did not answer. This host keeps working without it.\n')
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

    it('logout works: it exits 0 and the device is signed out', async () => {
      const out = await agency(box, 'logout')
      expect([out.stdout, out.stderr, out.status]).toEqual(['', '', 0])
      expect(await agency(box, 'status')).toMatchObject({ stdout: 'Logged out.\n', status: 1 })
    })

    it('signed out with the service still stopped: the core answers, and status says Logged out.', async () => {
      expect((await agency(box, 'tree')).status).toBe(0)
      expect((await agency(box, 'status')).stdout).toBe('Logged out.\n')
    })
  })
})
