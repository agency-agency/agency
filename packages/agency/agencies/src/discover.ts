// Derived from mecattaf/dotfiles@15b1b4d6 (own), pkgs/scheduled/src/lib/discover.mjs
// Changed: TypeScript port using node:fs/promises; discovers agencies only (item/stem scanning removed), uses lstat for .agency, returns string[] unreadable.
import type { Dirent, Stats } from 'node:fs'
import { lstat, readdir, realpath } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { MASTER, agencyId } from './ids.ts'

export interface Agency {
  id: string
  root: string
  dir: string
}

export interface AgencyProblem {
  severity: 'error' | 'warning'
  code: string
  message: string
  path: string
}

function isAbsentError(err: unknown): boolean {
  const code = (err as NodeJS.ErrnoException | null | undefined)?.code
  return code === 'ENOENT' || code === 'ENOTDIR'
}

async function lstatDirectory(targetPath: string): Promise<Stats | undefined> {
  try {
    const st = await lstat(targetPath)
    return st.isDirectory() ? st : undefined
  } catch {
    return undefined
  }
}

function checkOwnership(st: Stats, targetPath: string, expectedUid: number): AgencyProblem | undefined {
  if (st.uid !== expectedUid) {
    return {
      severity: 'error',
      code: 'ownership',
      message: `Ownership mismatch for ${targetPath}: expected uid ${expectedUid}, got ${st.uid}`,
      path: targetPath,
    }
  }
  if ((st.mode & 0o022) !== 0) {
    return {
      severity: 'error',
      code: 'ownership',
      message: `Permissions too permissive for ${targetPath}: mode ${(st.mode & 0o777).toString(8)} is group- or world-writable`,
      path: targetPath,
    }
  }
  return undefined
}

/**
 * Walk the directory tree rooted at `options.home` (default `os.homedir()`) up to depth 3
 * and discover `.agency` directories without reading inside them or following symlinks.
 */
export async function discoverAgencies(options?: {
  home?: string
  uid?: number
}): Promise<{ agencies: Agency[]; problems: AgencyProblem[]; unreadable: string[] }> {
  const expectedUid = options?.uid ?? process.getuid?.() ?? 1000
  const realHome = await realpath(options?.home ?? homedir())

  const agencies: Agency[] = []
  const problems: AgencyProblem[] = []
  const unreadable: string[] = []

  async function walk(dir: string, depth: number): Promise<void> {
    if (depth <= 3) {
      const agencyDir = join(dir, '.agency')
      const st = await lstatDirectory(agencyDir)
      if (st) {
        const id = agencyId(dir, realHome)
        if (dir !== realHome && id === MASTER) {
          problems.push({
            severity: 'error',
            code: 'agency-name',
            message: 'Only ~ can be master agency',
            path: agencyDir,
          })
        } else {
          agencies.push({ id, root: dir, dir: agencyDir })
          const problem = checkOwnership(st, agencyDir, expectedUid)
          if (problem) problems.push(problem)
        }
      }
    }

    if (depth >= 4) return

    let entries: Dirent[]
    try {
      entries = await readdir(dir, { withFileTypes: true })
    } catch (err) {
      if (!isAbsentError(err)) {
        unreadable.push(dir)
      }
      return
    }

    entries.sort((a, b) => a.name.localeCompare(b.name))

    for (const ent of entries) {
      if (ent.name.startsWith('.') || ent.name === 'node_modules') continue
      if (ent.isSymbolicLink() || !ent.isDirectory()) continue
      await walk(join(dir, ent.name), depth + 1)
    }
  }

  await walk(realHome, 0)
  agencies.sort((a, b) => a.id.localeCompare(b.id))

  return { agencies, problems, unreadable }
}
