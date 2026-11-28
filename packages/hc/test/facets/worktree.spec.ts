// The worktree facet (facets/worktree.ts) over a `machine.exec` that runs the argv it is given with the real git in a temporary
// repository, so the parser, the repository identity, `add` and `remove` are checked against what git answers; the argv itself and
// the `on` machine are checked against a recorded exec.
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { HcExec, HcExecRequest } from '../../src/facets/exec.ts'
import { createHcWorktrees, parseCheckouts } from '../../src/facets/worktree.ts'

let root: string
let repo: string
beforeEach(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), 'agency-hc-worktree-')))
  repo = join(root, 'lab')
  mkdirSync(repo)
  for (const args of [['init', '-q', '-b', 'main'], ['config', 'user.email', 't@example.invalid'], ['config', 'user.name', 't'], ['commit', '-q', '--allow-empty', '-m', 'first']]) git(repo, args)
})
afterEach(() => { rmSync(root, { recursive: true, force: true }) })

function git(cwd: string, args: string[]) { return spawnSync('git', ['-C', cwd, ...args], { encoding: 'utf8' }) }
const bytes = (text: string) => new Uint8Array(Buffer.from(text))
/** A `machine.exec` that runs the request's argv here; `seen` holds every request. */
function localExec(seen: HcExecRequest[] = []): HcExec {
  return async req => {
    seen.push(req)
    const done = spawnSync(req.argv![0]!, req.argv!.slice(1), { cwd: req.cwd, env: { ...process.env, ...req.env }, encoding: 'buffer' })
    return { code: done.status, signal: null, stdout: new Uint8Array(done.stdout), stderr: new Uint8Array(done.stderr), ms: 1, timedOut: false, truncated: false }
  }
}

describe('parseCheckouts', () => {
  it('reads the branch, detached, bare and prunable fields of NUL- and newline-separated listings', () => {
    const nul = 'worktree /a\0HEAD 1\0branch refs/heads/main\0\0worktree /a wt\0HEAD 2\0detached\0\0worktree /gone\0HEAD 3\0branch refs/heads/x/y\0prunable gitdir file points to non-existent location\0\0'
    expect(parseCheckouts(nul)).toEqual([
      { path: '/a', branch: 'main', bare: false, detached: false, prunable: false },
      { path: '/a wt', branch: null, bare: false, detached: true, prunable: false },
      { path: '/gone', branch: 'x/y', bare: false, detached: false, prunable: true }])
    expect(parseCheckouts('worktree /b\nbare\n\nworktree /c\nbranch refs/heads/f\n', '\n').map(item => [item.path, item.bare, item.branch])).toEqual([['/b', true, null], ['/c', false, 'f']])
  })
})

