// Derived from deepseek-ai/deepseek-harness@841f76d3 tsdown.config.ts. Same Host build over the
// JavaScript `tsc -b` emits under lib/types; the workspace globs are narrowed to the lifted tiers
// (vendor/*, as DSH has it, and packages/*/*).
// Not carried: the Client face (DSH_BUILD_FACE=client; no client package is lifted), the Typert
// decorator plugin (its package, packages/typert/generator, is not lifted) and apps/desktop-host.
import { globSync } from 'node:fs'
import { defineConfig } from 'tsdown'
import { workspacePackageGlobs } from './scripts/workspace-package-globs.ts'

/**
 * The ordinary workspace build consumes JavaScript emitted by the Host
 * TypeScript project. tsdown builds workspace members concurrently without
 * ordering them.
 */
export default defineConfig(() => {
  const packages = workspacePackageGlobs(globSync(['vendor/*/package.json', 'packages/*/*/package.json'], { cwd: import.meta.dirname }))
  return {
    workspace: [...packages, 'apps/cli'],
    entry: ['lib/types/{index,startup}.js'],
    outDir: 'lib',
    format: ['esm'],
    platform: 'node',
    target: 'es2024',
    fixedExtension: false,
    dts: false,
    clean: false,
  }
})
