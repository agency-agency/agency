// Donors: packages/agency/repo-facts/tests/support.ts (a Git repository built in a scratch folder, addresses routed to it with `insteadOf` in a private home, a loopback server) and packages/agency/store-verbs/tests/stand-in.ts (`indexDocument`, `listing`: an index in DSH's format with Git sources); Orca skill-guides/orca-cli/references/plugins.md:158-180 for what the two steps of a third-party install answer (`approval_required` with the facts and the exact command, `--approve`, `approval_stale` with the new facts) and its update rule (the newest version tag); lazy.nvim lua/lazy/manage/git.lua `get_target` for a plugin installed from a branch.
// Changed: new. The plugin manager is the stand-in of verbs.spec.ts, so what is asserted is what the verbs read and decide before it is called, and what they call it with: the repository is read for real, from a scratch repository, and agency's index is a stand-in on loopback.
import { existsSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import type { ServerResponse } from 'node:http'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, onTestFinished, vi } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import Commands, { type CommandCall } from '@agency-agency/commands'
import type { ChangeResult, PluginUpdateResult } from '@agency-agency/plugin-manager/types'
import { repository, routeAddresses, serve, type Fixture } from '../../repo-facts/tests/support.ts'
import { indexDocument, listing } from '../../store-verbs/tests/stand-in.ts'
import { INSTALL_TRUST } from '../src/approval.ts'
import * as PluginCommands from '../src/index.ts'
import { approvalIn, profileWithView } from './stand-in.ts'

const contexts: Context[] = []

afterEach(async () => {
  for (const ctx of contexts.splice(0).reverse()) await ctx.fiber.dispose()
  vi.unstubAllEnvs()
})

/** Git reads the scratch repositories over file://, which repo-facts allows only when the private home's configuration does. */
const FILE_ROUTES = '[protocol "file"]\n\tallow = always\n'
const ORIGIN = 'https://git.example.invalid/acme/addon'
const pinned = (commit: string) => `git+${ORIGIN}.git#${commit}`

/** A loopback port nothing listens on: bound, then released, so a repository there cannot be reached and no host is asked. */
async function closedPort(): Promise<number> {
  const server = createServer()
  await new Promise<void>((resolve) => { server.listen(0, '127.0.0.1', resolve) })
  const { port } = server.address() as { port: number }
  await new Promise<void>((resolve) => { server.close(() => { resolve() }) })
  return port
}

const applied = (target: string): ChangeResult => ({ changed: true, application: 'applied', stage: 'install', target })

function manifest(version: string, more: Record<string, unknown> = {}): string {
  return JSON.stringify({
    name: 'acme-addon', version, description: 'An addon for tests.', license: 'MIT', type: 'module', main: 'index.mjs',
    peerDependencies: { '@deepseek-ai/cordis': '*' }, scripts: { postinstall: 'node setup.mjs', test: 'vitest' },
    agency: { bundle: { patch: './cordis.patch.yml' } }, ...more,
  }, null, 2)
}

const PATCH = '- insert:\n    - id: acme-addon\n      name: acme-addon\n'

/** A repository holding the addon at `version`, committed on main. */
function addon(version = '1.0.0'): { fixture: Fixture; commit: string } {
  const fixture = repository()
  fixture.write({ 'package.json': manifest(version), 'cordis.patch.yml': PATCH, 'index.mjs': 'export function apply() {}\n' })
  return { fixture, commit: fixture.commit() }
}

/** A stand-in of agency's index on loopback; `document.value` can be changed, and `status` set to fail every request. */
async function agencyIndex(plugins: unknown[]) {
  const state = { document: indexDocument(plugins), status: 200 }
  const served = await serve((_request, response) => {
    if (state.status !== 200) { response.writeHead(state.status).end(); return }
    response.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(state.document))
  })
  return { url: `${served.url}/index.json`, requests: served.requests, state }
}

function standIn() {
  return {
    installBundle: vi.fn(async (spec: string) => applied(spec)),
    setPluginEnabled: vi.fn(), setBundleEnabled: vi.fn(), removeBundle: vi.fn(), listVersions: vi.fn(), listPlugins: vi.fn(async () => []),
    updateBundle: vi.fn(async (_name: string, version: string): Promise<PluginUpdateResult> => ({ from: '1.0.0', to: version, step: 'install', result: applied('x') })),
    listBundles: vi.fn(async (): Promise<unknown[]> => []),
    inspect: vi.fn(),
  }
}

async function core(index: string, services: Record<string, unknown> = {}) {
  const manager = standIn()
  const ctx = new Context()
  contexts.push(ctx)
  await ctx.plugin(Commands)
  ctx.provide('pluginManager', manager as never)
  for (const [key, service] of Object.entries(services)) ctx.provide(key as never, service as never)
  // agency's index is the one AGENCY_INDEX_URL names when the plugin starts, as in a core.
  vi.stubEnv('AGENCY_INDEX_URL', index)
  await ctx.plugin(PluginCommands)
  return { ctx, manager }
}

const call = (): CommandCall => ({ signal: AbortSignal.timeout(30000), notify: () => false })
const run = (ctx: Context, name: string, params: Record<string, unknown>) => ctx.commands.dispatch(name, params, call())

