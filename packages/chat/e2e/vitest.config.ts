// Runs this package's unit specs on their own (`pnpm --filter <name> run test`, from the package dir). Without it,
// vitest finds the root vitest.config.ts upward but resolves its globs against this dir and finds nothing.
// `./check` runs the same files through the root config's `unit` project; keep the two in step.
import { defineConfig } from 'vitest/config'

export default defineConfig({
  test: {
    include: ['test/**/*.spec.ts'],
    exclude: ['**/node_modules/**', '**/*.rt.spec.ts'],
    pool: 'forks',
    maxWorkers: 2,
  },
})
