// Donors: Orca's catalog ("Trust comes from the catalog's address"; "The publisher is the repository owner, like a Go module path", stablyai/orca-community-plugins README; "Orca installs only the exact files listed here"); deepseek-ai/deepseek-harness@841f76d3 packages/boot/plugin-manager/src/install-spec.ts (`pinnedGitOrigin`, imported) and packages/util/plugin-market-index/src/index.ts (`marketInstallTarget`, imported).
// Changed: no donor decides a plugin's standing; this compares the repository and the commit, never the name, as the store's scope says.
import { pinnedGitOrigin } from '@agency-agency/plugin-manager'
import { marketInstallTarget, type MarketIndex } from '@agency-agency/plugin-market-index'

/** Where an installed or about-to-be-installed plugin stands. */
export type Standing = 'first-party' | 'listed' | 'third-party' | 'folder'

/** The owner whose listed repositories are first-party. */
export const FIRST_PARTY_OWNER = 'agency-agency'

/** The full commit a pinned Git spec names. */
export function pinnedCommit(spec: string): string | undefined {
  const hash = spec.indexOf('#')
  return spec.slice(hash + 1).split('&').find(part => !part.startsWith('path:'))?.toLowerCase()
}

/** GitHub names its owners and repositories without regard to letter case; other hosts are compared as written. */
export function comparable(origin: string): string {
  return origin.startsWith('github.com/') ? origin.toLowerCase() : origin
}

/**
 * Tell what a plugin is from where it came from.
 * @param source - the install spec or the `source` of an installed bundle.
 * @param index - agency's own index as parsed, or undefined when it could not be read (then nothing is listed).
 * @returns `folder` for a `link:` source; `first-party` when the repository and commit equal a version agency's index lists and the repository's owner is `agency-agency` (any letter case); `listed` when they equal such a version of another owner; else `third-party`.
 */
export function standingOf(source: string, index: MarketIndex | undefined): Standing {
  if (/^link:/i.test(source)) return 'folder'
  const origin = pinnedGitOrigin(source)?.replace(/^.*$/s, found => comparable(found))
  const commit = pinnedCommit(source)
  if (origin === undefined || commit === undefined || index === undefined) return 'third-party'
  for (const plugin of index.plugins) {
    for (const version of plugin.versions) {
      if (version.source.type !== 'git') continue
      const target = marketInstallTarget(plugin.name, version).spec
      if (comparable(pinnedGitOrigin(target) ?? '') !== origin || pinnedCommit(target) !== commit) continue
      // The origin is `host/owner/repo#directory`.
      return origin.split('/')[1]?.toLowerCase() === FIRST_PARTY_OWNER ? 'first-party' : 'listed'
    }
  }
  return 'third-party'
}
