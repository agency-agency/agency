// Derived from deepseek-ai/deepseek-harness@4b399c3 (MIT), packages/util/package-manifest/src/types.ts
// Reduced to the bundle and profile halves the launcher reads, under the key `agency`; `required` added to bundles.

/** The package.json key every factory-floor manifest lives under. Renaming the product is this one line. */
export const MANIFEST_KEY = 'agency'

/** A bundle package: `"agency": {"bundle": {...}}` in its package.json. */
export interface BundleManifest {
  /** Patch files, relative to the bundle's package directory, applied in order. */
  patch: string | string[]
  /**
   * Row ids that must be active once the tree settles. An enabled required row that is not active stops the
   * launcher with exit 1; a disabled one is reported and skipped; one absent from the composed tree is a failure.
   */
  required?: string[]
}

/** A profile directory: `"agency": {"profile": {...}}` in its package.json. */
export interface ProfileManifest {
  /**
   * Bundles in application order. A bare package name resolves from the profile directory first, then from the
   * CLI installation; a name starting with `.` or `/` is a bundle package directory, relative to the profile.
   */
  bundles?: string[]
}

/** The `agency` value of a package.json. */
export interface AgencyManifest {
  manifestVersion?: 1
  bundle?: BundleManifest
  profile?: ProfileManifest
}

/** The slice of a package.json the launcher reads. */
export interface PackageJson {
  name?: string
  version?: string
  [MANIFEST_KEY]?: AgencyManifest
}