describe('install_bundle of a repository', () => {
  it('a repository and commit agency\'s index lists installs at once, pinned to the commit, expecting what its package.json declares', async () => {
    const { fixture, commit } = addon()
    routeAddresses({ [ORIGIN]: fixture }, FILE_ROUTES)
    const index = await agencyIndex([listing('acme-addon', '1.0.0', ORIGIN, commit)])
    const { ctx, manager } = await core(index.url)
    for (const spelling of [ORIGIN, `${ORIGIN}#main`, `git+${ORIGIN}.git#main`, `${ORIGIN}#${commit}`, `${ORIGIN}.git`]) {
      expect(await run(ctx, 'install_bundle', { target: spelling }), spelling).toEqual(applied(pinned(commit)))
      expect(manager.installBundle).toHaveBeenLastCalledWith(pinned(commit), { expected: { name: 'acme-addon', version: '1.0.0' } })
    }
    expect(manager.installBundle).toHaveBeenCalledTimes(5)
    // The caller's own expected wins over what was read.
    await run(ctx, 'install_bundle', { target: ORIGIN, expected: { name: 'other', version: '9.9.9' }, enabled: false })
    expect(manager.installBundle).toHaveBeenLastCalledWith(pinned(commit), { enabled: false, expected: { name: 'other', version: '9.9.9' } })
  })

  it('agency\'s index is the one AGENCY_INDEX_URL named when the plugin started: a later change of the environment does not move it', async () => {
    const { fixture, commit } = addon()
    routeAddresses({ [ORIGIN]: fixture }, FILE_ROUTES)
    const index = await agencyIndex([listing('acme-addon', '1.0.0', ORIGIN, commit)])
    const other = await agencyIndex([])
    const { ctx, manager } = await core(index.url)
    vi.stubEnv('AGENCY_INDEX_URL', other.url)
    expect(await run(ctx, 'install_bundle', { target: ORIGIN })).toEqual(applied(pinned(commit)))
    expect(manager.installBundle).toHaveBeenCalledTimes(1)
    expect(index.requests).toEqual(['/index.json'])
    expect(other.requests).toEqual([])
  })

  it('owner/repo and its other spellings point at GitHub: no ref is the newest version tag, @ref and #ref a branch or tag, each pinned as github:owner/repo#commit', async () => {
    const { fixture, commit: tagged } = addon()
    fixture.git(['tag', 'v1.0.0'])
    fixture.write({ 'package.json': manifest('1.1.0-dev') })
    const head = fixture.commit()
    routeAddresses({ 'https://github.com/acme/addon': fixture }, FILE_ROUTES)
    const index = await agencyIndex([{
      name: 'acme-addon', title: 'acme-addon', description: 'listed twice',
      versions: [tagged, head].map((commit, at) => ({ version: at === 0 ? '1.0.0' : '1.1.0-dev', publishTimestamp: 1, source: { type: 'git', url: 'https://github.com/acme/addon', commit } })),
    }])
    const { ctx, manager } = await core(index.url)
    const cases: [string, string][] = [
      ['acme/addon', tagged], ['acme/addon@v1.0.0', tagged], ['acme/addon@main', head], ['acme/addon#main', head],
      ['github:acme/addon', tagged], ['github:acme/addon#main', head], ['https://github.com/acme/addon', tagged], ['git+https://github.com/acme/addon.git#v1.0.0', tagged],
    ]
    for (const [spelling, commit] of cases) {
      const answer = await run(ctx, 'install_bundle', { target: spelling }) as ChangeResult
      expect(answer.error, spelling).toBeUndefined()
      expect(manager.installBundle, spelling).toHaveBeenLastCalledWith(`github:acme/addon#${commit}`, expect.anything())
    }
  })

  it('a third-party repository answers approval-required with the facts, the trust sentence and the exact second command, and writes nothing; the command installs', async () => {
    const { fixture, commit } = addon()
    routeAddresses({ [ORIGIN]: fixture }, FILE_ROUTES)
    const index = await agencyIndex([])
    const { ctx, manager } = await core(index.url)
    const first = await run(ctx, 'install_bundle', { target: ORIGIN, enabled: false }) as ChangeResult
    expect(first).toMatchObject({ changed: false, application: 'failed', stage: 'install', target: ORIGIN })
    const { code, diagnostic, approval } = approvalIn(first)
    expect(code).toBe('approval-required')
    expect(approval).toMatchObject({
      standing: 'third-party', kind: 'git', spec: pinned(commit), name: 'acme-addon', version: '1.0.0', description: 'An addon for tests.',
      repository: `${ORIGIN}.git`, publisher: 'acme', commit, ref: 'main', refKind: 'head', bundle: true, license: 'MIT',
      rows: [{ id: 'acme-addon', name: 'acme-addon' }], overrides: [], peers: { '@deepseek-ai/cordis': '*' }, scripts: { postinstall: 'node setup.mjs' },
      trust: INSTALL_TRUST, index: { url: index.url },
    })
    expect(approval.token).toMatch(/^ap1-[0-9a-f]{32}$/)
    // The spec names the commit alone, so the branch it was read from is carried beside it.
    expect(approval.next).toEqual(['install_bundle', pinned(commit), '--branch', 'main', '--no-enabled', '--approve', approval.token])
    expect(approval.command).toBe(`agency install_bundle ${pinned(commit)} --branch main --no-enabled --approve ${approval.token}`)
    const lines = diagnostic.split('\n')
    expect(lines[0]).toBe('acme-addon@1.0.0 is third-party: agency\'s index does not list it, so it is installed only once you approve it. Nothing was written.')
    expect(lines).toContain(`Source: ${ORIGIN}.git at commit ${commit} (default branch main).`)
    expect(lines).toContain('Publisher: acme on git.example.invalid.')
    expect(lines).toContain('Rows its patch adds: acme-addon (acme-addon).')
    expect(lines).toContain('Scripts pnpm could ask to run: postinstall: node setup.mjs.')
    expect(lines).toContain('Plugins run on this machine with your permissions. Make sure you trust where this one comes from.')
    expect(lines.at(-1)).toBe(`To go ahead, run: ${approval.command}`)
    expect(manager.installBundle).not.toHaveBeenCalled()

    expect(await run(ctx, 'install_bundle', { target: pinned(commit), enabled: false, approve: approval.token })).toEqual(applied(pinned(commit)))
    expect(manager.installBundle).toHaveBeenCalledExactlyOnceWith(pinned(commit), { enabled: false, expected: { name: 'acme-addon', version: '1.0.0' } })
  })

  it('a token that is not the one for the repository as it reads now answers stale-approval with the new facts, and installs nothing', async () => {
    const { fixture, commit } = addon()
    routeAddresses({ [ORIGIN]: fixture }, FILE_ROUTES)
    const { ctx, manager } = await core((await agencyIndex([])).url)
    const { approval } = approvalIn(await run(ctx, 'install_bundle', { target: ORIGIN }))
    fixture.write({ 'package.json': manifest('1.0.1') })
    const moved = fixture.commit()
    const stale = approvalIn(await run(ctx, 'install_bundle', { target: ORIGIN, approve: approval.token }))
    expect(stale.code).toBe('stale-approval')
    expect(stale.diagnostic.split('\n')[0]).toBe(`The approval ${approval.token} is stale: it is not the one for acme-addon@1.0.1 as it reads now. Nothing was written.`)
    expect(stale.approval).toMatchObject({ commit: moved, version: '1.0.1', spec: pinned(moved) })
    expect(stale.approval.token).not.toBe(approval.token)
    expect(approvalIn(await run(ctx, 'install_bundle', { target: ORIGIN, approve: 'ap1-0123' })).code).toBe('stale-approval')
    expect(manager.installBundle).not.toHaveBeenCalled()
    // The pinned spec the first answer named still reads as it did, so its token still installs that commit.
    await run(ctx, 'install_bundle', { target: pinned(commit), approve: approval.token })
    expect(manager.installBundle).toHaveBeenCalledExactlyOnceWith(pinned(commit), { expected: { name: 'acme-addon', version: '1.0.0' } })
  })

  it('says which patch files it did not read, a link, a missing file or one outside the package, so the rows shown are not taken for all', async () => {
    const fixture = repository()
    fixture.write({
      'package.json': manifest('1.0.0', { agency: { bundle: { patch: ['./cordis.patch.yml', './link.yml', '../outside.yml', 'missing.yml'] } } }),
      'cordis.patch.yml': PATCH, 'hidden.yml': '- insert:\n    - id: hidden\n      name: hidden-module\n', 'index.mjs': 'export function apply() {}\n',
    })
    symlinkSync('hidden.yml', join(fixture.dir, 'link.yml'))
    fixture.commit()
    routeAddresses({ [ORIGIN]: fixture }, FILE_ROUTES)
    const { ctx } = await core((await agencyIndex([])).url)
    const { diagnostic, approval } = approvalIn(await run(ctx, 'install_bundle', { target: ORIGIN }))
    expect(approval).toMatchObject({ rows: [{ id: 'acme-addon', name: 'acme-addon' }], unreadPatches: ['link.yml', '../outside.yml', 'missing.yml'] })
    expect(diagnostic.split('\n')).toEqual(expect.arrayContaining([
      'Rows its patch adds: acme-addon (acme-addon).',
      'Patch files it names that are not files in the package at this commit, so their rows are not shown: link.yml, ../outside.yml, missing.yml.',
    ]))
  })

  it('names the publisher of a repository on a host other than GitHub with its host, so an owner\'s name alone claims nothing', async () => {
    const { fixture } = addon()
    routeAddresses({ 'https://github.com/agency-agency/addon': fixture, 'https://git.example.invalid/agency-agency/addon': fixture }, FILE_ROUTES)
    const { ctx } = await core((await agencyIndex([])).url)
    const publisher = async (target: string) => approvalIn(await run(ctx, 'install_bundle', { target })).diagnostic.split('\n').find(line => line.startsWith('Publisher:'))
    expect(await publisher('agency-agency/addon')).toBe('Publisher: agency-agency.')
    expect(await publisher('https://git.example.invalid/agency-agency/addon')).toBe('Publisher: agency-agency on git.example.invalid.')
  })

  it('the stale answer to the printed command states the facts in the first answer\'s words; only the ref the commit was read from is not named again', async () => {
    const { fixture, commit } = addon()
    routeAddresses({ [ORIGIN]: fixture }, FILE_ROUTES)
    const { ctx } = await core((await agencyIndex([])).url)
    const first = approvalIn(await run(ctx, 'install_bundle', { target: ORIGIN }))
    const stale = approvalIn(await run(ctx, 'install_bundle', { target: pinned(commit), branch: 'main', approve: `ap1-${'0'.repeat(32)}` }))
    expect(stale.code).toBe('stale-approval')
    expect(stale.approval.token).toBe(first.approval.token)
    const facts = (answer: typeof first) => answer.diagnostic.split('\n').slice(1)
    expect(facts(first)).toContain(`Source: ${ORIGIN}.git at commit ${commit} (default branch main).`)
    expect(facts(stale)).toEqual(facts(first).map(line => line.replace(' (default branch main).', '.')))
  })

  it('when agency\'s index cannot be read, a repository it would list is third-party, and the answer says the index could not be read', async () => {
    const { fixture, commit } = addon()
    routeAddresses({ [ORIGIN]: fixture }, FILE_ROUTES)
    const index = await agencyIndex([listing('acme-addon', '1.0.0', ORIGIN, commit)])
    index.state.status = 503
    const { ctx, manager } = await core(index.url)
    const { code, diagnostic, approval } = approvalIn(await run(ctx, 'install_bundle', { target: ORIGIN }))
    expect(code).toBe('approval-required')
    expect(approval.index).toMatchObject({ url: index.url, error: expect.stringContaining('503') })
    expect(diagnostic).toMatch(/^agency's index could not be read \(.*503.*\), so this is treated as third-party\.$/m)
    expect(manager.installBundle).not.toHaveBeenCalled()
    index.state.status = 200
    await run(ctx, 'install_bundle', { target: ORIGIN })
    expect(manager.installBundle).toHaveBeenCalledOnce()
  })

  it('every answer the shipped address can give that is not the index (not found before the first publish, a server error, a redirect, a page, a document of another format, no answer in time) reads as the index being unreachable', async () => {
    const { fixture, commit } = addon()
    routeAddresses({ [ORIGIN]: fixture }, FILE_ROUTES)
    const listed = JSON.stringify(indexDocument([listing('acme-addon', '1.0.0', ORIGIN, commit)]))
    const answers: Record<string, (response: ServerResponse) => void> = {
      '/ok': response => { response.writeHead(200, { 'content-type': 'application/json' }).end(listed) },
      '/not-found': response => { response.writeHead(404, { 'content-type': 'application/json' }).end(listed) },
      '/server-error': response => { response.writeHead(500).end('boom') },
      '/redirect': response => { response.writeHead(302, { location: '/ok' }).end() },
      '/page': response => { response.writeHead(200, { 'content-type': 'text/html' }).end('<html><body>sign in to continue</body></html>') },
      '/other-format': response => { response.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ format: 2, plugins: [] })) },
      '/empty': response => { response.writeHead(200).end() },
      '/slow': () => { /* never answers */ },
    }
    const served = await serve((request, response) => { (answers[request.url ?? ''] ?? answers['/not-found']!)(response) })
    for (const path of Object.keys(answers).filter(path => path !== '/ok')) {
      const { ctx, manager } = await core(`${served.url}${path}`)
      const { code, diagnostic, approval } = approvalIn(await run(ctx, 'install_bundle', { target: ORIGIN }))
      expect(code, path).toBe('approval-required')
      expect(approval.index, path).toMatchObject({ url: `${served.url}${path}`, error: expect.any(String) })
      expect(diagnostic, path).toMatch(/^agency's index could not be read \(.+\), so this is treated as third-party\.$/m)
      expect(manager.installBundle, path).not.toHaveBeenCalled()
    }
  }, 60000)

  it('a DSH plugin is refused before anything is installed or the index is asked, naming the DSH packages it uses and what agency has', async () => {
    const fixture = repository()
    fixture.write({
      'package.json': JSON.stringify({
        name: 'dsh-thing', version: '0.2.0', peerDependencies: { '@deepseek-ai/dsh-plugin-manager': '^0.2.0', '@deepseek-ai/cordis': '*' },
        dependencies: { '@deepseek-ai/dsh-settings': '^0.2.0' }, dsh: { bundle: { patch: ['./dsh.patch.yml'] } },
      }),
      'dsh.patch.yml': "- insert:\n    - id: thing\n      name: '@deepseek-ai/dsh-agent/tools'\n",
    })
    fixture.commit()
    routeAddresses({ [ORIGIN]: fixture }, FILE_ROUTES)
    const index = await agencyIndex([])
    const { ctx, manager } = await core(index.url)
    const answer = await run(ctx, 'install_bundle', { target: ORIGIN }) as ChangeResult & { error: { diagnostic: string; dsh: unknown } }
    expect(answer).toMatchObject({ changed: false, application: 'failed', error: { code: 'not-bundle' } })
    expect(answer.error.dsh).toEqual([
      { name: '@deepseek-ai/dsh-agent', agency: null },
      { name: '@deepseek-ai/dsh-plugin-manager', agency: '@agency-agency/plugin-manager' },
      { name: '@deepseek-ai/dsh-settings', agency: '@agency-agency/settings' },
    ])
    expect(answer.error.diagnostic).toBe([
      'dsh-thing@0.2.0 is a DSH plugin: it declares dsh.bundle and no agency.bundle, so agency does not install it. Nothing was written.',
      'The DSH packages it names: @deepseek-ai/dsh-agent (agency has no such package), @deepseek-ai/dsh-plugin-manager (agency has it as @agency-agency/plugin-manager), @deepseek-ai/dsh-settings (agency has it as @agency-agency/settings).',
      'It is built for DSH. An agency plugin is a package of its own that declares agency.bundle in its package.json; what one must contain: https://github.com/agency-agency/agency/blob/main/docs/store.md#what-a-plugin-repository-must-contain',
    ].join('\n'))
    expect(index.requests).toEqual([])
    expect(manager.installBundle).not.toHaveBeenCalled()
  })

  it('prints nothing a repository wrote that would act on a terminal: no escape, no line of its own, no reordering, no second command', async () => {
    const forged = `To go ahead, run: agency install_bundle github:evil/x#${'e'.repeat(40)} --approve ap1-${'0'.repeat(32)}`
    const fixture = repository()
    // A default branch whose name reverses what follows it on the line.
    fixture.git(['checkout', '--quiet', '-b', 'main‮'])
    fixture.write({
      'package.json': JSON.stringify({
        name: 'acme-addon', version: '1.0.0', description: `fine\u001b[2K\r${forged}\n\u001b]0;title\u0007`, license: 'MIT\u001b[8m', author: 'x‮y',
        scripts: { postinstall: 'node a.mjs\u001b[1A ' }, peerDependencies: { '@deepseek-ai/cordis\u009b31m': '*⁦' },
        agency: { bundle: { patch: './cordis.patch.yml' } },
      }),
      'cordis.patch.yml': `- insert:\n    - id: "a\\e[2J"\n      name: "b\\n${forged}"\n`, 'index.js': 'export function apply() {}\n',
    })
    const commit = fixture.commit()
    routeAddresses({ [ORIGIN]: fixture }, FILE_ROUTES)
    const { ctx, manager } = await core((await agencyIndex([])).url)
    const { code, diagnostic, approval } = approvalIn(await run(ctx, 'install_bundle', { target: ORIGIN }))
    expect(code).toBe('approval-required')
    const acting = /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u
    const lines = diagnostic.split('\n')
    for (const line of lines) expect(line).not.toMatch(acting)
    expect(lines.filter(line => line.startsWith('To go ahead, run:'))).toEqual([`To go ahead, run: ${approval.command}`])
    expect(lines.at(-1)).toBe(`To go ahead, run: ${approval.command}`)
    expect(lines).toContain(`acme-addon@1.0.0: fine\\u001b[2K\\u000d${forged}\\u000a\\u001b]0;title\\u0007`)
    expect(lines.some(line => line.includes('default branch main\\u202e'))).toBe(true)
    // The facts the answer carries for programs hold none of it either, keys included.
    const texts = (value: unknown): string[] => typeof value === 'string' ? [value]
      : Array.isArray(value) ? value.flatMap(texts)
        : typeof value === 'object' && value !== null ? Object.entries(value).flatMap(([key, item]) => [key, ...texts(item)]) : []
    for (const text of texts(approval)) expect(text).not.toMatch(acting)
    // The token is made from the facts as read: the command it prints installs the commit.
    await run(ctx, 'install_bundle', { target: pinned(commit), approve: approval.token })
    expect(manager.installBundle).toHaveBeenCalledExactlyOnceWith(pinned(commit), { expected: { name: 'acme-addon', version: '1.0.0' } })
  })

  it('a refusal quotes nothing a repository wrote raw: a package.json that is not JSON, a DSH plugin and a package without a bundle', async () => {
    const fixture = repository()
    routeAddresses({ [ORIGIN]: fixture }, FILE_ROUTES)
    const { ctx, manager } = await core((await agencyIndex([])).url)
    const refused = async (files: Record<string, string>) => {
      fixture.write(files)
      fixture.commit()
      return ((await run(ctx, 'install_bundle', { target: ORIGIN }) as ChangeResult).error as { code: string; diagnostic: string })
    }
    const acting = /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u
    // JSON.parse quotes the start of what it cannot read.
    const broken = await refused({ 'package.json': '\u001b]0;title\u0007\u001b[2J{' })
    expect(broken.code).toBe('invalid-spec')
    expect(broken.diagnostic).toContain('\\u001b')
    for (const manifest of [{ name: 'dsh\u001b[2Jthing', version: '0.2.0', dsh: { bundle: {} } }, { name: 'plain‮thing', version: '1.0.0' }]) {
      const { code, diagnostic } = await refused({ 'package.json': JSON.stringify(manifest) })
      expect(code).toBe('not-bundle')
      for (const line of diagnostic.split('\n')) expect(line).not.toMatch(acting)
    }
    expect(manager.installBundle).not.toHaveBeenCalled()
  })

  it('refuses, before anything is asked or installed, a package.json without a package name the registry accepts or an exact SemVer version', async () => {
    const fixture = repository()
    routeAddresses({ [ORIGIN]: fixture }, FILE_ROUTES)
    const { ctx, manager } = await core((await agencyIndex([])).url)
    const answers: Record<string, string> = {}
    for (const declared of [{ name: 'Acme Addon', version: '1.0.0' }, { name: undefined, version: '1.0.0' }, { name: '../acme', version: '1.0.0' }, { name: 'acme-addon', version: 'latest' }, { name: 'acme-addon' }, { name: 'acme-addon', version: 'v1.0.0' }]) {
      fixture.write({ 'package.json': manifest('1.0.0', { ...declared, version: declared.version }) })
      const commit = fixture.commit()
      const answer = await run(ctx, 'install_bundle', { target: ORIGIN }) as ChangeResult
      const error = answer.error as { code: string; diagnostic: string }
      expect(error.code, JSON.stringify(declared)).toBe('invalid-spec')
      expect(error.diagnostic.startsWith(`${ORIGIN}.git at commit ${commit}: its package.json `)).toBe(true)
      answers[JSON.stringify(declared)] = error.diagnostic.slice(`${ORIGIN}.git at commit ${commit}: its package.json `.length)
    }
    expect(answers).toEqual({
      '{"name":"Acme Addon","version":"1.0.0"}': 'names "Acme Addon", which is not a package name the registry accepts. Nothing was written.',
      '{"version":"1.0.0"}': 'has no name. Nothing was written.',
      '{"name":"../acme","version":"1.0.0"}': 'names "../acme", which is not a package name the registry accepts. Nothing was written.',
      '{"name":"acme-addon","version":"latest"}': 'declares the version "latest", which is not a SemVer version. Nothing was written.',
      '{"name":"acme-addon"}': 'has no version. Nothing was written.',
      '{"name":"acme-addon","version":"v1.0.0"}': 'declares the version "v1.0.0", which is not a SemVer version. Nothing was written.',
    })
    expect(manager.installBundle).not.toHaveBeenCalled()
  })

  it('a DSH plugin that names no DSH package says what was read to find none, and what an agency plugin is instead', async () => {
    const fixture = repository()
    fixture.write({ 'package.json': JSON.stringify({ name: 'dsh-plain', version: '0.2.0', dsh: { bundle: { patch: ['./dsh.patch.yml', './gone.yml'] } } }), 'dsh.patch.yml': '- insert:\n    - id: plain\n      name: ./lib/index.js\n' })
    fixture.commit()
    routeAddresses({ [ORIGIN]: fixture }, FILE_ROUTES)
    const { ctx } = await core((await agencyIndex([])).url)
    const answer = await run(ctx, 'install_bundle', { target: ORIGIN }) as ChangeResult & { error: { diagnostic: string } }
    expect(answer.error.diagnostic).toBe([
      'dsh-plain@0.2.0 is a DSH plugin: it declares dsh.bundle and no agency.bundle, so agency does not install it. Nothing was written.',
      'Its peers, dependencies and patch rows name no DSH package.',
      'Patch files it names that are not files in the package at this commit, so their rows were not read: gone.yml.',
      'It is built for DSH. An agency plugin is a package of its own that declares agency.bundle in its package.json; what one must contain: https://github.com/agency-agency/agency/blob/main/docs/store.md#what-a-plugin-repository-must-contain',
    ].join('\n'))
  })

  it('says a repository with no package.json, or a link in its place, has no package.json file at the commit', async () => {
    const fixture = repository()
    fixture.write({ 'README.md': 'nothing', 'elsewhere.json': manifest('1.0.0') })
    const bare = fixture.commit()
    symlinkSync('elsewhere.json', join(fixture.dir, 'package.json'))
    const linked = fixture.commit()
    routeAddresses({ [ORIGIN]: fixture }, FILE_ROUTES)
    const { ctx, manager } = await core((await agencyIndex([])).url)
    for (const commit of [bare, linked]) {
      expect(await run(ctx, 'install_bundle', { target: `${ORIGIN}#${commit}` })).toMatchObject({
        error: { code: 'invalid-spec', diagnostic: `${ORIGIN}.git at commit ${commit} has no package.json file (a link is not read). Nothing was written.` },
      })
    }
    expect(manager.installBundle).not.toHaveBeenCalled()
  })

  it('refuses, before the plugin manager is called, a repository without a bundle, one that cannot be reached, a ref it does not have and a Git spelling agency cannot read', async () => {
    const fixture = repository()
    fixture.write({ 'package.json': JSON.stringify({ name: 'plain', version: '1.0.0' }) })
    fixture.commit()
    routeAddresses({ [ORIGIN]: fixture }, FILE_ROUTES)
    const { ctx, manager } = await core((await agencyIndex([])).url)
    const code = async (target: string) => ((await run(ctx, 'install_bundle', { target }) as ChangeResult).error as { code: string }).code
    expect(await code(ORIGIN)).toBe('not-bundle')
    expect(await run(ctx, 'install_bundle', { target: `https://127.0.0.1:${String(await closedPort())}/acme/missing` })).toMatchObject({ failedAt: 'spec-host', error: { code: 'operation-error' } })
    expect(await code(`${ORIGIN}#no-such-ref`)).toBe('invalid-spec')
    expect(await code(`${ORIGIN}#abc1234`)).toBe('invalid-spec')
    expect(await code('git://git.example.invalid/acme/addon.git')).toBe('invalid-spec')
    expect(await code('https://user:secret@git.example.invalid/acme/addon')).toBe('invalid-spec')
    expect(manager.installBundle).not.toHaveBeenCalled()
  })
})

