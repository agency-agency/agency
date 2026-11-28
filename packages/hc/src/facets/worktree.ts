// Derived from devswha/ovis@741a7f1d (MIT), server/herdr-core/worktrees.ts
// Changed: git runs through `machine.exec` (the `HcExec` facet), never on this machine's own process table, so it runs where the core
// does; the listing parser and the repository identity (`parseCheckouts`, `repositoryOf`) are kept, without Ovis's local realpath
// (paths compare as git writes them, symlinks resolved); `add` and `remove` are new (`remove` keeps what DSH's worktree removal
// keeps: a detached HEAD, another branch), and the `~/.herdr` default folder, the label and the workspace facts are dropped.
// herdr-core 0.1.22 has no worktree method (its schema has `machine.exec` and nothing for git), so argv git is what hc offers.
import { basename, isAbsolute } from 'node:path'
import { hcError } from '../port.ts'
import type { HcExec } from './exec.ts'

/** One checkout of a repository, as `git worktree list --porcelain` says it; the first is the repository's own. */
export interface HcCheckout { path: string; branch: string | null; bare: boolean; detached: boolean; prunable: boolean }

/** A repository as git names it: its common directory, its own checkout, and every checkout it has. */
export interface HcRepository {
  /** The common git directory: the identity of the repository, the same from every one of its checkouts. */
  key: string
  name: string
  /** The repository's own checkout (the first one listed). */
  root: string
  /** The checkout the asked folder is in. */
  checkout: string
  checkouts: HcCheckout[]
}

/** How `remove` ended: taken away, already gone from git's list, or left as it is with the reason. */
export type HcRemoved = { state: 'removed' } | { state: 'gone' } | { state: 'kept'; why: string }

/**
 * Git checkouts of a repository on the core's machine. A `path` is absolute and written as git writes it, with no symlink in it:
 * git resolves the path it is given, so a path through a symlink is never found in its list again.
 */
export interface HcWorktrees {
  /** The repository `folder` is in and its checkouts. @throws HcPortError `invalid_params` for a folder outside git, or git older than 2.31. */
  repository(folder: string): Promise<HcRepository>
  /**
   * Makes the checkout `path` of the repository at `repo` on `branch`: a new branch from the repository's HEAD, or the branch as
   * it is when it exists (so a checkout removed earlier is made again with its commits). A checkout already at `path` on that
   * branch is returned as it is, so a relaunch finds its own; one whose folder is gone is made again.
   * @throws HcPortError `invalid_params` when `path` is relative, holds a checkout of this repository on another branch, or git refuses.
   */
  add(req: { repo: string; path: string; branch: string }): Promise<HcCheckout>
  /**
   * Removes the checkout `path` of `branch` without `--force`. It is kept, with the reason, when its HEAD is detached or on
   * another branch (commits made there may be on no branch of `repo`), or when git refuses (uncommitted or untracked files, a
   * lock). The branch and its commits stay in the repository either way, and no other checkout's record is touched.
   */
  remove(req: { repo: string; path: string; branch: string }): Promise<HcRemoved>
}

/**
 * `git worktree list --porcelain`: one block per checkout, the repository's own first. Its lines end in NUL with `-z` and in a
 * newline without it (`end`). Git writes a path as it is in both, so only a path with a newline in it needs `-z`.
 */
