// Donors: packages/agency/bundle/tests/chain/line-10-pinned.expected.e2e.ts (a plugin pinned from a Git repository in a scratch folder, reached through an ssh address whose ssh program is a script that runs `git-upload-pack` on the folder; a home signed in against the account's `fakeService`), line-10-sync.expected.e2e.ts (a home that starts with a list on the account and installs it with no command); tests/sync.spec.ts here (the entries a list can hold that the sync must leave alone).
// Changed: new file. The built launcher, in one scratch home signed in to the account, starts with a list whose entries are each one a person controlling another server could write: a repository that never answers, one that is gone, one that refuses this server, a commit that is no longer there, an address the reader cannot take, a commit that declares the package this home already has, a package.json that is not JSON, a DSH plugin, and last one that is sound. The home must stay signed in and answer `status` at once the whole time, leave what it has as it was, say in one plain line for each entry why it is not installed, and install the sound one after the others.
import { execFileSync } from 'node:child_process'
import { cpSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { agency, closedIndex, fixtures, login, sandbox, startCore, stopCore, until, useIndex, verb, type Core } from '../../bundle/tests/helper.ts'
import { SETTINGS_FILE } from '../src/index.ts'
import { fakeService, until as waitFor, type FakeService } from './helpers.ts'

const origin = (name: string): string => `git+ssh://git@git.example.invalid/acme/${name}.git`

describe('entries of the account that must not be installed, and the home that meets them', () => {
  const ssh = sandbox()
  const repositories = join(ssh.work, 'ssh')
  const script = join(ssh.work, 'fake-ssh')
  const env = { GIT_SSH_COMMAND: `sh ${script}`, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null' }
  const home = sandbox(env)
  const shas: Record<string, string> = {}
  let svc: FakeService
  let core: Core

  const dependencies = (): Record<string, string> => JSON.parse(readFileSync(join(home.agencyHome, 'profiles', 'default', 'package.json'), 'utf8')).dependencies ?? {}
  const status = async (): Promise<{ out: string; status: number | null; ms: number }> => {
    const started = Date.now()
    const result = await agency(home, 'status')
    return { out: result.stdout, status: result.status, ms: Date.now() - started }
  }
  const repository = (name: string, rename?: string, manifest?: (json: Record<string, unknown>) => void, fixture = 'git-addon'): void => {
    const folder = join(repositories, 'acme', `${name}.git`)
    mkdirSync(folder, { recursive: true })
    cpSync(join(fixtures, fixture), folder, { recursive: true })
    const path = join(folder, 'package.json')
    const json = JSON.parse(readFileSync(path, 'utf8')) as Record<string, unknown>
    if (rename !== undefined) json.name = rename
    manifest?.(json)
    writeFileSync(path, name === 'nojson' ? 'not json {' : JSON.stringify(json))
    const git = (...args: string[]): string => execFileSync('git', args, { cwd: folder, env: { ...process.env, ...env }, encoding: 'utf8' }).trim()
    git('init', '--initial-branch=main')
    git('add', '.')
    git('-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', '-c', 'commit.gpgsign=false', 'commit', '-m', 'one')
    shas[name] = git('rev-parse', 'HEAD')
  }
  const entry = (name: string, location: string, spec: string): { name: string; spec: string; source: 'git'; location: string; enabled: boolean } => ({ name, spec, source: 'git', location, enabled: true })

  beforeAll(async () => {
    repository('addon')
    repository('late', 'chain-late')
    repository('nojson')
    repository('dsh', undefined, undefined, 'dsh-only')
    // The ssh program of `GIT_SSH_COMMAND`: a repository named hang takes the connection and says nothing, gone and private answer as a host does.
    writeFileSync(script, `for last; do :; done
case "$last" in
  *gone.git*) echo "ERROR: Repository not found." >&2; exit 128;;
  *private.git*) echo "git@git.example.invalid: Permission denied (publickey)." >&2; exit 255;;
  *hang.git*) exec sleep 3600;;
esac
exec sh -c "$(printf '%s' "$last" | sed "s#'/#'${repositories}/#")"
`)
    svc = await fakeService()
    mkdirSync(home.agencyHome, { recursive: true })
    writeFileSync(join(home.agencyHome, SETTINGS_FILE), JSON.stringify({ serviceUrl: svc.url }))
    useIndex(home, await closedIndex())
    core = await startCore(home)
  })
  afterAll(async () => {
    await stopCore(core, 'SIGKILL')
    await svc?.close()
    for (const box of [home, ssh]) box.destroy()
  })

  it('the home signs in and has chain-addon from the account', async () => {
    svc.plugins = { revision: 1, plugins: [entry('chain-addon', origin('addon'), shas.addon!)] }
    expect((await login(home, svc)).status).toBe(0)
    await until(async () => (await verb(home, 'chain.addon')) ?? null, (answer) => answer !== null)
    expect(dependencies()).toEqual({ 'chain-addon': `${origin('addon')}#${shas.addon}` })
  })

  it('a list of entries it must not install: it stays signed in, answers status at once, installs the sound entry after the others, and keeps what it had', async () => {
    await stopCore(core)
    const before = dependencies()
    const wrong = entry('chain-hostile', origin('addon'), shas.addon!)
    svc.plugins = {
      revision: svc.plugins.revision + 1,
      plugins: [
        entry('chain-hang', origin('hang'), 'b'.repeat(40)), entry('chain-gone', origin('gone'), 'c'.repeat(40)), entry('chain-private', origin('private'), 'd'.repeat(40)),
        entry('chain-lost', origin('addon'), 'a'.repeat(40)), entry('chain-address', 'https://git.example.invalid/addon.git', shas.addon!), wrong,
        entry('chain-nojson', origin('nojson'), shas.nojson!), entry('dsh-only-plugin', origin('dsh'), shas.dsh!),
        entry('chain-addon', origin('addon'), shas.addon!), entry('chain-late', origin('late'), shas.late!),
      ],
    }
    core = await startCore(home)
    // While the first entry holds the sync for as long as the reader waits for it, status answers at once, signed in.
    const during = await status()
    expect(during.status).toBe(0)
    expect(during.out).toMatch(/^Signed in as /)
    expect(during.ms).toBeLessThan(3000)
    await waitFor(async () => 'chain-late' in dependencies() && /Plugins: (in sync|not in sync)/.test((await status()).out), 110_000)
    const done = await status()
    expect(done.status).toBe(0)
    expect(done.ms).toBeLessThan(3000)
    expect(done.out).toMatch(/^Signed in as /)
    expect(done.out).toContain('  chain-hang: did not install: the package.json at that commit could not be read (the repository did not answer within 60 s)\n')
    expect(done.out).toContain('  chain-gone: did not install: the package.json at that commit could not be read (git ls-remote failed: ERROR: Repository not found.)\n')
    expect(done.out).toContain('  chain-private: did not install: the package.json at that commit could not be read (git ls-remote failed: git@git.example.invalid: Permission denied (publickey).)\n')
    expect(done.out).toMatch(/\n {2}chain-lost: did not install: the package\.json at that commit could not be read \(git fetch failed: /)
    expect(done.out).toContain('  chain-address: did not install: the package.json at that commit could not be read (https://git.example.invalid/addon.git: not a repository address)\n')
    expect(done.out).toContain('  chain-hostile: did not install: the commit declares the package chain-addon, not chain-hostile\n')
    expect(done.out).toMatch(/\n {2}chain-nojson: did not install: the package\.json at that commit could not be read \(package\.json is not JSON: /)
    expect(done.out).toContain('  dsh-only-plugin: did not install: the commit declares a DSH plugin (dsh.bundle and no agency.bundle), which agency does not install\n')
    // Nothing it had was removed or replaced; only the sound entry came.
    expect(dependencies()).toEqual({ ...before, 'chain-late': `${origin('late')}#${shas.late}` })
    expect(await verb(home, 'chain.addon')).toEqual({ version: '1.0.0' })
    // The account keeps every entry: the owner of the account decides what is on it.
    expect(svc.plugins.plugins.map((listed) => listed.name)).toEqual(['chain-hang', 'chain-gone', 'chain-private', 'chain-lost', 'chain-address', 'chain-hostile', 'chain-nojson', 'dsh-only-plugin', 'chain-addon', 'chain-late'])
  }, 180_000)
})
