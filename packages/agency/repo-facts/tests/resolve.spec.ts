// Donors: deepseek-ai/deepseek-harness@841f76d3 apps/plugin-market-generator/tests/git.spec.ts (repositories built in a scratch folder, tags and annotated tags read through `ls-remote`, a moved tag); Orca's ref rule (newest version tag, else the default branch).
import net from 'node:net'
import { chmodSync, existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { expect, it, vi } from 'vitest'
import { RepoFactsError, parseAddress, printable, resolveRef } from '../src/index.ts'
import { FILE, onCleanup, repository, routeAddresses, scratch, serve } from './support.ts'

const ADDRESS = 'https://git.example/team/plugin'
const GIT = { timeout: 60000 }

function fixture() {
  const repo = repository()
  repo.write({ 'package.json': '{"name":"p","version":"1.0.0"}' })
  routeAddresses({ [ADDRESS]: repo, 'https://github.com/team/plugin': repo })
  return repo
}

it('takes the head of the default branch when there are no tags, naming a default branch that is not main', GIT, async () => {
  const repo = repository()
  repo.git(['checkout', '--quiet', '-b', 'trunk'])
  repo.write({ a: '1' })
  const commit = repo.commit()
  routeAddresses({ [ADDRESS]: repo })
  const resolved = await resolveRef(ADDRESS, undefined, FILE)
  expect(resolved).toMatchObject({ commit, kind: 'head', ref: 'trunk', spec: `git+${ADDRESS}.git#${commit}` })
})

it('takes the newest SemVer tag by version order, not by name or time', GIT, async () => {
  const repo = fixture()
  const first = repo.commit()
  repo.git(['tag', 'v1.9.0'])
  repo.write({ a: '2' })
  const second = repo.commit()
  repo.git(['tag', '1.10.0'])
  repo.write({ a: '3' })
  repo.commit()
  repo.git(['tag', 'not-a-version'])
  repo.git(['tag', 'v1.11'])
  repo.git(['tag', 'name@2.0.0'])
  const resolved = await resolveRef(ADDRESS, undefined, FILE)
  expect(resolved).toMatchObject({ commit: second, kind: 'tag', ref: '1.10.0' })
  expect(first).not.toBe(second)
})

it('prefers a release to a newer prerelease, and takes a prerelease when there is no release', GIT, async () => {
  const repo = fixture()
  const release = repo.commit()
  repo.git(['tag', 'v1.0.0'])
  repo.write({ a: '2' })
  const pre = repo.commit()
  repo.git(['tag', 'v2.0.0-rc.1'])
  expect(await resolveRef(ADDRESS, undefined, FILE)).toMatchObject({ commit: release, ref: 'v1.0.0' })
  repo.git(['tag', '--delete', 'v1.0.0'])
  expect(await resolveRef(ADDRESS, undefined, FILE)).toMatchObject({ commit: pre, ref: 'v2.0.0-rc.1' })
})

it('peels an annotated tag to its commit and follows a tag that moved', GIT, async () => {
  const repo = fixture()
  const first = repo.commit()
  repo.git(['tag', '-a', 'v1.0.0', '-m', 'release'])
  expect((await resolveRef(ADDRESS, undefined, FILE)).commit).toBe(first)
  repo.write({ a: '2' })
  const second = repo.commit()
  repo.git(['tag', '-f', '-a', 'v1.0.0', '-m', 'moved'])
  const moved = await resolveRef(ADDRESS, undefined, FILE)
  expect(moved).toMatchObject({ commit: second, kind: 'tag' })
})

it('resolves a named tag, then a named branch, and a tag wins over a branch of the same name', GIT, async () => {
  const repo = fixture()
  const first = repo.commit()
  repo.git(['tag', 'v1.0.0'])
  repo.git(['checkout', '--quiet', '-b', 'feature/x'])
  repo.write({ a: '2' })
  const second = repo.commit()
  repo.git(['branch', 'v1.0.0'])
  expect(await resolveRef(ADDRESS, 'v1.0.0', FILE)).toMatchObject({ commit: first, kind: 'tag' })
  expect(await resolveRef(`${ADDRESS}#feature/x`, undefined, FILE)).toMatchObject({ commit: second, kind: 'branch', ref: 'feature/x' })
  expect(await resolveRef(ADDRESS, 'main', FILE)).toMatchObject({ commit: first, kind: 'branch' })
})

it('returns a full commit as given, with no repository read, and refuses a short one', GIT, async () => {
  const repo = fixture()
  const commit = repo.commit()
  expect(await resolveRef(ADDRESS, commit.toUpperCase(), { transports: [] })).toMatchObject({ commit, kind: 'commit', ref: commit })
  const short = await resolveRef(ADDRESS, commit.slice(0, 7), FILE).catch((error: unknown) => error)
  expect(short).toBeInstanceOf(RepoFactsError)
  expect(short).toMatchObject({ code: 'short-commit' })
  expect((short as Error).message).toContain('full 40-character commit')
})

it('says a ref is not found, and a repository that cannot be read', GIT, async () => {
  const repo = fixture()
  repo.commit()
  await expect(resolveRef(ADDRESS, 'nope', FILE)).rejects.toMatchObject({ code: 'ref-not-found' })
  await expect(resolveRef('https://git.example/team/missing', undefined, FILE)).rejects.toMatchObject({ code: 'git-failed' })
})

it('refuses every transport but the allowed ones, so a file repository is not read by default', GIT, async () => {
  const repo = fixture()
  repo.commit()
  await expect(resolveRef(ADDRESS)).rejects.toMatchObject({ code: 'git-failed' })
})

it('accepts the spellings of an address and pins as github: or git+https:', () => {
  const commit = 'a'.repeat(40)
  const pins: Record<string, [string, string | undefined]> = {
    'agency-agency/example-plugin': [`github:agency-agency/example-plugin#${commit}`, undefined],
    'agency-agency/example-plugin@main': [`github:agency-agency/example-plugin#${commit}`, 'main'],
    'agency-agency/example-plugin#v1.2.3': [`github:agency-agency/example-plugin#${commit}`, 'v1.2.3'],
    'o/r@feature/x': [`github:o/r#${commit}`, 'feature/x'],
    'github:o/r': [`github:o/r#${commit}`, undefined],
    'github:o/r#dev': [`github:o/r#${commit}`, 'dev'],
    'https://github.com/o/r': [`github:o/r#${commit}`, undefined],
    'https://GitHub.com/o/r.git#v1.0.0': [`github:o/r#${commit}`, 'v1.0.0'],
    'git+https://github.com/o/r.git#dev': [`github:o/r#${commit}`, 'dev'],
    'https://gitlab.example/group/sub/r': [`git+https://gitlab.example/group/sub/r.git#${commit}`, undefined],
    'git+https://gitlab.example/o/r.git#v1.0.0': [`git+https://gitlab.example/o/r.git#${commit}`, 'v1.0.0'],
    'git+ssh://git@host.example/o/r.git#dev': [`git+ssh://git@host.example/o/r.git#${commit}`, 'dev'],
  }
  for (const [text, [pin, ref]] of Object.entries(pins)) {
    const parsed = parseAddress(text)
    expect(parsed?.pin(commit), text).toBe(pin)
    expect(parsed?.ref, text).toBe(ref)
  }
  expect(parseAddress('github:O/R')?.url).toBe('https://github.com/O/R.git')
  // Git reads an https repository at the very address the plugin manager installs it from, `.git` included (GitLab redirects without it).
  for (const text of ['https://gitlab.example/group/sub/r', 'HTTPS://Host.example/O/R', 'https://host.example/a/b/../../o/r', 'https://host.example\\other.example/o/r', 'https://host.example/o/r x', 'https://host.example:8443/o/r/']) {
    const parsed = parseAddress(text)
    expect(`git+${parsed?.url ?? ''}#${commit}`, text).toBe(parsed?.pin(commit))
  }
  expect(parseAddress('https://gitlab.example/group/sub/r')?.url).toBe('https://gitlab.example/group/sub/r.git')
})

it('leaves registry names, tarballs and folders alone, and refuses the addresses it cannot use', () => {
  for (const text of ['left-pad', '@scope/pkg', '@scope/pkg@1.0.0', './local/dir', '/abs/dir', 'https://x.example/a.tgz', 'https://x.example/dist/a.tar.gz', 'https://host.example/onlyone', 'link:/abs', 'http://example.com/o/r', 'file:///x']) {
    expect(parseAddress(text), text).toBeUndefined()
  }
  for (const text of [
    'github:o/r#semver:^1.0.0', 'o/r#a&path:/x', 'https://user:pw@host.example/o/r', 'https://host.example/o/r?x=1',
    'github:o/r::x', 'github:../r', 'github:o@other.example/r', 'github:o/r?x', 'github:-o/r',
  ]) {
    expect(() => parseAddress(text), text).toThrow(RepoFactsError)
  }
})

it('says that a URL takes its ref after #, for a URL written with the short form\'s @ref', () => {
  expect(() => parseAddress('https://git.example.invalid/acme/addon@v1.0.0')).toThrow('https://git.example.invalid/acme/addon@v1.0.0: a URL takes its ref after #, as in https://git.example.invalid/acme/addon#v1.0.0')
  expect(() => parseAddress('git+https://github.com/o/r@main')).toThrow('a URL takes its ref after #, as in https://github.com/o/r#main')
  expect(parseAddress('https://git.example.invalid/acme/addon#v1.0.0')).toMatchObject({ url: 'https://git.example.invalid/acme/addon.git', ref: 'v1.0.0' })
})

it('says a host that does not finish within the deadline did not, and stops Git there with the helper it started', GIT, async () => {
  // A host that takes the connection and never answers.
  const connections: net.Socket[] = []
  const open = new Set<net.Socket>()
  const silent = net.createServer((socket) => {
    connections.push(socket)
    open.add(socket)
    // Read and drop what comes, so the end of the connection is seen.
    socket.resume()
    socket.on('close', () => { open.delete(socket) })
  })
  await new Promise<void>((resolve) => { silent.listen(0, '127.0.0.1', resolve) })
  onCleanup(() => new Promise<void>((resolve) => { for (const socket of open) socket.destroy(); silent.close(() => { resolve() }) }))
  const address = `https://127.0.0.1:${String((silent.address() as net.AddressInfo).port)}/o/r`
  await expect(resolveRef(address, undefined, { timeoutMs: 1000 })).rejects.toMatchObject({ code: 'git-failed', message: 'git ls-remote failed: it did not finish within 1000 ms' })
  expect(connections.length).toBeGreaterThan(0)
  // Git's https helper held the connection; it is gone with Git, so the host sees the connection closed.
  await vi.waitFor(() => { expect(open.size).toBe(0) }, { timeout: 10000 })
})

/** The pids of processes that still carry `mark` in their environment, which every child of a Git command copies; Linux, where /proc says, and none elsewhere. */
function carrying(mark: string): number[] {
  if (!existsSync('/proc/self/environ')) return []
  const found: number[] = []
  for (const entry of readdirSync('/proc')) {
    if (!/^\d+$/u.test(entry) || Number(entry) === process.pid) continue
    try { if (readFileSync(`/proc/${entry}/environ`, 'latin1').includes(mark)) found.push(Number(entry)) } catch { /* it ended, or is not ours */ }
  }
  return found
}

/** Whether a process of that id is there. */
function alive(pid: number): boolean {
  try { process.kill(pid, 0); return true } catch (error) { return (error as NodeJS.ErrnoException).code === 'EPERM' }
}

it('leaves no ssh running when a read over ssh passes its deadline: the program Git started and what that started are gone', GIT, async () => {
  // An ssh that connects to nothing and never returns, as one waiting on a dead host does; it records its own id and its child's.
  const folder = scratch()
  const mark = `AGENCY_TEST_MARK=${String(process.pid)}-${String(Date.now())}`
  const pids = join(folder, 'pids')
  const hang = join(folder, 'ssh-hangs')
  writeFileSync(hang, `#!/bin/sh\necho "$$" >> "${pids}"\nsleep 300 &\necho "$!" >> "${pids}"\nwait\n`)
  chmodSync(hang, 0o755)
  vi.stubEnv('GIT_SSH_COMMAND', hang)
  vi.stubEnv('AGENCY_TEST_MARK', mark)
  onCleanup(() => { vi.unstubAllEnvs() })
  await expect(resolveRef('git+ssh://git@host.example/o/r.git', undefined, { timeoutMs: 1000 })).rejects.toMatchObject({ code: 'git-failed', message: 'git ls-remote failed: it did not finish within 1000 ms' })
  const started = readFileSync(pids, 'utf8').split('\n').filter(line => line !== '').map(Number)
  // The scripted ssh ran, and so did what it started.
  expect(started).toHaveLength(2)
  await vi.waitFor(() => { expect(started.filter(alive)).toEqual([]) }, { timeout: 10000 })
  await vi.waitFor(() => { expect(carrying(mark)).toEqual([]) }, { timeout: 10000 })
})

it('leaves no git, git-remote-https or ssh running when a read from a host that never answers passes its deadline', GIT, async () => {
  const silent = net.createServer((socket) => { socket.resume() })
  await new Promise<void>((resolve) => { silent.listen(0, '127.0.0.1', resolve) })
  const sockets = new Set<net.Socket>()
  silent.on('connection', (socket) => { sockets.add(socket); socket.once('close', () => { sockets.delete(socket) }) })
  onCleanup(() => new Promise<void>((resolve) => { for (const socket of sockets) socket.destroy(); silent.close(() => { resolve() }) }))
  const mark = `AGENCY_TEST_MARK=${String(process.pid)}-${String(Date.now())}`
  vi.stubEnv('AGENCY_TEST_MARK', mark)
  onCleanup(() => { vi.unstubAllEnvs() })
  const address = `https://127.0.0.1:${String((silent.address() as net.AddressInfo).port)}/o/r`
  await expect(resolveRef(address, undefined, { timeoutMs: 1000 })).rejects.toMatchObject({ code: 'git-failed', message: 'git ls-remote failed: it did not finish within 1000 ms' })
  await vi.waitFor(() => { expect(carrying(mark)).toEqual([]) }, { timeout: 10000 })
})

it('says what a refused credential prompt means: the repository does not exist, or it is private', GIT, async () => {
  // A host that asks for credentials, as GitHub does for a repository that does not exist.
  const served = await serve((_request, response) => { response.writeHead(401, { 'www-authenticate': 'Basic realm="git"' }).end() })
  const home = scratch()
  writeFileSync(join(home, '.gitconfig'), `[url "${served.url}/"]\n\tinsteadOf = https://git.example/\n`)
  vi.stubEnv('HOME', home)
  vi.stubEnv('XDG_CONFIG_HOME', home)
  onCleanup(() => { vi.unstubAllEnvs() })
  const refused = resolveRef('https://git.example/team/missing', undefined, { transports: ['https', 'http'], timeoutMs: 30000 })
  await expect(refused).rejects.toMatchObject({ code: 'git-failed' })
  await expect(refused).rejects.toThrow(/terminal prompts disabled \(the repository does not exist, or it is private and Git has no credentials for it; agency never asks for them\)$/)
})

it('writes out what would act on a terminal: control, format and separator characters', () => {
  expect(printable('plain text, ünïcode and emoji \u{1F600} stay')).toBe('plain text, ünïcode and emoji \u{1F600} stay')
  expect(printable('a\u001b[2Jb\nc\rd\te\u0085f\u009bg')).toBe('a\\u001b[2Jb\\u000ac\\u000dd\\u0009e\\u0085f\\u009bg')
  expect(printable('x\u202ey\u2066z\u200bw\u2028v\u2029u\u{e0041}')).toBe('x\\u202ey\\u2066z\\u200bw\\u2028v\\u2029u\\u{e0041}')
})