describe('createHcWorktrees', () => {
  it('reads a repository from any of its folders and refuses a folder outside git', async () => {
    mkdirSync(join(repo, 'sub'))
    const worktrees = createHcWorktrees(localExec())
    const found = await worktrees.repository(join(repo, 'sub'))
    expect(found).toMatchObject({ name: 'lab', root: repo, checkout: repo, key: join(repo, '.git') })
    expect(found.checkouts.map(item => item.path)).toEqual([repo])
    await expect(worktrees.repository(root)).rejects.toMatchObject({ kind: 'invalid_params', message: expect.stringContaining('is not in a git worktree') })
  })

  it('adds a checkout on a new branch, and finds it again as its own', async () => {
    const worktrees = createHcWorktrees(localExec())
    const path = join(root, 'wt', 'one')
    expect(await worktrees.add({ repo, path, branch: 'agency/one' })).toMatchObject({ path, branch: 'agency/one' })
    expect(existsSync(join(path, '.git'))).toBe(true)
    expect(git(path, ['rev-parse', '--abbrev-ref', 'HEAD']).stdout.trim()).toBe('agency/one')
    expect(await worktrees.add({ repo, path, branch: 'agency/one' })).toMatchObject({ path, branch: 'agency/one' })
    expect((await worktrees.repository(path)).checkouts.map(item => item.path)).toEqual([repo, path])
    await expect(worktrees.add({ repo, path, branch: 'agency/other' })).rejects.toMatchObject({ kind: 'invalid_params', message: expect.stringContaining('not agency/other') })
  })

  it('takes a branch that exists as it is, so work committed before a removal is checked out again', async () => {
    const worktrees = createHcWorktrees(localExec())
    const path = join(root, 'wt', 'again')
    await worktrees.add({ repo, path, branch: 'agency/again' })
    writeFileSync(join(path, 'work.txt'), 'done\n')
    git(path, ['add', '.']); git(path, ['commit', '-q', '-m', 'work'])
    expect(await worktrees.remove({ repo, path, branch: 'agency/again' })).toEqual({ state: 'removed' })
    expect(existsSync(path)).toBe(false)
    await worktrees.add({ repo, path, branch: 'agency/again' })
    expect(existsSync(join(path, 'work.txt'))).toBe(true)
  })

  it('makes a checkout again whose folder is gone, from its branch with its commits', async () => {
    const worktrees = createHcWorktrees(localExec())
    const path = join(root, 'wt', 'emptied')
    await worktrees.add({ repo, path, branch: 'agency/emptied' })
    git(path, ['commit', '-q', '--allow-empty', '-m', 'kept on the branch'])
    rmSync(path, { recursive: true })
    expect((await worktrees.repository(repo)).checkouts.find(item => item.path === path)?.prunable).toBe(true)
    expect(await worktrees.add({ repo, path, branch: 'agency/emptied' })).toMatchObject({ path, prunable: false })
    expect(git(path, ['log', '-1', '--format=%s']).stdout.trim()).toBe('kept on the branch')
  })

  it('keeps a checkout with uncommitted work, says why, and drops the record of a folder removed by hand, then calls it gone', async () => {
    const worktrees = createHcWorktrees(localExec())
    const path = join(root, 'wt', 'dirty')
    await worktrees.add({ repo, path, branch: 'agency/dirty' })
    writeFileSync(join(path, 'loose.txt'), 'not committed\n')
    const kept = await worktrees.remove({ repo, path, branch: 'agency/dirty' })
    expect(kept).toMatchObject({ state: 'kept', why: expect.stringContaining('untracked') })
    expect(existsSync(join(path, 'loose.txt'))).toBe(true)
    rmSync(path, { recursive: true })
    expect(await worktrees.remove({ repo, path, branch: 'agency/dirty' })).toEqual({ state: 'removed' })
    expect(await worktrees.remove({ repo, path, branch: 'agency/dirty' })).toEqual({ state: 'gone' })
    expect((await worktrees.repository(repo)).checkouts.map(item => item.path)).toEqual([repo])
  })

  it('keeps a checkout whose HEAD left its branch, so a commit made there on no branch is not lost', async () => {
    const worktrees = createHcWorktrees(localExec())
    const path = join(root, 'wt', 'moved')
    await worktrees.add({ repo, path, branch: 'agency/moved' })
    git(path, ['checkout', '-q', '--detach'])
    git(path, ['commit', '-q', '--allow-empty', '-m', 'on no branch'])
    expect(await worktrees.remove({ repo, path, branch: 'agency/moved' })).toMatchObject({ state: 'kept', why: expect.stringContaining('detached') })
    git(path, ['switch', '-q', '-c', 'elsewhere'])
    expect(await worktrees.remove({ repo, path, branch: 'agency/moved' })).toEqual({ state: 'kept', why: 'it is on elsewhere, not agency/moved' })
    expect(existsSync(path)).toBe(true)
  })

  it('removes only its own checkout: the record of another checkout whose folder is gone stays', async () => {
    const worktrees = createHcWorktrees(localExec())
    const other = join(root, 'wt', 'other')
    git(repo, ['worktree', 'add', '-q', '-b', 'other', other])
    rmSync(other, { recursive: true })
    expect(await worktrees.remove({ repo, path: join(root, 'wt', 'never'), branch: 'agency/never' })).toEqual({ state: 'gone' })
    expect((await worktrees.repository(repo)).checkouts.map(item => [item.path, item.prunable])).toEqual([[repo, false], [other, true]])
  })

  it('refuses a relative checkout path, which git would read against its own directory', async () => {
    const worktrees = createHcWorktrees(localExec())
    await expect(worktrees.add({ repo, path: 'wt/rel', branch: 'agency/rel' })).rejects.toMatchObject({ kind: 'invalid_params', message: expect.stringContaining('not absolute') })
    await expect(worktrees.remove({ repo, path: 'wt/rel', branch: 'agency/rel' })).rejects.toMatchObject({ kind: 'invalid_params' })
    expect(existsSync(join(repo, 'wt'))).toBe(false)
  })

  it('runs git as argv in the repository, with no prompt, on the machine it was given', async () => {
    const seen: HcExecRequest[] = []
    await createHcWorktrees(localExec(seen), { on: 'far' }).add({ repo, path: join(root, 'wt', 'argv'), branch: 'agency/argv' })
    expect(seen.every(req => req.on === 'far' && req.argv![0] === 'git' && req.line === undefined && req.env?.GIT_TERMINAL_PROMPT === '0')).toBe(true)
    expect(seen.at(-1)).toMatchObject({ argv: ['git', 'worktree', 'add', '-b', 'agency/argv', '--', join(root, 'wt', 'argv')], cwd: repo })
  })

  it('lists by line where git knows no -z (before 2.36), and refuses a git that knows no --path-format (before 2.31)', async () => {
    const answers = (rev: string, z: { code: number; stderr: string; stdout?: string }): HcExec => async req => {
      const args = req.argv!.slice(1)
      const out = args[0] === 'rev-parse' ? { code: 0, stdout: rev, stderr: '' }
        : args.includes('-z') ? { stdout: '', ...z } : { code: 0, stdout: 'worktree /srv/lab\nbranch refs/heads/main\n\nworktree /srv/lab wt\ndetached\n', stderr: '' }
      return { code: out.code, signal: null, stdout: bytes(out.stdout), stderr: bytes(out.stderr), ms: 1, timedOut: false, truncated: false }
    }
    const old = createHcWorktrees(answers('/srv/lab\n/srv/lab/.git\n', { code: 129, stderr: 'error: unknown switch `z\'' }))
    expect((await old.repository('/srv/lab')).checkouts).toEqual([
      { path: '/srv/lab', branch: 'main', bare: false, detached: false, prunable: false },
      { path: '/srv/lab wt', branch: null, bare: false, detached: true, prunable: false }])
    const older = createHcWorktrees(answers('--path-format=absolute\n/srv/lab\n', { code: 0, stderr: '' }))
    await expect(older.repository('/srv/lab')).rejects.toMatchObject({ kind: 'invalid_params', message: expect.stringContaining('older than 2.31') })
  })

  it('names an exec that timed out as git not answering, which is no refusal of the request', async () => {
    const exec: HcExec = async () => ({ code: null, signal: 9, stdout: bytes(''), stderr: bytes(''), ms: 1, timedOut: true, truncated: false })
    await expect(createHcWorktrees(exec).repository(repo)).rejects.toMatchObject({ kind: 'io', message: 'git rev-parse did not answer in 55 s' })
  })
})