export function parseCheckouts(porcelain: string, end: '\0' | '\n' = '\0'): HcCheckout[] {
  const checkouts: HcCheckout[] = []
  for (const block of porcelain.split(end === '\0' ? /\0\0+/u : /\n\n+/u)) {
    const lines = block.split(end).filter(line => line !== '')
    const path = lines.find(line => line.startsWith('worktree '))?.slice('worktree '.length)
    if (!path) continue
    const branch = lines.find(line => line.startsWith('branch '))?.slice('branch '.length).replace(/^refs\/heads\//u, '') ?? null
    checkouts.push({ path, branch, bare: lines.includes('bare'), detached: lines.includes('detached'),
      prunable: lines.some(line => line === 'prunable' || line.startsWith('prunable ')) })
  }
  return checkouts
}

const GIT_ENV = { GIT_TERMINAL_PROMPT: '0', LC_ALL: 'C' }
/** `git worktree add` or `remove` on a large checkout can take well over a few seconds (herdr's client waits 60 s). */
const GIT_TIMEOUT_S = 55
const text = (bytes: Uint8Array): string => Buffer.from(bytes).toString('utf8')

/** The worktree facet over one `machine.exec` (the `on` machine is the exec's own). */
export function createHcWorktrees(exec: HcExec, options: { on?: string } = {}): HcWorktrees {
  // A git that does not answer is no refusal of the request: its error is not `invalid_params`, so a caller tries again.
  const git = async (cwd: string, args: string[]): Promise<{ ok: boolean; stdout: string; stderr: string }> => {
    const done = await exec({ argv: ['git', ...args], cwd, env: GIT_ENV, timeoutS: GIT_TIMEOUT_S, ...options.on !== undefined ? { on: options.on } : {} })
    if (done.timedOut) throw hcError('io', `git ${args[0]} did not answer in ${GIT_TIMEOUT_S} s`, { method: 'machine.exec' })
    return { ok: done.code === 0, stdout: text(done.stdout), stderr: text(done.stderr).trim() }
  }
  const refused = (message: string): Error => hcError('invalid_params', message, { method: 'machine.exec' })
  const absolute = (path: string): string => { if (!isAbsolute(path)) throw refused(`checkout path ${path} is not absolute`); return path }

  async function repository(folder: string): Promise<HcRepository> {
    const where = await git(folder, ['rev-parse', '--path-format=absolute', '--show-toplevel', '--git-common-dir'])
    const [top, common] = where.stdout.split('\n')
    if (!where.ok || !top || !common) throw refused(`${folder} is not in a git worktree`)
    // git before 2.31 knows no --path-format and writes the switch back as its first line, so the answers would be read one line off
    if (!isAbsolute(top) || !isAbsolute(common)) throw refused('git on this machine is older than 2.31, which worktrees here need')
    let listed = await git(folder, ['worktree', 'list', '--porcelain', '-z'])
    // git before 2.36 knows no -z and answers with its usage: it lists by line
    const byLine = !listed.ok && /\bunknown switch\b/u.test(listed.stderr)
    if (byLine) listed = await git(folder, ['worktree', 'list', '--porcelain'])
    if (!listed.ok) throw refused(listed.stderr || 'git worktree list failed')
    const checkouts = parseCheckouts(listed.stdout, byLine ? '\n' : '\0')
    const root = checkouts[0]?.path ?? top
    return { key: common, name: basename(root), root, checkout: top, checkouts }
  }

  return {
    repository,
    async add({ repo, path, branch }) {
      absolute(path)
      const found = await repository(repo)
      const here = found.checkouts.find(checkout => checkout.path === path)
      if (here) {
        if (here.branch !== branch) throw refused(`${path} is a checkout of ${found.name} on ${here.branch ?? 'a detached HEAD'}, not ${branch}`)
        if (!here.prunable) return here
        // Its folder is gone (removed by hand, or a temporary directory emptied at boot): its record goes, and it is made again.
        const dropped = await git(found.root, ['worktree', 'remove', '--', path])
        if (!dropped.ok) throw refused(dropped.stderr || `git worktree remove ${path} failed`)
      }
      const known = (await git(found.root, ['rev-parse', '--verify', '--quiet', `refs/heads/${branch}`])).ok
      const made = await git(found.root, known ? ['worktree', 'add', '--', path, branch] : ['worktree', 'add', '-b', branch, '--', path])
      if (!made.ok) throw refused(made.stderr || `git worktree add ${path} failed`)
      return { path, branch, bare: false, detached: false, prunable: false }
    },
    async remove({ repo, path, branch }) {
      absolute(path)
      const found = await repository(repo)
      const here = found.checkouts.find(checkout => checkout.path === path)
      if (!here) return { state: 'gone' }
      if (here.detached) return { state: 'kept', why: `its HEAD is detached, so commits made there may be on no branch of ${found.name}` }
      if (here.branch !== branch) return { state: 'kept', why: `it is on ${here.branch ?? 'no branch'}, not ${branch}` }
      const done = await git(found.root, ['worktree', 'remove', '--', path])
      return done.ok ? { state: 'removed' } : { state: 'kept', why: done.stderr || `git worktree remove ${path} failed` }
    },
  }
}
