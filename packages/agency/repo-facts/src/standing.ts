// Donors: Orca's catalog ("Trust comes from the catalog's address"; "The publisher is the repository owner, like a Go module path", stablyai/orca-community-plugins README; "Orca installs only the exact files listed here"); deepseek-ai/deepseek-harness@841f76d3 packages/boot/plugin-manager/src/install-spec.ts (`pinnedGitOrigin` and `parseInstallSpec`, imported) and packages/util/plugin-market-index/src/index.ts (`marketInstallTarget`, imported); packages/boot/plugin-manager/src/operations.ts in this repository (`lockedIntegrity`, VENDORED.md P60: `packages["<name>@<version>"].resolution.integrity` of the profile's `pnpm-lock.yaml`, read with `yaml`'s `parse`).
// Changed: no donor decides a plugin's standing; this compares the repository and the commit, never the name, as the store's scope says. A registry package (`registryStandingOf`) has no repository and no commit: it is compared by name, exact version and the integrity of its tarball (npm's `dist.integrity`, which pnpm records in the lockfile) with the `package` member a version of agency's index carries (`listedPackage`, read from the raw entries, since the lifted parser drops members it does not define, and believed only where the index's own `package` rule lets the publisher write it: the `@agency-agency` scope, on a version of an `agency-agency` repository); the publisher of a registry package is its npm scope, which only the organisation of that name can publish into, as the publisher of a repository is its owner. An installed copy (`installedStandingOf`) is known by its saved spec: a Git copy by its repository and commit, a registry copy by its name, the exact version its saved spec names and the integrity pnpm recorded for that version in the profile's `pnpm-lock.yaml`; a copy saved with a range names no exact version and is third-party.
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import semver from 'semver'
import { parse } from 'yaml'
import { InvalidInstallSpecError, parseInstallSpec, pinnedGitOrigin } from '@agency-agency/plugin-manager'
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

/** The npm scope agency's own organisation publishes its packages in (DSH publishes its own as `@deepseek-ai/dsh-<x>`, which the name table writes `@agency-agency/<x>`). */
export const FIRST_PARTY_SCOPE = `@${FIRST_PARTY_OWNER}/`

/** A SHA-512 subresource integrity value, as npm's `dist.integrity` and pnpm's lockfile write one: `sha512-` and 64 bytes in base64. */
const SHA512_INTEGRITY = /^sha512-[A-Za-z0-9+/]{86}==$/u

/** A registry package as its standing knows it: what an install reads with `pnpm view`, or what an installed copy's lockfile records. */
export interface RegistryPackage {
  readonly name: string
  /** The exact version. */
  readonly version: string
  /** The integrity of its tarball (`dist.integrity`); absent when the registry gives none. */
  readonly integrity?: string
}

/** agency's index as it was read: the parsed index, and the entries as the file wrote them (repo-facts' `fetchAgencyIndex`). */
export interface IndexListing {
  readonly index: MarketIndex
  readonly entries: readonly Record<string, unknown>[]
}

/** Whether a name is in agency's own npm scope: `@agency-agency/<x>`, written exactly so, with one name after the scope. */
export function inFirstPartyScope(name: string): boolean {
  const rest = name.startsWith(FIRST_PARTY_SCOPE) ? name.slice(FIRST_PARTY_SCOPE.length) : ''
  return rest !== '' && !rest.includes('/')
}

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value)

/**
 * The registry form agency's index lists for one version of a plugin: the version's `package` member, the built package of the same
 * name and version on the registry pnpm's configuration names.
 * @param listing - agency's index as read.
 * @param name - the package name, compared exactly.
 * @param version - the exact version.
 * @returns its integrity, or undefined when the index does not list one. A member is believed only where the index's own rule
 * (`package`, scripts/store-index.ts) lets the publisher write one: on a plugin named `@agency-agency/<x>`, on a version the parsed index
 * lists from a Git repository whose owner is `agency-agency`, and exactly `{"type": "npm", "integrity": "sha512-…"}`. One on another
 * name or another owner's repository, one that names a registry, carries another member, or has another type or a malformed integrity
 * lists nothing.
 */
