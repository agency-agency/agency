/**
 * Public package manifest and plugin display types, with no runtime exports.
 * @module @agency-agency/package-manifest
 */

export type {
  ClientModuleStylesheetDescriptor,
  ClientModuleStyleContext,
  ClientModuleMeta,
  ClientModuleMetaFactory,
  ClientAsyncRequireOptions,
  ClientBundleRequire,
  ClientModuleFactory,
  DshClientModuleManifest,
} from './client-module.ts'

export type {
  DshBundleManifest,
  DshClientManifest,
  DshEnginesManifest,
  DshManifest,
  DshPackageManifest,
  DshProfileManifest,
  LocalizedText,
  PluginLocalizedMeta,
} from './types.ts'