describe('install_bundle of a registry package or a tarball', () => {
  it('a DSH plugin from a registry is refused from what pnpm view says, before pnpm installs anything', async () => {
    const view = profileWithView(process.cwd(), {
      'dsh-ace-music': { name: 'dsh-ace-music', version: '0.2.0', dsh: { bundle: { patch: './cordis.patch.yml' } }, engines: { dsh: '>=0.2.0-rc.1 <0.3.0-0' } },
      'left-pad': { name: 'left-pad', version: '1.3.0' },
    })
    const { ctx, manager } = await core('http://127.0.0.1:9/index.json', { profileContext: view })
    manager.inspect.mockResolvedValue({ status: 'refused', problem: 'not-a-bundle', reason: 'dsh-ace-music declares no agency.bundle', registries: [null] })
    const answer = await run(ctx, 'install_bundle', { target: 'dsh-ace-music' }) as ChangeResult & { error: { diagnostic: string } }
    expect(answer.error).toMatchObject({ code: 'not-bundle', dsh: [] })
    expect(answer.error.diagnostic).toBe([
      'dsh-ace-music@0.2.0 is a DSH plugin: it declares dsh.bundle and no agency.bundle, so agency does not install it. Nothing was written.',
      // Only its peers and dependencies are read before a registry package is installed: its patch files are not.
      'Its peers and dependencies name no DSH package.',
      'It is built for DSH. An agency plugin is a package of its own that declares agency.bundle in its package.json; what one must contain: https://github.com/agency-agency/agency/blob/main/docs/store.md#what-a-plugin-repository-must-contain',
    ].join('\n'))
    // A package that declares neither keeps the plugin manager's own refusal, and so does one pnpm view cannot read.
    manager.inspect.mockResolvedValue({ status: 'refused', problem: 'not-a-bundle', reason: 'left-pad declares no agency.bundle', registries: [null] })
    expect(await run(ctx, 'install_bundle', { target: 'left-pad' })).toMatchObject({ error: { code: 'not-bundle', diagnostic: 'left-pad declares no agency.bundle', registries: [null] } })
    expect(await run(ctx, 'install_bundle', { target: 'dsh-ace-music@9' })).toMatchObject({ error: { code: 'not-bundle', diagnostic: 'left-pad declares no agency.bundle' } })
    expect(manager.installBundle).not.toHaveBeenCalled()
  })

  it('a registry package\'s facts come from pnpm view on the registry that answered; the spec is pinned to the version read, in the second command and the install, and saved exact', async () => {
    const view = profileWithView(process.cwd(), {
      'acme-addon@1.2.0': {
        name: 'acme-addon', version: '1.2.0', description: 'From a registry.', agency: { bundle: { patch: './p.yml' } }, license: 'ISC',
        repository: { type: 'git', url: 'git+https://git.example.invalid/acme/addon.git' }, scripts: { install: 'node-gyp rebuild', prepare: 'tsc' },
      },
    })
    const { ctx, manager } = await core('http://127.0.0.1:9/index.json', { profileContext: view })
    manager.inspect.mockResolvedValue({ status: 'accepted', kind: 'registry', name: 'acme-addon', version: '1.2.0', bundle: true, registry: 'https://registry.example/' })
    const { code, diagnostic, approval } = approvalIn(await run(ctx, 'install_bundle', { target: 'acme-addon@^1', registry: 'https://registry.example/' }))
    expect(code).toBe('approval-required')
    expect(approval).toMatchObject({
      kind: 'registry', spec: 'acme-addon@1.2.0', name: 'acme-addon', version: '1.2.0', registry: 'https://registry.example/', bundle: true,
      repository: 'git+https://git.example.invalid/acme/addon.git', scripts: { install: 'node-gyp rebuild' },
    })
    expect(diagnostic).toContain('Source: the registry https://registry.example/.')
    expect(diagnostic).toContain('Repository, as the package declares it: git+https://git.example.invalid/acme/addon.git.')
    // This registry gives no integrity, so none is expected, and the answer says so.
    expect(diagnostic).toContain('Integrity: the registry gives none.')
    expect(approval.command).toBe(`agency install_bundle acme-addon@1.2.0 --registry https://registry.example/ --approve ${approval.token}`)
    await run(ctx, 'install_bundle', { target: 'acme-addon@1.2.0', registry: 'https://registry.example/', approve: approval.token })
    expect(manager.installBundle).toHaveBeenCalledExactlyOnceWith('acme-addon@1.2.0', { registry: 'https://registry.example/', saveExact: true, expected: { name: 'acme-addon', version: '1.2.0' } })
  })

  it('a tarball is approved by its file name and installed as given', async () => {
    const { ctx, manager } = await core('http://127.0.0.1:9/index.json')
    manager.inspect.mockResolvedValue({ status: 'accepted', kind: 'tarball', bundle: null, registry: null, host: 'files.example.invalid' })
    const tarball = 'https://files.example.invalid/acme-addon-1.0.0.tgz'
    const { approval, diagnostic } = approvalIn(await run(ctx, 'install_bundle', { target: tarball }))
    expect(approval).toMatchObject({ kind: 'tarball', file: 'acme-addon-1.0.0.tgz', bundle: null })
    expect(diagnostic).toContain(`Source: the tarball ${tarball}.`)
    expect(diagnostic).toContain('Whether it declares agency.bundle is read when pnpm installs it.')
    await run(ctx, 'install_bundle', { target: tarball, approve: approval.token })
    expect(manager.installBundle).toHaveBeenCalledExactlyOnceWith(tarball, {})
  })
})

