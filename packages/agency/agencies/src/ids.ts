// Derived from mecattaf/dotfiles@15b1b4d6 (own), pkgs/scheduled/src/lib/ids.mjs
// Changed: TypeScript port; kept agencyId with POSIX separator normalization, added MASTER and agencyOf, dropped scheduled-item helpers; both compare resolved paths, as the donor's doc says.
import { relative, resolve, sep } from 'node:path'

export const MASTER = 'master'

/**
 * Compute the agency id for the agency rooted at `root`.
 * Returns `'master'` when `root` resolves to `home`, else the POSIX relative path from `home` to `root`.
 */
export function agencyId(root: string, home: string): string {
  const from = resolve(home)
  const to = resolve(root)
  if (to === from) return MASTER
  return relative(from, to).split(sep).join('/')
}

/**
 * Return the agency with the longest `root` that equals or contains `targetPath`, or `undefined`.
 * Paths are compared after `path.resolve`, so `..`, `.` and repeated separators are settled first; symbolic links are
 * not followed here (the `agencies` service's `of` resolves them before it calls this).
 */
export function agencyOf<T extends { root: string }>(targetPath: string, agencies: readonly T[]): T | undefined {
  const target = resolve(targetPath)
  let best: T | undefined
  let bestLength = -1
  for (const agency of agencies) {
    const root = resolve(agency.root)
    const prefix = root.endsWith(sep) ? root : root + sep
    if ((target === root || target.startsWith(prefix)) && root.length > bestLength) {
      best = agency
      bestLength = root.length
    }
  }
  return best
}
