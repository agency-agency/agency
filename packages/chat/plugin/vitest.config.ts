// Runs this package's unit specs on their own (`pnpm --filter @factory-floor/chat-plugin run test`, from the package
// dir). `./check` runs the same files through the root config's `unit` project; keep the two in step.
import { defineConfig } from 'vitest/config'

export default defineConfig({
  test: {
    include: ['test/**/*.spec.ts'],
    exclude: ['**/node_modules/**', '**/*.rt.spec.ts'],
    pool: 'forks',
    maxWorkers: 2,
    testTimeout: 60_000,
    hookTimeout: 60_000,
  },
})