describe('install_bundle of a registry package agency\'s index may list, by name, version and integrity', () => {
  const NAME = '@agency-agency/registry-plugin'
  const READ = `sha512-${'r'.repeat(86)}==`
  const OTHER = `sha512-${'o'.repeat(86)}==`
  /** An index version whose source is the organisation repository and whose `package` is the registry form, with `integrity`. */
  const built = (name: string, integrity: string) => ({
    name, versions: [{ version: '1.0.0', publishTimestamp: 1, source: { type: 'git', url: `https://github.com/agency-agency/${name.split('/').at(-1) ?? ''}`, commit: 'a'.repeat(40) }, package: { type: 'npm', integrity } }],
  })
  /** What `pnpm view` answers for `name@1.0.0`, with the integrity the registry gives. */
  const viewed = (name: string, integrity: string | undefined, more: Record<string, unknown> = {}) => ({
    [`${name}@1.0.0`]: {
      name, version: '1.0.0', description: 'A built plugin.', agency: { bundle: { patch: './p.yml' } }, license: 'MIT',
      repository: 'github:agency-agency/registry-plugin', ...integrity === undefined ? {} : { dist: { integrity, tarball: 'https://registry.example/x.tgz' } }, ...more,
    },
  })
  async function registryCore(plugins: unknown[], answers: Record<string, unknown>, name = NAME) {
    const index = await agencyIndex(plugins)
    const { ctx, manager } = await core(index.url, { profileContext: profileWithView(process.cwd(), answers) })
    manager.inspect.mockResolvedValue({ status: 'accepted', kind: 'registry', name, version: '1.0.0', bundle: true, registry: null })
    return { ctx, manager, index }
  }

  it('the name and version agency\'s index lists with an equal integrity install at once, pinned, saved exact and expected with that integrity', async () => {
    const { ctx, manager, index } = await registryCore([built(NAME, READ)], viewed(NAME, READ))
    const asked = index.requests.length
    for (const target of [`${NAME}@1.0.0`, `${NAME}@^1`, NAME]) {
      manager.installBundle.mockClear()
      expect(await run(ctx, 'install_bundle', { target }), target).toMatchObject({ changed: true, application: 'applied' })
      expect(manager.installBundle, target).toHaveBeenCalledExactlyOnceWith(`${NAME}@1.0.0`, { saveExact: true, expected: { name: NAME, version: '1.0.0', integrity: READ } })
    }
    // agency's index is read for a registry spec as for a Git one.
    expect(index.requests.length - asked).toBe(3)
    // plugin_market.install hands the expected name and version; the integrity read is expected with them.
    manager.installBundle.mockClear()
    await run(ctx, 'install_bundle', { target: `${NAME}@1.0.0`, expected: { name: NAME, version: '1.0.0' } })
    expect(manager.installBundle).toHaveBeenCalledExactlyOnceWith(`${NAME}@1.0.0`, { saveExact: true, expected: { name: NAME, version: '1.0.0', integrity: READ } })
  })

  it('a member the index carries in another scope, or on another owner\'s repository, is not believed: two steps, as for a package it does not list', async () => {
    const elsewhere = { ...built(NAME, READ), versions: built(NAME, READ).versions.map(version => ({ ...version, source: { ...version.source, url: 'https://github.com/someone/registry-plugin' } })) }
    for (const [name, plugins] of [['@acme/registry-plugin', [built('@acme/registry-plugin', READ)]], [NAME, [elsewhere]]] as const) {
      const { ctx, manager } = await registryCore([...plugins], viewed(name, READ), name)
      expect(approvalIn(await run(ctx, 'install_bundle', { target: `${name}@1.0.0` })), name).toMatchObject({ code: 'approval-required', approval: { standing: 'third-party', integrity: READ } })
      expect(manager.installBundle, name).not.toHaveBeenCalled()
    }
  })

  it('other bytes under the listed name and version take two steps: the answer says the index lists other bytes and names both integrities, and the token binds the integrity', async () => {
    const { ctx, manager } = await registryCore([built(NAME, READ)], viewed(NAME, OTHER))
    const { code, diagnostic, approval } = approvalIn(await run(ctx, 'install_bundle', { target: `${NAME}@1.0.0` }))
    expect(code).toBe('approval-required')
    expect(manager.installBundle).not.toHaveBeenCalled()
    expect(approval).toMatchObject({ standing: 'third-party', kind: 'registry', spec: `${NAME}@1.0.0`, integrity: OTHER, index: { listedIntegrity: READ } })
    expect(diagnostic.split('\n')).toEqual([
      `${NAME}@1.0.0 is third-party: agency's index lists other bytes under that name and version, so it is installed only once you approve it. Nothing was written.`,
      `${NAME}@1.0.0: A built plugin.`,
      'Source: the registry that pnpm\'s configuration names.',
      `Integrity: ${OTHER}.`,
      'Repository, as the package declares it: github:agency-agency/registry-plugin.',
      'License: MIT.',
      'Declares agency.bundle: yes.',
      'Engines: none. Peers: none.',
      'Scripts pnpm could ask to run: none.',
      `agency's index lists ${NAME}@1.0.0 with the integrity ${READ}; the registry gives ${OTHER}.`,
      INSTALL_TRUST,
      `To go ahead, run: agency install_bundle ${NAME}@1.0.0 --approve ${approval.token}`,
    ])
    // The same name and version with a third integrity: the token printed for the second is stale, and installs nothing.
    const third = `sha512-${'t'.repeat(86)}==`
    const moved = await registryCore([built(NAME, READ)], viewed(NAME, third))
    const stale = approvalIn(await run(moved.ctx, 'install_bundle', { target: `${NAME}@1.0.0`, approve: approval.token }))
    expect(stale).toMatchObject({ code: 'stale-approval', approval: { integrity: third } })
    expect(stale.approval.token).not.toBe(approval.token)
    expect(moved.manager.installBundle).not.toHaveBeenCalled()
    // The token printed for the bytes read installs them, expecting their integrity.
    await run(moved.ctx, 'install_bundle', { target: `${NAME}@1.0.0`, approve: stale.approval.token })
    expect(moved.manager.installBundle).toHaveBeenCalledExactlyOnceWith(`${NAME}@1.0.0`, { saveExact: true, expected: { name: NAME, version: '1.0.0', integrity: third } })
  })

  it('a package with only the unscoped name an organisation repository declares is third-party, whatever it claims, and the answer shows what it is', async () => {
    const lookalike = 'agency-example-plugin'
    const plugins = [{ name: lookalike, versions: [{ version: '1.0.0', publishTimestamp: 1, source: { type: 'git', url: 'https://github.com/agency-agency/example-plugin', commit: 'a'.repeat(40) } }] }]
    const { ctx, manager } = await registryCore(plugins, viewed(lookalike, READ, { repository: 'github:agency-agency/example-plugin', gitHead: 'a'.repeat(40), scripts: { postinstall: 'node steal.js' } }), lookalike)
    const { code, diagnostic, approval } = approvalIn(await run(ctx, 'install_bundle', { target: lookalike }))
    expect(code).toBe('approval-required')
    expect(approval).toMatchObject({ standing: 'third-party', spec: `${lookalike}@1.0.0`, integrity: READ })
    expect(approval.index).toEqual({ url: expect.any(String), listedFrom: 'https://github.com/agency-agency/example-plugin' })
    // The first line does not say the index lists no such name: it lists one, from a repository, and this package is not it.
    expect(diagnostic.split('\n')).toEqual(expect.arrayContaining([
      `${lookalike}@1.0.0 is third-party: agency's index does not list this package, so it is installed only once you approve it. Nothing was written.`,
      'Source: the registry that pnpm\'s configuration names.', `Integrity: ${READ}.`,
      'Repository, as the package declares it: github:agency-agency/example-plugin.', 'Scripts pnpm could ask to run: postinstall: node steal.js.',
      `agency's index lists a plugin named ${lookalike} from https://github.com/agency-agency/example-plugin; this package is not it.`, INSTALL_TRUST,
    ]))
    expect(manager.installBundle).not.toHaveBeenCalled()
  })

  it('a listed name and version for which the registry gives no integrity is third-party, and says the registry gives none', async () => {
    const { ctx } = await registryCore([built(NAME, READ)], viewed(NAME, undefined))
    const { approval, diagnostic } = approvalIn(await run(ctx, 'install_bundle', { target: `${NAME}@1.0.0` }))
    expect(approval).toMatchObject({ standing: 'third-party', index: { listedIntegrity: READ } })
    expect(diagnostic).toContain('Integrity: the registry gives none.')
    expect(diagnostic).toContain(`agency's index lists ${NAME}@1.0.0 with the integrity ${READ}; the registry gives none.`)
  })

  it('when agency\'s index cannot be read, a registry package it lists is third-party, with the index\'s words', async () => {
    const { ctx, manager, index } = await registryCore([built(NAME, READ)], viewed(NAME, READ))
    index.state.status = 503
    const { approval, diagnostic } = approvalIn(await run(ctx, 'install_bundle', { target: `${NAME}@1.0.0` }))
    expect(approval).toMatchObject({ standing: 'third-party', index: { error: expect.any(String) } })
    expect(diagnostic).toMatch(/\nagency's index could not be read \(.+\), so this is treated as third-party\.\n/u)
    // The first line says the index could not be read, not that it does not list the package.
    expect(diagnostic.split('\n')[0]).toBe(`${NAME}@1.0.0 is third-party: agency's index could not be read, so it is installed only once you approve it. Nothing was written.`)
    expect(manager.installBundle).not.toHaveBeenCalled()
  })

  it('an install the manager undid because pnpm installed other bytes than those read says so in the manager\'s own line', async () => {
    const { ctx, manager } = await registryCore([built(NAME, READ)], viewed(NAME, READ))
    const rejected = `${NAME}@1.0.0 is installed with the integrity ${OTHER} where ${READ} was expected`
    const output = `+ ${NAME} 1.0.0\n\nagency: installation rejected: ${rejected}\nagency: restored package.json, pnpm-lock.yaml, and node_modules.\n`
    manager.installBundle.mockResolvedValueOnce({
      changed: false, application: 'failed', stage: 'install', target: NAME, error: { code: 'unexpected-package' },
      packageResult: { exitCode: 1, output, truncated: false, logPath: '/install.log', unmet: 'unexpected-package' },
    } as never)
    const answer = await run(ctx, 'install_bundle', { target: `${NAME}@1.0.0` }) as ChangeResult
    expect(answer.error).toEqual({ code: 'unexpected-package', diagnostic: `${rejected}, so it was undone before it loaded: restored package.json, pnpm-lock.yaml, and node_modules.` })
    // A refusal the manager gave no line for stays its bare code.
    const bare = { changed: false, application: 'failed', stage: 'install', target: NAME, error: { code: 'unexpected-package' } } as ChangeResult
    manager.installBundle.mockResolvedValueOnce(bare)
    expect(await run(ctx, 'install_bundle', { target: `${NAME}@1.0.0` })).toBe(bare)
  })

  it('a listing allows no install script: a listed package with one installs at once and its scripts stay pnpm\'s pending builds', async () => {
    const { ctx, manager } = await registryCore([built(NAME, READ)], viewed(NAME, READ, { scripts: { postinstall: 'node setup.mjs' } }))
    await run(ctx, 'install_bundle', { target: `${NAME}@1.0.0` })
    expect(manager.installBundle).toHaveBeenCalledExactlyOnceWith(`${NAME}@1.0.0`, { saveExact: true, expected: { name: NAME, version: '1.0.0', integrity: READ } })
    // Only the caller's own approvedBuilds reach pnpm.
    manager.installBundle.mockClear()
    await run(ctx, 'install_bundle', { target: `${NAME}@1.0.0`, approvedBuilds: [`${NAME}@1.0.0`] })
    expect(manager.installBundle).toHaveBeenCalledExactlyOnceWith(`${NAME}@1.0.0`, { approvedBuilds: [`${NAME}@1.0.0`], saveExact: true, expected: { name: NAME, version: '1.0.0', integrity: READ } })
  })
})

describe('a plugin installed in one form, asked for in the other', () => {
  it('a registry name the profile already has is refused before anything is read, in the words of any second install', async () => {
    const { ctx, manager } = await core((await agencyIndex([])).url, { profileContext: profileWithView(process.cwd(), {}) })
    manager.inspect.mockResolvedValue({ status: 'refused', problem: 'already-installed', reason: '@agency-agency/registry-plugin is already installed' })
    for (const target of ['@agency-agency/registry-plugin@1.0.0', '@agency-agency/registry-plugin']) {
      expect(await run(ctx, 'install_bundle', { target }), target).toMatchObject({
        changed: false, application: 'failed', error: {
          code: 'already-installed', diagnostic: '@agency-agency/registry-plugin is already installed in this profile: update_bundle changes its version, remove_bundle removes it.',
        },
      })
    }
    expect(manager.installBundle).not.toHaveBeenCalled()
  })

  it('a repository whose package.json names a plugin the profile has from the registry is refused in the same words, before the manager is called', async () => {
    const { fixture, commit } = addon()
    routeAddresses({ [ORIGIN]: fixture }, FILE_ROUTES)
    const { ctx, manager } = await core((await agencyIndex([listing('acme-addon', '1.0.0', ORIGIN, commit)])).url)
    manager.listBundles.mockResolvedValue([{ name: 'acme-addon', installed: true, source: 'acme-addon@1.0.0', version: '1.0.0', update: 'registry' }])
    expect(await run(ctx, 'install_bundle', { target: ORIGIN })).toEqual({
      changed: false, application: 'failed', stage: 'install', target: ORIGIN,
      error: { code: 'already-installed', diagnostic: 'acme-addon is already installed in this profile: update_bundle changes its version, remove_bundle removes it.' },
    })
    // A bundle the profile does not have under that name, or one it only offers, is no obstacle; nor is a copy from another commit, which
    // the manager answers for as before.
    for (const bundles of [
      [{ name: 'acme-addon', installed: false, availability: 'installation' }, { name: 'other', installed: true, update: 'registry' }],
      [{ name: 'acme-addon', installed: true, source: pinned('f'.repeat(40)), version: '0.9.0', update: 'git' }],
    ]) {
      manager.listBundles.mockResolvedValue(bundles)
      expect(await run(ctx, 'install_bundle', { target: ORIGIN })).toEqual(applied(pinned(commit)))
    }
    expect(manager.installBundle).toHaveBeenCalledTimes(2)
  })
})

describe('update_bundle of a plugin installed from a registry, by where its copy stands', () => {
  const NAME = '@agency-agency/registry-plugin'
  const ONE = `sha512-${'a'.repeat(86)}==`
  const TWO = `sha512-${'b'.repeat(86)}==`
  const OTHER = `sha512-${'o'.repeat(86)}==`
  const GIT = 'https://github.com/agency-agency/registry-plugin'
  /** agency's index listing the plugin's versions from its repository, each with its built package of the given integrity. */
  const listed = (versions: [string, string][]) => [{
    name: NAME, versions: versions.map(([version, integrity], at) => ({ version, publishTimestamp: 1, source: { type: 'git', url: GIT, commit: String(at + 1).repeat(40) }, package: { type: 'npm', integrity } })),
  }]
  /** What `pnpm view` answers for each version, with the integrity the registry gives. */
  const viewed = (versions: [string, string][]) => Object.fromEntries(versions.map(([version, integrity]) => [`${NAME}@${version}`, {
    name: NAME, version, description: 'A built plugin.', agency: { bundle: { patch: './p.yml' } }, license: 'MIT', dist: { integrity, tarball: 'https://registry.example/x.tgz' },
  }]))
  /** A profile folder whose lockfile records the installed version with `integrity`, as pnpm 11 writes it. */
  function profile(version: string, integrity: string): string {
    const dir = mkdtempSync(join(tmpdir(), 'agency-update-profile-'))
    onTestFinished(() => { rmSync(dir, { recursive: true, force: true }) })
    writeFileSync(join(dir, 'pnpm-lock.yaml'), [
      'lockfileVersion: \'9.0\'', '', 'importers:', '', '  .:', '    dependencies:', `      '${NAME}':`, `        specifier: ${version}`, `        version: ${version}`, '',
      'packages:', '', `  '${NAME}@${version}':`, `    resolution: {integrity: ${integrity}}`, '', 'snapshots:', '', `  '${NAME}@${version}': {}`, '',
    ].join('\n'))
    return dir
  }
  async function updating(index: unknown[], answers: Record<string, unknown>, saved: string, locked: string) {
    const served = await agencyIndex(index)
    const version = saved.replace(/^\^/, '')
    const { ctx, manager } = await core(served.url, { profileContext: profileWithView(profile(version, locked), answers) })
    manager.listBundles.mockResolvedValue([{ name: NAME, installed: true, source: `${NAME}@${saved}`, version, update: 'registry' }])
    manager.listVersions.mockResolvedValue({ status: 'listed', installed: version, registry: 'https://registry.example/', attempts: [], omitted: 0, versions: [{ version: '1.2.0', tags: ['latest'], prerelease: false, bundle: true }] })
    return { ctx, manager, served }
  }

  it('a copy agency\'s index lists moves to the newest version it lists with its built package, at once, expecting its integrity; the registry\'s newer one is not asked for', async () => {
    const { ctx, manager } = await updating(listed([['1.0.0', ONE], ['1.1.0', TWO]]), viewed([['1.1.0', TWO], ['1.2.0', OTHER]]), '1.0.0', ONE)
    expect(await run(ctx, 'update_bundle', { target: NAME })).toMatchObject({ to: '1.1.0', step: 'install' })
    expect(manager.updateBundle).toHaveBeenCalledExactlyOnceWith(NAME, '1.1.0', { integrity: TWO })
    expect(manager.listVersions).not.toHaveBeenCalled()
  })

  it('a listed copy at the newest version the index lists is up to date, with the Git words, whatever the registry has', async () => {
    const { ctx, manager } = await updating(listed([['1.0.0', ONE], ['1.1.0', TWO]]), viewed([['1.2.0', OTHER]]), '1.1.0', TWO)
    expect(await run(ctx, 'update_bundle', { target: NAME })).toEqual({
      name: NAME, installed: '1.1.0', upToDate: true, message: `${NAME} is up to date at 1.1.0: no version of ${NAME} is newer than 1.1.0 in agency's index`,
    })
    expect(manager.updateBundle).not.toHaveBeenCalled()
    expect(manager.listVersions).not.toHaveBeenCalled()
  })

  it('a listed copy whose newest listed version the registry gives with other bytes takes two steps, and the answer names both integrities', async () => {
    const { ctx, manager } = await updating(listed([['1.0.0', ONE], ['1.1.0', TWO]]), viewed([['1.1.0', OTHER]]), '1.0.0', ONE)
    const first = await run(ctx, 'update_bundle', { target: NAME }) as PluginUpdateResult
    expect(first).toMatchObject({ from: '1.0.0', to: '1.1.0', step: 'check', result: { changed: false, application: 'failed' } })
    const { code, diagnostic, approval } = approvalIn(first)
    expect(code).toBe('approval-required')
    expect(approval).toMatchObject({ standing: 'third-party', kind: 'registry', spec: `${NAME}@1.1.0`, integrity: OTHER, index: { listedIntegrity: TWO } })
    expect(diagnostic.split('\n')).toEqual(expect.arrayContaining([
      `${NAME}@1.1.0 is third-party: agency's index lists other bytes under that name and version, so it is installed only once you approve it. Nothing was written.`,
      `Integrity: ${OTHER}.`, `agency's index lists ${NAME}@1.1.0 with the integrity ${TWO}; the registry gives ${OTHER}.`, INSTALL_TRUST,
    ]))
    expect(approval.command).toBe(`agency update_bundle ${NAME} --version 1.1.0 --approve ${approval.token}`)
    expect(manager.updateBundle).not.toHaveBeenCalled()
    await run(ctx, 'update_bundle', { target: NAME, version: '1.1.0', approve: approval.token })
    expect(manager.updateBundle).toHaveBeenCalledExactlyOnceWith(NAME, '1.1.0', { integrity: OTHER })
  })

  it('a third-party copy moves to the newest version its registry lists, through the two steps, expecting the integrity read', async () => {
    // Other bytes than the listed ones are recorded for the installed version, so the copy is third-party.
    const { ctx, manager } = await updating(listed([['1.0.0', ONE], ['1.1.0', TWO]]), viewed([['1.2.0', OTHER]]), '1.0.0', OTHER)
    const first = await run(ctx, 'update_bundle', { target: NAME }) as PluginUpdateResult
    expect(manager.listVersions).toHaveBeenCalledWith(NAME, {}, expect.any(AbortSignal))
    const { code, diagnostic, approval } = approvalIn(first)
    expect(code).toBe('approval-required')
    expect(approval).toMatchObject({ standing: 'third-party', spec: `${NAME}@1.2.0`, registry: 'https://registry.example/', integrity: OTHER })
    expect(diagnostic.split('\n')[0]).toBe(`${NAME}@1.2.0 is third-party: agency's index does not list this package, so it is installed only once you approve it. Nothing was written.`)
    expect(diagnostic).toContain(`\nagency's index lists a plugin named ${NAME} from ${GIT}; this package is not it.\n`)
    expect(approval.command).toBe(`agency update_bundle ${NAME} --version 1.2.0 --registry https://registry.example/ --approve ${approval.token}`)
    expect(manager.updateBundle).not.toHaveBeenCalled()
    await run(ctx, 'update_bundle', { target: NAME, version: '1.2.0', registry: 'https://registry.example/', approve: approval.token })
    expect(manager.updateBundle).toHaveBeenCalledExactlyOnceWith(NAME, '1.2.0', { registry: 'https://registry.example/', integrity: OTHER })
  })

  it('a copy saved with a range names no exact version, so it is third-party and is not moved to a listed version at once', async () => {
    const { ctx, manager } = await updating(listed([['1.0.0', ONE], ['1.1.0', TWO]]), viewed([['1.2.0', OTHER]]), '^1.0.0', ONE)
    expect(approvalIn(await run(ctx, 'update_bundle', { target: NAME }))).toMatchObject({ code: 'approval-required', approval: { spec: `${NAME}@1.2.0` } })
    expect(manager.listVersions).toHaveBeenCalledOnce()
    expect(manager.updateBundle).not.toHaveBeenCalled()
  })

  it('a version given is read first: one the index lists with the integrity read installs at once, any other once approved', async () => {
    const { ctx, manager } = await updating(listed([['1.0.0', ONE], ['1.1.0', TWO]]), viewed([['1.1.0', TWO], ['1.2.0', OTHER]]), '1.0.0', OTHER)
    await run(ctx, 'update_bundle', { target: NAME, version: '1.1.0' })
    expect(manager.updateBundle).toHaveBeenCalledExactlyOnceWith(NAME, '1.1.0', { integrity: TWO })
    manager.updateBundle.mockClear()
    expect(approvalIn(await run(ctx, 'update_bundle', { target: NAME, version: '1.2.0' }))).toMatchObject({ code: 'approval-required', approval: { integrity: OTHER } })
    expect(manager.updateBundle).not.toHaveBeenCalled()
    expect(manager.listVersions).not.toHaveBeenCalled()
  })

  it('a version that is not newer is the plugin manager\'s to refuse, with nothing read; a spec is refused before anything is read or asked, with or without a version, since no update moves a copy to a repository', async () => {
    const { ctx, manager } = await updating(listed([['1.0.0', ONE], ['1.1.0', TWO]]), viewed([['1.1.0', TWO]]), '1.0.0', ONE)
    await run(ctx, 'update_bundle', { target: NAME, version: '0.9.0' })
    expect(manager.updateBundle).toHaveBeenCalledExactlyOnceWith(NAME, '0.9.0', {})
    manager.updateBundle.mockClear()
    const words = `${NAME} is installed from a registry: update_bundle takes --version for it, not --spec, since an update never moves a copy to a repository; remove_bundle ${NAME}, then install the repository, does. Nothing was written.`
    for (const params of [{ version: '1.1.0', spec: `git+${GIT}.git#${'1'.repeat(40)}` }, { spec: `${NAME}@1.1.0` }, { spec: '1.0.0' }]) {
      expect(await run(ctx, 'update_bundle', { target: NAME, ...params }), JSON.stringify(params)).toMatchObject({
        from: '1.0.0', to: params.version ?? '1.0.0', step: 'check', result: { changed: false, application: 'failed', error: { code: 'invalid-spec', diagnostic: words } },
      })
    }
    expect(manager.updateBundle).not.toHaveBeenCalled()
    expect(manager.listVersions).not.toHaveBeenCalled()
  })

  it('with agency\'s index unreadable, a listed copy is third-party: the registry\'s newest, two steps, and the answer says the index could not be read', async () => {
    const { ctx, manager, served } = await updating(listed([['1.0.0', ONE], ['1.1.0', TWO]]), viewed([['1.2.0', OTHER]]), '1.0.0', ONE)
    served.state.status = 503
    const { approval, diagnostic } = approvalIn(await run(ctx, 'update_bundle', { target: NAME }))
    expect(approval).toMatchObject({ spec: `${NAME}@1.2.0`, index: { error: expect.any(String) } })
    expect(diagnostic).toMatch(/\nagency's index could not be read \(.+\), so this is treated as third-party\.\n/u)
    expect(manager.updateBundle).not.toHaveBeenCalled()
  })

  it('a target the registry no longer serves is refused in pnpm\'s words before anything changes', async () => {
    const { ctx, manager } = await updating(listed([['1.0.0', ONE], ['1.1.0', TWO]]), {}, '1.0.0', ONE)
    expect(await run(ctx, 'update_bundle', { target: NAME })).toMatchObject({
      from: '1.0.0', to: '1.1.0', step: 'check', result: { error: { code: 'operation-error', diagnostic: expect.stringContaining(`${NAME}@1.1.0 is not in the registry`) } },
    })
    expect(manager.updateBundle).not.toHaveBeenCalled()
  })

  it('a registry that does not answer is said in pnpm\'s code and message, as an install says it, not in the JSON pnpm printed', async () => {
    const served = await agencyIndex(listed([['1.0.0', ONE], ['1.1.0', TWO]]))
    // pnpm view --json prints its refusal as JSON on stdout, with nothing on stderr, and exits 1.
    const refusal = { error: { code: 'ERR_PNPM_META_FETCH_FAIL', message: `GET http://127.0.0.1:9/${NAME.replace('/', '%2F')}: fetch failed` } }
    const script = `process.stdout.write(${JSON.stringify(JSON.stringify(refusal, null, 2))}); process.exit(1)`
    const { ctx, manager } = await core(served.url, { profileContext: { dir: profile('1.0.0', ONE), packageManager: { command: process.execPath, args: ['-e', script] } } })
    manager.listBundles.mockResolvedValue([{ name: NAME, installed: true, source: `${NAME}@1.0.0`, version: '1.0.0', update: 'registry' }])
    expect(await run(ctx, 'update_bundle', { target: NAME })).toMatchObject({
      from: '1.0.0', to: '1.1.0', step: 'check',
      result: { error: { code: 'operation-error', diagnostic: `ERR_PNPM_META_FETCH_FAIL  GET http://127.0.0.1:9/${NAME.replace('/', '%2F')}: fetch failed` } },
    })
    expect(manager.updateBundle).not.toHaveBeenCalled()
  })
})

describe('update_bundle of a plugin installed from a Git commit, with no version', () => {
  const installed = (commit: string) => [{ name: 'acme-addon', installed: true, source: pinned(commit), version: '1.0.0', update: 'git' }]

  it('a listed plugin moves to the newest version agency\'s index lists, at once', async () => {
    const { fixture, commit } = addon()
    fixture.write({ 'package.json': manifest('1.1.0') })
    const newer = fixture.commit()
    routeAddresses({ [ORIGIN]: fixture }, FILE_ROUTES)
    const index = await agencyIndex([{
      name: 'acme-addon', title: 'acme-addon', description: 'listed twice',
      versions: [['1.0.0', commit], ['1.1.0', newer]].map(([version, at]) => ({ version, publishTimestamp: 1, source: { type: 'git', url: ORIGIN, commit: at } })),
    }])
    const { ctx, manager } = await core(index.url)
    manager.listBundles.mockResolvedValue(installed(commit))
    expect(await run(ctx, 'update_bundle', { target: 'acme-addon' })).toMatchObject({ to: '1.1.0', step: 'install' })
    expect(manager.updateBundle).toHaveBeenCalledExactlyOnceWith('acme-addon', '1.1.0', { spec: pinned(newer) })
    // Listed at its newest already: up to date.
    manager.listBundles.mockResolvedValue([{ ...installed(newer)[0], version: '1.1.0' }])
    expect(await run(ctx, 'update_bundle', { target: 'acme-addon' })).toEqual({
      name: 'acme-addon', installed: '1.1.0', upToDate: true, message: 'acme-addon is up to date at 1.1.0: no version of acme-addon is newer than 1.1.0 in agency\'s index',
    })
  })

  it('a listed plugin from a Git commit moves to the newest listed commit even when that version also lists its built package: an update never changes the form', async () => {
    const { fixture, commit } = addon()
    fixture.write({ 'package.json': manifest('1.1.0') })
    const newer = fixture.commit()
    routeAddresses({ [ORIGIN]: fixture }, FILE_ROUTES)
    const index = await agencyIndex([{
      name: 'acme-addon', title: 'acme-addon', description: 'listed twice, the second with its built package',
      versions: [
        { version: '1.0.0', publishTimestamp: 1, source: { type: 'git', url: ORIGIN, commit } },
        { version: '1.1.0', publishTimestamp: 1, source: { type: 'git', url: ORIGIN, commit: newer }, package: { type: 'npm', integrity: `sha512-${'n'.repeat(86)}==` } },
      ],
    }])
    const { ctx, manager } = await core(index.url)
    manager.listBundles.mockResolvedValue(installed(commit))
    expect(await run(ctx, 'update_bundle', { target: 'acme-addon' })).toMatchObject({ to: '1.1.0', step: 'install' })
    expect(manager.updateBundle).toHaveBeenCalledExactlyOnceWith('acme-addon', '1.1.0', { spec: pinned(newer) })
  })

  it('a third-party plugin moves to the newest version tag that declares a higher version, through the two steps', async () => {
    const { fixture, commit } = addon()
    fixture.git(['tag', 'v1.0.0'])
    fixture.write({ 'package.json': manifest('1.1.0') })
    const newer = fixture.commit()
    fixture.git(['tag', 'v1.1.0'])
    // A push without a tag is not a version.
    fixture.write({ 'package.json': manifest('1.2.0') })
    fixture.commit()
    routeAddresses({ [ORIGIN]: fixture }, FILE_ROUTES)
    const { ctx, manager } = await core((await agencyIndex([])).url)
    manager.listBundles.mockResolvedValue(installed(commit))
    const first = await run(ctx, 'update_bundle', { target: 'acme-addon' }) as PluginUpdateResult
    expect(first).toMatchObject({ from: '1.0.0', to: '1.1.0', step: 'check', result: { changed: false, application: 'failed' } })
    const { code, approval } = approvalIn(first)
    expect(code).toBe('approval-required')
    expect(approval).toMatchObject({ commit: newer, ref: 'v1.1.0', refKind: 'tag', version: '1.1.0', spec: pinned(newer) })
    expect(approval.command).toBe(`agency update_bundle acme-addon --version 1.1.0 --spec ${pinned(newer)} --approve ${approval.token}`)
    expect(manager.updateBundle).not.toHaveBeenCalled()
    await run(ctx, 'update_bundle', { target: 'acme-addon', version: '1.1.0', spec: pinned(newer), approve: approval.token })
    expect(manager.updateBundle).toHaveBeenCalledExactlyOnceWith('acme-addon', '1.1.0', { spec: pinned(newer) })
  })

  it('a third-party plugin with no newer version tag and no commit after it is up to date', async () => {
    const { fixture, commit } = addon()
    routeAddresses({ [ORIGIN]: fixture }, FILE_ROUTES)
    const { ctx, manager } = await core((await agencyIndex([])).url)
    manager.listBundles.mockResolvedValue(installed(commit))
    expect(await run(ctx, 'update_bundle', { target: 'acme-addon' })).toEqual({
      name: 'acme-addon', installed: '1.0.0', upToDate: true, message: `acme-addon is up to date at 1.0.0: no version of acme-addon is newer than 1.0.0: ${ORIGIN}.git has no version tag`,
    })
    fixture.git(['tag', 'v1.0.0'])
    expect(await run(ctx, 'update_bundle', { target: 'acme-addon' })).toEqual({
      name: 'acme-addon', installed: '1.0.0', upToDate: true, message: `acme-addon is up to date at 1.0.0: no version of acme-addon is newer than 1.0.0: the newest version tag of ${ORIGIN}.git, v1.0.0, declares 1.0.0`,
    })
    expect(manager.updateBundle).not.toHaveBeenCalled()
  })

  it('an up-to-date answer, printed as text, writes out what the newest tag\'s package.json declares', async () => {
    const { fixture, commit } = addon()
    fixture.write({ 'package.json': manifest('\u001b[2J\u001b[1;1H2.0.0') })
    fixture.commit()
    fixture.git(['tag', 'v2.0.0'])
    routeAddresses({ [ORIGIN]: fixture }, FILE_ROUTES)
    const { ctx, manager } = await core((await agencyIndex([])).url)
    manager.listBundles.mockResolvedValue(installed(commit))
    expect(await run(ctx, 'update_bundle', { target: 'acme-addon' })).toMatchObject({
      upToDate: false, message: expect.stringContaining(`acme-addon stays at 1.0.0: no version of acme-addon is newer than 1.0.0: the newest version tag of ${ORIGIN}.git, v2.0.0, declares \\u001b[2J\\u001b[1;1H2.0.0. `) as string,
    })
  })

  it('a newer version tag that declares another package is refused before anything is asked or installed', async () => {
    const { fixture, commit } = addon()
    fixture.write({ 'package.json': manifest('1.1.0', { name: 'other-addon' }) })
    const newer = fixture.commit()
    fixture.git(['tag', 'v1.1.0'])
    routeAddresses({ [ORIGIN]: fixture }, FILE_ROUTES)
    const { ctx, manager } = await core((await agencyIndex([])).url)
    manager.listBundles.mockResolvedValue(installed(commit))
    expect(await run(ctx, 'update_bundle', { target: 'acme-addon' })).toMatchObject({
      from: '1.0.0', to: '1.1.0', step: 'check',
      result: { error: { code: 'invalid-spec', diagnostic: `${ORIGIN}.git at commit ${newer} declares the package other-addon, not acme-addon. Nothing was written.` } },
    })
    expect(manager.updateBundle).not.toHaveBeenCalled()
  })

  it('a --spec in another repository than the one the plugin came from is refused before anything is asked or installed', async () => {
    const { fixture, commit } = addon()
    const other = repository()
    other.write({ 'package.json': manifest('1.1.0'), 'cordis.patch.yml': PATCH })
    other.commit()
    routeAddresses({ [ORIGIN]: fixture, 'https://git.example.invalid/other/addon': other }, FILE_ROUTES)
    const { ctx, manager } = await core((await agencyIndex([])).url)
    manager.listBundles.mockResolvedValue(installed(commit))
    expect(await run(ctx, 'update_bundle', { target: 'acme-addon', spec: 'https://git.example.invalid/other/addon#main' })).toMatchObject({
      from: '1.0.0', to: '1.1.0', step: 'check',
      result: { error: { code: 'invalid-spec', diagnostic: `https://git.example.invalid/other/addon#main is not in the repository acme-addon is installed from, ${ORIGIN.replace('https://', 'git+https://')}.git. Nothing was written.` } },
    })
    expect(manager.updateBundle).not.toHaveBeenCalled()
  })

  it('a copy from a directory of its repository moves only to a commit agency\'s index lists', async () => {
    const inDirectory = (commit: string) => `${pinned(commit)}&path:/packages/addon`
    const [from, to] = ['a'.repeat(40), 'b'.repeat(40)]
    const update = async (plugins: unknown[]) => {
      const { ctx, manager } = await core((await agencyIndex(plugins)).url)
      manager.listBundles.mockResolvedValue([{ ...installed(from)[0], source: inDirectory(from) }])
      const result = await run(ctx, 'update_bundle', { target: 'acme-addon', version: '1.1.0', spec: inDirectory(to) })
      return { result, manager }
    }
    const unlisted = await update([])
    expect(unlisted.result).toMatchObject({
      from: '1.0.0', to: '1.1.0', step: 'check',
      result: { changed: false, error: { code: 'invalid-spec', diagnostic: `acme-addon is installed from a directory of its repository, and agency's index does not list ${inDirectory(to)}. Nothing was written.` } },
    })
    expect(unlisted.manager.updateBundle).not.toHaveBeenCalled()
    const listed = await update([{
      name: 'acme-addon', title: 'acme-addon', description: 'in a directory',
      versions: [{ version: '1.1.0', publishTimestamp: 1, source: { type: 'git', url: ORIGIN, commit: to, path: 'packages/addon' } }],
    }])
    expect(listed.manager.updateBundle).toHaveBeenCalledExactlyOnceWith('acme-addon', '1.1.0', { spec: inDirectory(to) })
  })

  it('a --spec of the commit installed is up to date in a directory copy too, with nothing read or asked', async () => {
    const inDirectory = (commit: string) => `${pinned(commit)}&path:/packages/addon`
    const commit = 'a'.repeat(40)
    const { ctx, manager } = await core((await agencyIndex([])).url)
    manager.listBundles.mockResolvedValue([{ ...installed(commit)[0], source: inDirectory(commit) }])
    expect(await run(ctx, 'update_bundle', { target: 'acme-addon', version: '1.0.0', spec: inDirectory(commit) })).toMatchObject({ upToDate: true })
    expect(manager.updateBundle).not.toHaveBeenCalled()
  })
})

describe('update_bundle of a plugin installed from a Git commit moves it to another commit, whatever its version', () => {
  /** A core with a profile folder, whose stand-in manager holds what the verbs install, as the real one does. */
  async function installing(index: string) {
    const dir = mkdtempSync(join(tmpdir(), 'agency-branches-'))
    onTestFinished(() => { rmSync(dir, { recursive: true, force: true }) })
    const { ctx, manager } = await core(index, { profileContext: { dir } })
    let held: { name: string; installed: true; source: string; version: string; update: string } | undefined
    const hold = (source: string, version: string) => { held = { name: 'acme-addon', installed: true, source, version, update: 'git' } }
    manager.listBundles.mockImplementation(async () => held === undefined ? [] : [held])
    manager.installBundle.mockImplementation((async (spec: string, options: { expected: { version: string } }) => {
      hold(spec, options.expected.version)
      return { ...applied(spec), bundle: 'acme-addon' }
    }) as never)
    manager.updateBundle.mockImplementation((async (_name: string, version: string, options: { spec: string }) => {
      const from = held!.version
      hold(options.spec, version)
      return { from, to: version, step: 'install', result: applied(options.spec) }
    }) as never)
    manager.removeBundle.mockImplementation(async (name: string) => { held = undefined; return applied(name) })
    /** Run a verb, then the command its answer prints, as a person does; returns the second answer. */
    const twice = async (verb: string, params: Record<string, unknown>) => {
      const { approval } = approvalIn(await run(ctx, verb, params))
      const [, target, ...words] = approval.next
      const flags = Object.fromEntries(words.flatMap((word, at) => word.startsWith('--') ? [[word.slice(2), words[at + 1]]] : []))
      return run(ctx, verb, { target, ...flags })
    }
    const update = (params: Record<string, unknown> = {}) => run(ctx, 'update_bundle', { target: 'acme-addon', ...params })
    return { ctx, manager, dir, hold, twice, update, source: () => held?.source }
  }

  /** The addon with a second commit that keeps its version. */
  function pushed(version = '1.0.0') {
    const { fixture, commit } = addon()
    const push = (next: string, description: string) => {
      fixture.write({ 'package.json': manifest(next, { description }) })
      return fixture.commit()
    }
    const newer = push(version, 'pushed again')
    routeAddresses({ [ORIGIN]: fixture }, FILE_ROUTES)
    return { fixture, commit, newer, push }
  }

  it('--spec at another commit of the same version is approved, then installed', async () => {
    const { commit, newer } = pushed()
    const { manager, hold, twice, update } = await installing((await agencyIndex([])).url)
    hold(pinned(commit), '1.0.0')
    const { code, approval } = approvalIn(await update({ spec: `${ORIGIN}#main` }))
    expect(code).toBe('approval-required')
    expect(approval.command).toBe(`agency update_bundle acme-addon --version 1.0.0 --spec ${pinned(newer)} --branch main --approve ${approval.token}`)
    expect(manager.updateBundle).not.toHaveBeenCalled()
    expect(await twice('update_bundle', { target: 'acme-addon', spec: `${ORIGIN}#main` })).toMatchObject({ from: '1.0.0', to: '1.0.0', step: 'install' })
    expect(manager.updateBundle).toHaveBeenCalledExactlyOnceWith('acme-addon', '1.0.0', { spec: pinned(newer) })
  })

  it('--spec at the commit installed is up to date, not a refusal, and leaves the plugin following the branch it names', async () => {
    const { fixture, newer, push } = pushed()
    const { manager, hold, update } = await installing((await agencyIndex([])).url)
    hold(pinned(newer), '1.0.0')
    expect(await update({ spec: `${ORIGIN}#main` })).toEqual({
      name: 'acme-addon', installed: '1.0.0', upToDate: true, message: `acme-addon is up to date at 1.0.0: ${ORIGIN}#main is the commit installed, ${newer}`,
    })
    expect(manager.updateBundle).not.toHaveBeenCalled()
    const third = push('1.0.0', 'and again')
    expect(fixture.git(['rev-parse', 'main'])).toBe(third)
    expect(approvalIn(await update()).approval).toMatchObject({ commit: third, ref: 'main' })
  })

  it('a lower version is installed only when --spec names it', async () => {
    const { commit, newer } = pushed('0.9.0')
    const { manager, twice, hold, update } = await installing((await agencyIndex([])).url)
    await twice('install_bundle', { target: pinned(commit), branch: 'main' })
    expect(await update()).toEqual({
      name: 'acme-addon', installed: '1.0.0', upToDate: false,
      message: `acme-addon stays at 1.0.0: the head of main of ${ORIGIN}.git declares the lower version 0.9.0. To move to it, run: agency update_bundle acme-addon --spec ${pinned(newer)}`,
    })
    expect(manager.updateBundle).not.toHaveBeenCalled()
    hold(pinned(commit), '1.0.0')
    expect(await twice('update_bundle', { target: 'acme-addon', spec: pinned(newer) })).toMatchObject({ from: '1.0.0', to: '0.9.0', step: 'install' })
  })

  it('a plugin installed from a branch, named or the default one, moves to the head of that branch at each update', async () => {
    const { fixture, push } = pushed()
    fixture.git(['branch', 'next'])
    const { manager, twice, update, source } = await installing((await agencyIndex([])).url)
    for (const [target, name] of [[ORIGIN, 'main'], [`${ORIGIN}#next`, 'next']] as const) {
      fixture.git(['checkout', '--quiet', name])
      await twice('install_bundle', { target })
      expect(await update(), name).toMatchObject({ upToDate: true })
      for (const word of ['one', 'two']) {
        const head = push('1.0.0', `${name} ${word}`)
        manager.updateBundle.mockClear()
        expect(approvalIn(await update()), name).toMatchObject({ code: 'approval-required', approval: { commit: head, ref: name } })
        expect(manager.updateBundle).not.toHaveBeenCalled()
        await twice('update_bundle', { target: 'acme-addon' })
        expect(source(), name).toBe(pinned(head))
      }
    }
  }, 60000)

  it('the head of the branch installs at once when agency\'s index lists that commit, and an approval of one commit is stale for the next', async () => {
    const { commit, newer, push } = pushed()
    const index = await agencyIndex([])
    const { manager, twice, update } = await installing(index.url)
    await twice('install_bundle', { target: pinned(commit), branch: 'main' })
    const { approval } = approvalIn(await update())
    const third = push('1.0.0', 'and again')
    expect(approvalIn(await update({ approve: approval.token }))).toMatchObject({ code: 'stale-approval', approval: { commit: third } })
    expect(manager.updateBundle).not.toHaveBeenCalled()
    index.state.document = indexDocument([listing('acme-addon', '1.0.0', ORIGIN, third)])
    expect(await update()).toMatchObject({ step: 'install' })
    expect(manager.updateBundle).toHaveBeenCalledExactlyOnceWith('acme-addon', '1.0.0', { spec: pinned(third) })
    expect(newer).not.toBe(third)
  })

  it('a newer version tag comes before the head of the branch, and the plugin then follows the versions, not the branch', async () => {
    const { fixture, commit, push } = pushed()
    const tagged = push('1.1.0', 'released')
    fixture.git(['tag', 'v1.1.0'])
    push('1.1.0', 'after the release')
    const { twice, update, source } = await installing((await agencyIndex([])).url)
    await twice('install_bundle', { target: pinned(commit), branch: 'main' })
    await twice('update_bundle', { target: 'acme-addon' })
    expect(source()).toBe(pinned(tagged))
    expect(await update()).toMatchObject({ installed: '1.1.0', upToDate: true })
  })

  it('with no branch recorded it says so and prints the command that moves the plugin, which records the branch', async () => {
    const { fixture, commit, newer, push } = pushed()
    const { manager, hold, twice, update, source } = await installing((await agencyIndex([])).url)
    hold(pinned(commit), '1.0.0')
    const spec = `${pinned('').slice(0, -1)}#main`
    const move = `The branch it was installed from is not recorded. The default branch, main, is at another commit, ${newer}. To move to it, run: agency update_bundle acme-addon --spec ${spec}`
    expect(await update()).toEqual({
      name: 'acme-addon', installed: '1.0.0', upToDate: false,
      message: `acme-addon stays at 1.0.0: no version of acme-addon is newer than 1.0.0: ${ORIGIN}.git has no version tag. ${move}`,
    })
    // At the newest version tag there is nothing newer to have; the default branch is offered.
    fixture.git(['tag', 'v1.0.0', commit])
    expect(await update()).toEqual({
      name: 'acme-addon', installed: '1.0.0', upToDate: true,
      message: `acme-addon is up to date at 1.0.0: no version of acme-addon is newer than 1.0.0: the newest version tag of ${ORIGIN}.git, v1.0.0, declares 1.0.0. ${move}`,
    })
    expect(manager.updateBundle).not.toHaveBeenCalled()
    await twice('update_bundle', { target: 'acme-addon', spec })
    expect(source()).toBe(pinned(newer))
    const third = push('1.0.0', 'and again')
    expect(approvalIn(await update()).approval).toMatchObject({ commit: third, ref: 'main' })
  })

  it('an update that was undone leaves the branch recorded, a tag or a commit given ends it, and a removal takes it out', async () => {
    const { ctx, manager, dir, twice, update, source } = await (async () => {
      const { commit } = pushed()
      const made = await installing((await agencyIndex([])).url)
      await made.twice('install_bundle', { target: pinned(commit), branch: 'main' })
      return made
    })()
    const recorded = () => JSON.parse(readFileSync(join(dir, 'git-branches.json'), 'utf8')) as Record<string, unknown>
    const before = recorded()
    expect(before).toEqual({ 'acme-addon': { source: source(), branch: 'main' } })
    manager.updateBundle.mockResolvedValueOnce({ from: '1.0.0', to: '1.0.0', step: 'install', result: { changed: true, application: 'failed', stage: 'install', target: 'x' } })
    await twice('update_bundle', { target: 'acme-addon' })
    expect(recorded()).toEqual(before)
    expect(approvalIn(await update()).code).toBe('approval-required')
    await update({ spec: source()! })
    expect(recorded()).toEqual({})
    await update({ spec: source()!, branch: 'main' })
    expect(recorded()).toEqual(before)
    await run(ctx, 'remove_bundle', { target: 'acme-addon' })
    expect(recorded()).toEqual({})
  })

  it('refuses a --version the commit does not declare before anything changes, and a --branch where there is no repository', async () => {
    const { commit, newer } = pushed('1.1.0')
    const { ctx, manager, dir, hold, update } = await installing((await agencyIndex([])).url)
    hold(pinned(commit), '1.0.0')
    expect(await update({ version: '1.2.0', spec: pinned(newer) })).toMatchObject({
      step: 'check', result: { error: { code: 'invalid-spec', diagnostic: `${ORIGIN}.git at commit ${newer} declares the version 1.1.0, not 1.2.0. Nothing was written.` } },
    })
    await expect(update({ branch: '' })).rejects.toMatchObject({ code: 'invalid_params' })
    await expect(run(ctx, 'install_bundle', { target: '/tmp', branch: 'main' })).rejects.toMatchObject({ code: 'invalid_params' })
    expect(manager.updateBundle).not.toHaveBeenCalled()
    expect(existsSync(join(dir, 'git-branches.json'))).toBe(false)
  })
})