export function listedPackage(listing: IndexListing, name: string, version: string): { readonly integrity: string } | undefined {
  if (!inFirstPartyScope(name)) return undefined
  const parsed = listing.index.plugins.find(plugin => plugin.name === name)?.versions.find(candidate => candidate.version === version)
  if (parsed?.source.type !== 'git') return undefined
  // The origin is `host/owner/repo#directory`, the owner compared without regard to letter case, as `standingOf` and the publisher compare it.
  if (pinnedGitOrigin(marketInstallTarget(name, parsed).spec)?.split('/')[1]?.toLowerCase() !== FIRST_PARTY_OWNER) return undefined
  const raw = listing.entries.find(entry => entry.name === name)?.versions
  const member = (Array.isArray(raw) ? raw : []).find(candidate => isRecord(candidate) && candidate.version === version)?.package
  if (!isRecord(member) || Object.keys(member).sort().join(',') !== 'integrity,type' || member.type !== 'npm') return undefined
  return typeof member.integrity === 'string' && SHA512_INTEGRITY.test(member.integrity) ? { integrity: member.integrity } : undefined
}

/**
 * Tell what a registry package is from what agency's index lists.
 * @param found - the package's name, exact version and integrity, as read from the registry or from the profile's lockfile.
 * @param listing - agency's index as read, or undefined when it could not be read (then nothing is listed).
 * @returns `first-party` when agency's index lists that name and version with a `package` of equal integrity (`listedPackage`, which
 * believes one only in the `@agency-agency` scope and on a version of an `agency-agency` repository); else `third-party`. A registry
 * package is never `listed`: the index carries no registry form for another scope or another owner's repository. The name is compared
 * exactly, so a name that only looks like the scope (another spelling, letter case or character) is not in it.
 */
export function registryStandingOf(found: RegistryPackage, listing: IndexListing | undefined): Exclude<Standing, 'folder' | 'listed'> {
  if (listing === undefined || found.integrity === undefined) return 'third-party'
  const listed = listedPackage(listing, found.name, found.version)
  return listed !== undefined && listed.integrity === found.integrity ? 'first-party' : 'third-party'
}

/**
 * The integrity the profile's lockfile records for one version of a registry package: `packages["<name>@<version>"].resolution.integrity`
 * of the `pnpm-lock.yaml` pnpm 11 writes, the same `sha512-…` value as npm's `dist.integrity`.
 * @param profileDir - the profile's directory.
 * @param name - the package name.
 * @param version - the exact version.
 * @returns the integrity, or undefined when the lockfile is missing or cannot be read, or records none for that version.
 */
export function lockedIntegrity(profileDir: string, name: string, version: string): string | undefined {
  let lock: unknown
  try { lock = parse(readFileSync(join(profileDir, 'pnpm-lock.yaml'), 'utf8')) } catch { return undefined }
  const packages = isRecord(lock) && isRecord(lock.packages) ? lock.packages : undefined
  const entry = packages !== undefined && Object.hasOwn(packages, `${name}@${version}`) ? packages[`${name}@${version}`] : undefined
  const integrity = isRecord(entry) && isRecord(entry.resolution) ? entry.resolution.integrity : undefined
  return typeof integrity === 'string' ? integrity : undefined
}

/**
 * An installed registry copy as its standing knows it: its name, the exact version its saved spec names, and the integrity the
 * profile's lockfile records for that version.
 * @param source - the saved spec of an installed bundle, as the plugin manager lists it (`<name>@<version>`).
 * @param profileDir - the profile's directory; undefined when there is none, and then no integrity is known.
 * @returns undefined for a spec that is not a registry package saved at an exact version: one saved with a range or a tag, a Git spec, a
 * folder or a tarball.
 */
export function installedRegistryPackage(source: string, profileDir: string | undefined): RegistryPackage | undefined {
  let parsed
  try { parsed = parseInstallSpec(source) } catch (error) {
    if (error instanceof InvalidInstallSpecError) return undefined
    throw error
  }
  if (parsed.kind !== 'registry' || parsed.range === undefined || semver.valid(parsed.range) !== parsed.range) return undefined
  const integrity = profileDir === undefined ? undefined : lockedIntegrity(profileDir, parsed.name, parsed.range)
  return { name: parsed.name, version: parsed.range, ...integrity === undefined ? {} : { integrity } }
}

/**
 * Where an installed copy stands: a Git copy by its repository and commit (`standingOf`); a registry copy by its name, the exact version
 * its saved spec names and the integrity the profile's lockfile records for it (`registryStandingOf`), so that one saved with a range,
 * which names no exact version, is third-party.
 * @param source - the saved spec of an installed bundle, as the plugin manager lists it.
 * @param listing - agency's index as read, or undefined when it could not be read.
 * @param profileDir - the profile's directory.
 */
export function installedStandingOf(source: string, listing: IndexListing | undefined, profileDir: string | undefined): Standing {
  const copy = installedRegistryPackage(source, profileDir)
  return copy === undefined ? standingOf(source, listing?.index) : registryStandingOf(copy, listing)
}
