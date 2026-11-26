// Derived from mecattaf/dotfiles@15b1b4d6 (own), pkgs/scheduled/src/lib/ids.mjs
// Changed: TypeScript port; kept agencyId with POSIX separator normalization, added MASTER and agencyOf, dropped scheduled-item helpers.
import { relative, sep } from 'node:path'

export const MASTER = 'master'

/**
 * Compute the agency id for the agency rooted at `root`.
 * Returns `'master'` when `root === home`, else the POSIX relative path from `home` to `root`.
 */
export function agencyId(root: string, home: string): string {
  if (root === home) return MASTER
  return relative(home, root).split(sep).join('/')
}

/**
 * Return the agency with the longest `root` that equals or contains `targetPath`, or `undefined`.
 */
export function agencyOf<T extends { root: string }>(targetPath: string, agencies: readonly T[]): T | undefined {
  let best: T | undefined
  for (const agency of agencies) {
    const prefix = agency.root.endsWith('/') || agency.root.endsWith(sep)
      ? agency.root
      : agency.root + sep
    if (targetPath === agency.root || targetPath.startsWith(prefix)) {
      if (!best || agency.root.length > best.root.length) {
        best = agency
      }
    }
  }
  return best
}
