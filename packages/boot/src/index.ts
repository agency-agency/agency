// @factory-floor/boot: the agency launcher. A profile directory, ordered patch layers (bundles, the profile's own
// cordis.patch.yml, --patch overlays) mounted as one root Include, a required-row audit and fail-loud exits; the
// profile watch that recomposes a serving tree, and `agency plugin`, which edits a profile's bundle list.
export { activationWarnings, auditEntries, CONFIG_ERROR, failedOnConfig, formatActivationError, inactiveLine, startupDiagnostic } from './audit.ts'
export type { AuditOptions, AuditResult, InactiveEntry, InactiveOutcome } from './audit.ts'
export { FAIL_LOUD_RELEASE_TIMEOUT_MS, installFailLoud } from './fail-loud.ts'
export type { FailLoudEvent, FailLoudProcess } from './fail-loud.ts'
export { MANIFEST_KEY } from './manifest.ts'
export { PLUGIN_USAGE, processPluginIo, runPlugin } from './plugin.ts'
export type { PluginInstallation, PluginIo } from './plugin.ts'
export type { AgencyManifest, BundleManifest, PackageJson, ProfileManifest } from './manifest.ts'
export {
  composeEntries,
  DEFAULT_BUNDLES,
  ensureProfile,
  floorHome,
  formatPatchWarning,
  layerPatches,
  loadProfile,
  prepareProfileDir,
  PROFILE_PATCH_FILENAME,
  PROFILE_PATCH_TEMPLATE,
  PROFILE_ROOT_CONFIG,
  PROFILE_ROOT_FILENAME,
  ProfileError,
  PROFILES_DIR,
  readPatchFile,
  resolveBundle,
  resolveProfile,
} from './profile.ts'
export type { EnsureProfileOptions, Layer, LoadProfileOptions, Profile, ProfileLocation } from './profile.ts'
export { dumpConfig, EXIT_CONFIG, EXIT_RELOAD, parseServeArgs, runServe, serve, SERVE_USAGE, UsageError } from './serve.ts'
export type { Installation, ProfileContext, ServeArgs, ServeOptions } from './serve.ts'
export { createProcessShutdown, PROCESS_SHUTDOWN_TIMEOUT_MS } from './shutdown.ts'
export type { ProcessShutdown } from './shutdown.ts'
export { profileInputs, profileWatchFiles, watchConfig } from './watch-config.ts'
