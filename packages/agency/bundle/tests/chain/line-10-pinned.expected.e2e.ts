// Donors: packages/agency/bundle/tests/chain/line-10-account.expected.e2e.ts (the launcher, a sandbox and `login` against the account service's `fakeService`), line-10-sync.expected.e2e.ts (a second home signed in to the same account), line-05-manage.expected.e2e.ts (a package installed from a Git repository in a scratch folder at a pinned commit) and packages/agency/store-verbs/tests/stand-in.ts (an index served on loopback); packages/agency/repo-facts (the reader the account's sync asks for the package at a commit).
// Changed: new file. Proof line 10, the pinned Git half: a plugin installed with a pinned Git spec is on the account (no `git-not-pinned`) and reaches a second signed-in home at its next start with no command; a hand-written account entry whose commit declares another name does not replace that package; `status` names a third-party plugin and says nothing of a listed one. Home A's index does not list the plugin, so its install takes `install_bundle`'s two steps (`approved` of ../helper.ts); the account then installs it on home B with no step at all. The repositories are in a scratch folder and are reached through ssh addresses whose ssh program is a script that runs `git-upload-pack` on the folder (`GIT_SSH_COMMAND`), so neither the plugin manager nor the reader (which allows only https and ssh) touches a network.
import { execFileSync } from 'node:child_process'
import { cpSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { SETTINGS_FILE } from '@agency-agency/account'
import { fakeService, until as waitFor, type FakeService } from '../../../account/tests/helpers.ts'
import { indexDocument, listing, serveIndex, type IndexServer } from '../../../store-verbs/tests/stand-in.ts'
import { agency, approved, fixtures, login, sandbox, startCore, stopCore, useIndex, verb, type Core } from '../helper.ts'

const origin = 'git+ssh://git@git.example.invalid/acme/addon.git'
const listedOrigin = 'https://git.example.invalid/acme/addon'
const SIGNED = /^Signed in as /

describe('line 10, pinned Git plugins: on the account, on a second home, and checked against the account\'s name', () => {
  const ssh = sandbox()
  const repositories = join(ssh.work, 'ssh')
  const script = join(ssh.work, 'fake-ssh')
  // The sandboxes inherit the environment of this process; the ssh program is what git runs for `ssh://git@git.example.invalid/acme/addon.git`.
  const env = { GIT_SSH_COMMAND: `sh ${script}`, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null' }
  const a = sandbox(env)
  const b = sandbox(env)
  let svc: FakeService
  let indexes: IndexServer
  let coreA: Core
  let coreB: Core
  const shas: string[] = []

  const dependencies = (box: typeof a): Record<string, string> => JSON.parse(readFileSync(join(box.agencyHome, 'profiles', 'default', 'package.json'), 'utf8')).dependencies ?? {}
  const status = async (box: typeof a): Promise<string> => (await agency(box, 'status')).stdout
  const settle = (box: typeof a): Promise<string> => waitFor(async () => /Plugins: (in sync|not in sync)/.test(await status(box)), 30_000).then(() => status(box))

  beforeAll(async () => {
    // The repository: version 1.0.0 at the first commit, 1.1.0 at the second.
    const repository = join(repositories, 'acme', 'addon.git')
    mkdirSync(repository, { recursive: true })
    cpSync(join(fixtures, 'git-addon'), repository, { recursive: true })
    const git = (...args: string[]): string => execFileSync('git', args, { cwd: repository, env: { ...process.env, ...env }, encoding: 'utf8' }).trim()
    const commit = (message: string): void => {
      git('add', '.')
      git('-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', '-c', 'commit.gpgsign=false', 'commit', '-m', message)
      shas.push(git('rev-parse', 'HEAD'))
    }
    git('init', '--initial-branch=main')
    // As GitHub does, the stand-in serves a commit that is no branch's tip: the read before an install fetches the first commit by itself.
    git('config', 'uploadpack.allowReachableSHA1InWant', 'true')
    commit('version 1.0.0')
    for (const [file, from, to] of [['package.json', '"1.0.0"', '"1.1.0"'], ['index.mjs', "'1.0.0'", "'1.1.0'"]] as const) {
      writeFileSync(join(repository, file), readFileSync(join(repository, file), 'utf8').replace(from, to))
    }
    commit('version 1.1.0')
    // The ssh program of `GIT_SSH_COMMAND`: the last word it is given is the command for the remote side; its path is in the scratch folder.
    writeFileSync(script, `for last; do :; done\nexec sh -c "$(printf '%s' "$last" | sed "s#'/#'${repositories}/#")"\n`)

    // Home A's index lists nothing of this plugin; home B's lists its first commit.
    indexes = await serveIndex({
      '/a.json': indexDocument([listing('other-plugin', '1.0.0', 'https://git.example.invalid/acme/other', 'e'.repeat(40))]),
      '/b.json': indexDocument([listing('chain-addon', '1.0.0', listedOrigin, shas[0]!)]),
    })
    svc = await fakeService()
    for (const [box, index] of [[a, 'a'], [b, 'b']] as const) {
      mkdirSync(box.agencyHome, { recursive: true })
      writeFileSync(join(box.agencyHome, SETTINGS_FILE), JSON.stringify({ serviceUrl: svc.url, indexUrl: `${indexes.url}/${index}.json` }))
    }
    coreA = await startCore(a)
    coreB = await startCore(b)
    // The same stand-in is agency's index for install_bundle on each home, so no install reads the real one.
    await useIndex(a, `${indexes.url}/a.json`)
    await useIndex(b, `${indexes.url}/b.json`)
  })
  afterAll(async () => {
    for (const core of [coreA, coreB]) await stopCore(core, 'SIGKILL')
    await svc?.close()
    await indexes?.close()
    for (const box of [a, b, ssh]) box.destroy()
  })

  it('both homes sign in to the account while it lists nothing', async () => {
    for (const box of [a, b]) expect((await login(box, svc)).status).toBe(0)
    expect(svc.plugins.plugins).toEqual([])
    expect(await status(a)).toMatch(SIGNED)
  })

  it('home B stops; home A installs the plugin with a pinned Git spec, in two steps because its index does not list it: it is on the account as a Git entry, and status says nothing of git-not-pinned', async () => {
    await stopCore(coreB)
    const { json, result, first } = await approved(a, 'install_bundle', `${origin}#${shas[0]}`)
    expect(first.json).toMatchObject({ changed: false, error: { code: 'approval-required', approval: { standing: 'third-party', commit: shas[0] } } })
    expect(result.status, result.stderr).toBe(0)
    expect(json).toMatchObject({ bundle: 'chain-addon', version: '1.0.0', changed: true, application: 'applied' })
    await waitFor(() => svc.plugins.plugins.length === 1, 30_000)
    expect(svc.plugins.plugins).toEqual([{ name: 'chain-addon', spec: shas[0], source: 'git', location: origin, enabled: true }])
    const out = await settle(a)
    expect(out).not.toContain('git-not-pinned')
    expect(out).toContain('Plugins: in sync')
    expect(dependencies(a)['chain-addon']).toBe(`${origin}#${shas[0]}`)
  })

  it('home A\'s status names the plugin as third-party: agency\'s index, as home A reads it, does not list that commit', async () => {
    await waitFor(async () => (await status(a)).includes('  chain-addon: third-party\n'), 30_000)
    expect(indexes.requests).toContain('/a.json')
    expect((await status(a))).toContain('  chain-addon: third-party\n')
  })

  it('home B starts again: the plugin is installed and answers with no command, and it is the same commit', async () => {
    coreB = await startCore(b)
    await waitFor(async () => (await verb(b, 'chain.addon')) !== undefined, 60_000)
    expect(await verb(b, 'chain.addon')).toEqual({ version: '1.0.0' })
    expect(dependencies(b)['chain-addon']).toBe(`${origin}#${shas[0]}`)
    expect(await settle(b)).toContain('Plugins: in sync')
  })

  it('home B\'s index lists that commit, so its status says nothing of the plugin\'s standing', async () => {
    await waitFor(async () => indexes.requests.includes('/b.json'), 30_000)
    await new Promise(resolve => setTimeout(resolve, 1000))
    const out = await status(b)
    expect(out).toContain('Plugins: in sync')
    expect(out).not.toContain('third-party')
  })

  it('a hand-written account entry of another name whose commit declares chain-addon is skipped: the installed package and its spec stay, status names the mismatch, and the server stays signed in', async () => {
    const before = dependencies(b)
    expect(before).toEqual({ 'chain-addon': `${origin}#${shas[0]}` })
    // Written as a person with the account's token would write it: the second commit, under a name that is not the one it declares.
    svc.plugins = { revision: svc.plugins.revision + 1, plugins: [...svc.plugins.plugins, { name: 'chain-hostile', spec: shas[1]!, source: 'git', location: origin, enabled: true }] }
    await stopCore(coreB)
    coreB = await startCore(b)
    const out = await waitFor(async () => (await status(b)).includes('chain-hostile:'), 60_000).then(() => status(b))
    expect(out).toContain('  chain-hostile: did not install: the commit declares the package chain-addon, not chain-hostile\n')
    expect(out).toMatch(SIGNED)
    expect(dependencies(b)).toEqual(before)
    expect(await verb(b, 'chain.addon')).toEqual({ version: '1.0.0' })
    // The entry stays on the account: the owner approved that commit once, and the sync does not take it off.
    expect(svc.plugins.plugins.map(entry => entry.name)).toEqual(['chain-addon', 'chain-hostile'])
  })
})
