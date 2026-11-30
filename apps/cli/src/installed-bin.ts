#!/usr/bin/env node
/**
 * Installed CLI entry for disk launchers and embedded runtimes.
 * @module @agency-agency/agency/installed-bin
 */
import { realpathSync } from 'node:fs'
import { pathToFileURL } from 'node:url'
import type { RunCliOptions } from './bin.ts'

/**
 * Run the CLI in the importing carrier's module tree.
 * @param options - Installation-owned runtime options.
 * @returns Settlement of the selected command.
 */
export async function runCli(options?: RunCliOptions): Promise<void> {
  const cli = await import('./bin.ts')
  await cli.runCli(options)
}

if (import.meta.main) {
  // The installation's pnpm, as the Desktop host hands it to its launcher (apps/desktop-host/src/index.ts:63-73);
  // unset, the plugin manager runs `pnpm` from PATH.
  const pnpm = process.env.AGENCY_PNPM
  const options: RunCliOptions = pnpm === undefined || pnpm === '' ? {} : { packageManager: { command: process.execPath, args: ['--expose-internals', pnpm], env: {} } }
  // Windows ESM can retain an 8.3 spelling while profile resolution expands it.
  const entry = process.platform === 'win32' ? pathToFileURL(realpathSync.native(import.meta.filename)).href : import.meta.url
  if (entry === import.meta.url) await runCli(options)
  else {
    const canonical = await import(entry) as typeof import('./installed-bin.ts')
    await canonical.runCli(options)
  }
}
