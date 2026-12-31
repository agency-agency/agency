// Donor: deepseek-ai/deepseek-harness@841f76d3 apps/plugin-market-generator (src/fetchers.ts and src/generate.ts, through the files named in each module); the package's entry only names what the modules provide.
export { printable, RepoFactsError, type RepoFactsErrorCode } from './error.ts'
export { type GitOptions, type GitTransports } from './git.ts'
export { parseAddress, type RepositoryAddress } from './address.ts'
export { resolveRef, type RefKind, type ResolvedRef } from './resolve.ts'
export { readAt, type FilesAt } from './read.ts'
export { manifestFacts, type ImageFact, type ManifestFacts, type ScreenshotFact, type ScriptFacts } from './manifest.ts'
export {
  FIRST_PARTY_OWNER, FIRST_PARTY_SCOPE, comparable, inFirstPartyScope, installedRegistryPackage, installedStandingOf, listedPackage, lockedIntegrity, pinnedCommit, registryStandingOf, standingOf,
  type IndexListing, type RegistryPackage, type Standing,
} from './standing.ts'
export { entryWords, missingEntries, ownBuildKey, packageEntries, type PackageEntry } from './build.ts'
export { AGENCY_INDEX_ENV, AGENCY_INDEX_URL, agencyIndexUrl, fetchAgencyIndex, type AgencyIndex, type FetchIndexOptions } from './agency-index.ts'
