// Donors: deepseek-ai/deepseek-harness@841f76d3 packages/boot/app-boot/src/profile-compatibility.ts (`readProfileCompatibility`, `setProfileVersionExemption`: one JSON file of the profile, keyed by package, written atomically under its own lock) and lazy.nvim lua/lazy/manage/git.lua `get_target` (an installed plugin with a branch moves to the tip of that branch).
// Changed: the file is `git-branches.json` and keeps, for a package installed from a branch, the branch beside the pinned spec it was installed as, since the profile's package.json saves the commit alone. A record counts only while the installed copy is that repository at that commit, so one left behind by a removal or by an install that did not go through these verbs says nothing about another copy. A file that cannot be read holds no record: a branch is asked for again, nothing else depends on it.
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { withFileLock, writeFileAtomic } from '@agency-agency/atomic-write'
import { pinnedGitOrigin } from '@agency-agency/plugin-manager'
import { comparable, pinnedCommit } from '@agency-agency/repo-facts'

/** The file, in the profile's directory. */
export const BRANCHES_FILENAME = 'git-branches.json'

interface Followed {
  /** The Git spec installed, pinned to its commit. */
  readonly source: string
  readonly branch: string
}

/** Whether two Git specs pin the same commit of the same repository directory, whichever form each is written in. */
export function samePin(left: string, right: string): boolean {
  const [from, to] = [pinnedGitOrigin(left), pinnedGitOrigin(right)]
  return from !== undefined && to !== undefined && comparable(from) === comparable(to) && pinnedCommit(left) === pinnedCommit(right)
}

function readAll(profileDir: string): Record<string, Followed> {
  let read: unknown
  try { read = JSON.parse(readFileSync(join(profileDir, BRANCHES_FILENAME), 'utf8')) } catch { return {} }
  if (typeof read !== 'object' || read === null || Array.isArray(read)) return {}
  return Object.fromEntries(Object.entries(read).filter(([, value]: [string, Partial<Followed> | null]) =>
    typeof value?.source === 'string' && typeof value.branch === 'string' && value.branch !== '')) as Record<string, Followed>
}

/**
 * The branch an installed bundle follows.
 * @param profileDir - the profile's directory.
 * @param name - the package name.
 * @param source - the Git spec the profile saved for it.
 * @returns the branch it was installed from, or undefined when none is recorded for that commit.
 */
export function followedBranch(profileDir: string, name: string, source: string): string | undefined {
  const all = readAll(profileDir)
  const found = Object.hasOwn(all, name) ? all[name] : undefined
  return found !== undefined && samePin(found.source, source) ? found.branch : undefined
}

/**
 * Record the branch a bundle was installed from, or that it follows none.
 * @param profileDir - the profile's directory.
 * @param name - the package name.
 * @param followed - the pinned spec installed and its branch; undefined takes the record out.
 */
export async function recordBranch(profileDir: string, name: string, followed: Followed | undefined): Promise<void> {
  if (followed === undefined && !Object.hasOwn(readAll(profileDir), name)) return
  const file = join(profileDir, BRANCHES_FILENAME)
  await withFileLock(file, async () => {
    const { [name]: _replaced, ...others } = readAll(profileDir)
    await writeFileAtomic(file, `${JSON.stringify(followed === undefined ? others : { ...others, [name]: followed }, undefined, 2)}\n`, { mode: 0o600 })
  })
}
