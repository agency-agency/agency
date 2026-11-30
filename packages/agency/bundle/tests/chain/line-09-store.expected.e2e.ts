// Donors: deepseek-ai/deepseek-harness@841f76d3 packages/boot/plugin-market/tests/market.spec.ts (what the market lists and says of a failed read), packages/boot/plugin-manager/tests/operations.spec.ts:418-436
// (a run that installs another package than the caller expects is undone and refused with `unexpected-package`) and packages/boot/plugin-manager/tests/manager.spec.ts:320-345 (a Git package in a scratch repository reached
// by `url.<file URL>.insteadOf`); cordis-accounts@8072e55 packages/host-plugin/test/host-plugin.test.ts (the device-code sign-in against `fakeService`), as line-10-account.expected.e2e.ts runs it.
// RULES Done line 9: the store client lists and installs from an index in DSH's index format served by a local stand-in, signed out and signed in; a package that is not the one expected is refused.
// DECISIONS "Store verbs": the list of indexes is changed with `settings.update` on the store row, and the install is `install_bundle` with the listed target, `--registry` and `--expected`; "nothing differs between signed in and signed out".
import { spawn } from 'node:child_process'
import { createServer } from 'node:net'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it, onTestFinished } from 'vitest'
import { fakeService, type FakeService } from '../../../account/tests/helpers.ts'
import { commitFixture, indexDocument, insteadOf, listing, serveIndex, type IndexServer } from '../../../store-verbs/tests/stand-in.ts'
import { agency, alive, ask, binary, fixtures, sandbox, startCore, stopCore, tree, verb, type Core, type Sandbox } from '../helper.ts'

const origin = 'https://git.example.invalid/acme/addon'
const SETTINGS_FILE = 'cordis-accounts.settings.json'

/** `agency login` as a person runs it, approved on the fake service; resolves once the device is registered. */
async function signIn(box: Sandbox, svc: FakeService): Promise<number | null> {
  const bin = binary()
  const child = spawn(bin.command, [...bin.args, 'login'], { env: box.env, stdio: ['ignore', 'pipe', 'pipe'] })
  onTestFinished(() => { child.kill('SIGKILL') })
  const ended = new Promise<number | null>(resolve => child.once('close', code => { resolve(code) }))
  let stderr = ''
  const address = await new Promise<string>((resolve) => {
    child.stderr.on('data', (chunk: Buffer) => {
      stderr += chunk.toString('utf8')
      const found = /\nTo authenticate, visit:\n\n\t(\S+)\n\n/.exec(stderr)
      if (found) resolve(found[1]!)
    })
  })
  svc.approve(new URL(address).searchParams.get('user_code')!)
  return await ended
}

/** A loopback port nothing listens on: bound, then released. */
async function closedPort(): Promise<number> {
  const server = createServer()
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
  const { port } = server.address() as { port: number }
  await new Promise<void>(resolve => server.close(() => { resolve() }))
  return port
}

const observed: Record<string, Record<string, unknown>> = {}
let index: IndexServer
let commit: string
let repository: string
let holder: ReturnType<typeof sandbox>
let dead: string

interface Listed { name: string; versions: { version: string; install: { spec: string; registry?: string } }[] }

