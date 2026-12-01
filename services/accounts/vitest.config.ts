// No donor file: cordis-accounts@bf7414f has no vitest.config.ts at its root. Here the service sits inside the
// agency repository, and vitest looks upward for a config, so a package's `vitest run` would load the repository
// root's vitest.config.ts (the core's globs and plugins). This empty config stops that search at the service.
import { defineConfig } from 'vitest/config'

export default defineConfig({})
