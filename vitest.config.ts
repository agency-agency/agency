// Two projects. `unit` is every *.spec.ts that is not a runtime spec; it runs in `./check`.
// `runtime` is every *.rt.spec.ts plus tests/e2e: anything that starts an hc core, binds a socket under
// /run/user or boots the service. It runs only through `./check-runtime` (inside ~/.local/bin/runtime-test),
// one file at a time. The test host has 8 cores shared by every agent, so at most 2 workers.
import { defineConfig } from 'vitest/config'

const sources = ['packages', 'experimental', 'scripts', 'tests']

export default defineConfig({
  test: {
    pool: 'forks',
    maxWorkers: 2,
    projects: [
      {
        test: {
          name: 'unit',
          include: sources.map((dir) => `${dir}/**/*.spec.ts`),
          exclude: ['**/node_modules/**', '**/*.rt.spec.ts', 'tests/e2e/**'],
        },
      },
      {
        test: {
          name: 'runtime',
          include: [...sources.map((dir) => `${dir}/**/*.rt.spec.ts`), 'tests/e2e/**/*.spec.ts'],
          exclude: ['**/node_modules/**'],
          fileParallelism: false,
          testTimeout: 120_000,
          hookTimeout: 120_000,
        },
      },
    ],
  },
})