/** The same cases signed out and signed in; what they observed is compared at the end. */
function store(mode: 'signed out' | 'signed in'): void {
  const box = sandbox()
  const gitConfig = join(box.work, 'git.config')
  Object.assign(box.env, { GIT_CONFIG_GLOBAL: gitConfig, GIT_CONFIG_NOSYSTEM: '1' })
  const seen: Record<string, unknown> = (observed[mode] = {})
  const indexUrl = (): string => `${index.url}/index.json`
  const settle = (value: unknown): unknown => JSON.parse(JSON.stringify(value).replaceAll(index.url, '<index>').replaceAll(dead, '<dead>').replaceAll(commit, '<commit>').replace(/"fetchedAt":\d+/g, '"fetchedAt":0'))
  const setIndexes = (...urls: string[]): ReturnType<typeof agency> => agency(box, 'settings.update', 'plugin-market', '--patch', JSON.stringify({ indexes: urls }))
  const profileFiles = (): string => ['package.json', 'pnpm-lock.yaml'].map((name) => {
    const path = join(box.agencyHome, 'profiles', 'default', name)
    return existsSync(path) ? readFileSync(path, 'utf8') : ''
  }).join('\n---\n')

  describe(`line 9, ${mode}: the store lists an index and installs from it, and refuses a package that is not the one expected`, () => {
    let core: Core
    let svc: FakeService | undefined
    beforeAll(async () => {
      writeFileSync(gitConfig, insteadOf(repository, origin))
      if (mode === 'signed in') {
        svc = await fakeService()
        mkdirSync(box.agencyHome, { recursive: true })
        writeFileSync(join(box.agencyHome, SETTINGS_FILE), JSON.stringify({ serviceUrl: svc.url }))
      }
      core = await startCore(box)
    })
    afterAll(async () => {
      await stopCore(core, 'SIGKILL')
      await svc?.close()
      box.destroy()
    })

    if (mode === 'signed in') {
      it('the account is signed in first: login succeeds and status names the device', async () => {
        expect(await signIn(box, svc!)).toBe(0)
        expect((await agency(box, 'status')).status).toBe(0)
      })
    } else {
      it('the account is signed out: status says Logged out.', async () => {
        expect(await agency(box, 'status')).toMatchObject({ stdout: 'Logged out.\n', status: 1 })
      })
    }

    it('no index is configured at first: the list is empty, as dsh ships it', async () => {
      const { json, result } = await ask(box, 'plugin_market.list_indexes')
      expect(result.status).toBe(0)
      expect(json).toEqual([])
    })

    it('the index URL is set through the settings verb on the store row while the core runs, and the index is listed', async () => {
      const set = await setIndexes(indexUrl())
      expect([set.status, set.stderr]).toEqual([0, ''])
      const { json, result } = await ask(box, 'plugin_market.list_indexes')
      expect(result.status).toBe(0)
      expect(json).toEqual([{ url: indexUrl() }])
      expect(alive(core.pid)).toBe(true)
    })

    it('the index\'s plugins are listed, in the index\'s order', async () => {
      const { json, result } = await ask(box, 'plugin_market.list_plugins', indexUrl())
      expect(result.status).toBe(0)
      const page = json as { title: string; total: number; entries: { name: string }[] }
      expect(page.title).toBe('Stand-in index')
      expect(page.entries.map(entry => entry.name)).toEqual(['chain-addon', 'chain-lookalike'])
      expect(page.total).toBe(2)
      seen.plugins = settle(json)
      const read = await ask(box, 'plugin_market.list_indexes')
      expect(read.json).toEqual([{ url: indexUrl(), title: 'Stand-in index', description: 'An index served on loopback for tests.' }])
    })

    let target: { spec: string; registry?: string }
    it('a plugin\'s versions are listed with their install targets', async () => {
      const { json, result } = await ask(box, 'plugin_market.list_versions', indexUrl(), 'chain-addon')
      expect(result.status).toBe(0)
      const listed = json as Listed
      expect(listed.name).toBe('chain-addon')
      expect(listed.versions.map(version => version.version)).toEqual(['1.0.0'])
      target = listed.versions[0]!.install
      expect(target).toEqual({ spec: `git+${origin}.git#${commit}` })
      seen.versions = settle(json)
      expect((await agency(box, 'plugin_market.list_versions', indexUrl(), 'nothing')).status).toBe(1)
    })

    it('the entry whose name and version the source does not deliver is refused with the unexpected-package failure, and the profile is as it was', async () => {
      const lookalike = (await ask(box, 'plugin_market.list_versions', indexUrl(), 'chain-lookalike')).json as Listed
      expect(lookalike.versions[0]!.install).toEqual(target)
      const rowsBefore = [...(await tree(box)).keys()]
      const bundlesBefore = (await agency(box, 'list_bundles')).stdout
      const filesBefore = profileFiles()
      expect(filesBefore).toContain('"name"')
      const { json, result } = await ask(box, 'install_bundle', target.spec, '--expected', JSON.stringify({ name: 'chain-lookalike', version: '2.0.0' }))
      expect(result.status).toBe(1)
      expect(json).toMatchObject({ changed: false, application: 'failed', error: { code: 'unexpected-package' } })
      expect(JSON.stringify(json)).toContain('chain-addon@1.0.0 is installed where chain-lookalike@2.0.0 was expected')
      // The rest of the result (the log's path, pnpm's own timing) differs per run: what is compared is the verdict and its line.
      const refused = json as { changed: boolean; application: string; stage: string; error: unknown; packageResult: { output: string } }
      seen.refusal = settle({ changed: refused.changed, application: refused.application, stage: refused.stage, error: refused.error, rejected: /agency: installation rejected: .*/.exec(refused.packageResult.output)?.[0] })
      expect([...(await tree(box)).keys()]).toEqual(rowsBefore)
      expect((await agency(box, 'list_bundles')).stdout).toBe(bundlesBefore)
      expect(profileFiles()).toBe(filesBefore)
      expect(await verb(box, 'chain.addon')).toBeUndefined()
    })

    it('installing the listed target with the expected name and version loads the plugin without a restart', async () => {
      const args = [target.spec, ...target.registry === undefined ? [] : ['--registry', target.registry], '--expected', JSON.stringify({ name: 'chain-addon', version: '1.0.0' })]
      const { json, result } = await ask(box, 'install_bundle', ...args)
      expect(result.status).toBe(0)
      expect(json).toMatchObject({ bundle: 'chain-addon', version: '1.0.0', changed: true, application: 'applied' })
      expect(await verb(box, 'chain.addon')).toEqual({ version: '1.0.0' })
      expect((await tree(box)).get('include:chain-addon')).toMatchObject({ enabled: 'true', fiberPhase: 'active' })
      expect(alive(core.pid)).toBe(true)
      expect(core.child.exitCode).toBeNull()
    })

    it('an unreachable index is reported per index, and nothing else breaks', async () => {
      const deadUrl = `${dead}/index.json`
      expect((await setIndexes(indexUrl(), deadUrl)).status).toBe(0)
      const refused = await agency(box, 'plugin_market.list_plugins', deadUrl)
      expect(refused.status).toBe(1)
      expect(refused.stderr).toMatch(/^agency: /)
      seen.dead = refused.stderr.replaceAll(dead, '<dead>')
      expect((await ask(box, 'plugin_market.list_plugins', indexUrl())).result.status).toBe(0)
      const { json } = await ask(box, 'plugin_market.list_indexes')
      const rows = json as { url: string; title?: string; error?: string }[]
      expect(rows.map(row => row.url)).toEqual([indexUrl(), deadUrl])
      expect(rows[0]!.error).toBeUndefined()
      expect(rows[0]!.title).toBe('Stand-in index')
      expect(typeof rows[1]!.error).toBe('string')
      seen.indexes = settle(json)
      expect((await agency(box, 'tree')).status).toBe(0)
      expect(await verb(box, 'chain.addon')).toEqual({ version: '1.0.0' })
      expect(alive(core.pid)).toBe(true)
    })

    it('the store sent the index server no credential, and the account service no request about the store', async () => {
      for (const headers of index.headers) {
        expect(headers.authorization).toBeUndefined()
        expect(headers.cookie).toBeUndefined()
      }
      if (svc !== undefined) {
        expect(svc.log.map(entry => entry.path).join('\n')).not.toMatch(/index|store|market|plugin/i)
        expect((await agency(box, 'status')).status).toBe(0)
      }
    })
  })
}

describe('line 9: the store client against a local stand-in index', () => {
  beforeAll(async () => {
    // One repository and one index for both runs, so that what they list is the same commit.
    holder = sandbox()
    repository = join(holder.work, 'repository')
    commit = commitFixture(repository, join(fixtures, 'git-addon'), holder.env)
    index = await serveIndex({
      '/index.json': indexDocument([listing('chain-addon', '1.0.0', origin, commit), listing('chain-lookalike', '2.0.0', origin, commit)]),
    })
    dead = `http://127.0.0.1:${String(await closedPort())}`
  })
  afterAll(async () => {
    await index?.close()
    holder?.destroy()
  })

  store('signed out')
  store('signed in')

  it('signed out and signed in saw the same: every answer the cases kept is identical', () => {
    expect(Object.keys(observed['signed in']!).sort()).toEqual(['dead', 'indexes', 'plugins', 'refusal', 'versions'])
    expect(observed['signed in']).toEqual(observed['signed out'])
  })
})
