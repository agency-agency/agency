// Derived from deepseek-ai/deepseek-harness@841f76d3 vitest.config.ts. Kept: the tsconfig paths
// facade, the decorator transform, the local worker budget, the proxy setup file, the test globs
// for the lifted tiers, and the thread-safe / process-bound split, each as DSH wrote it. Added:
// --expose-internals for the workers (B4).
// Not carried, because what they serve is not lifted: the Windows and web-worker exclusion lists,
// the coverage gate and its partition and exemption switches, the source-remote plugin, the
// generated-remote and Claude Code test aliases, and the DOM and official-listing setup files.
import tsconfigPaths from 'vite-tsconfig-paths'
import { defineConfig } from 'vitest/config'
import { standardDecoratorPlugin, vitestExecArgv } from './vitest.shared.ts'
import { LOCAL_TEST_PARALLELISM_CAP, defaultParallelism } from './scripts/parallelism.ts'

// Resolution facade shared by every plugin instance below: tsconfig.base.json
// has no include, which vite-tsconfig-paths treats as match-all, so its paths
// map applies to every test file. paths must win over package exports so built
// lib/ never loads a second module-singleton copy.
const pathsPlugin = (): ReturnType<typeof tsconfigPaths> => tsconfigPaths({ projects: ['./tsconfig.base.json'] })

const testIncludes = [
  'packages/*/*/tests/**/*.spec.{ts,tsx}',
  'apps/*/tests/**/*.spec.{ts,tsx}',
  'scripts/**/*.spec.ts',
]

// Outside CI, forks follow the local worker budget; CI keeps Vitest's own default for its runner.
const localWorkerBudget = process.env.CI === 'true' ? {} : { maxWorkers: defaultParallelism(process.env, undefined, LOCAL_TEST_PARALLELISM_CAP) }

// These suites exercise process-global state, process APIs, or timing-sensitive process I/O
// that worker threads cannot isolate reliably under aggregate gate contention.
// Keep the narrow exception in forks while the rest of the inventory avoids per-file processes.
const processBoundTests = [
  'packages/boot/app-boot/tests/app-boot.spec.ts',
]

// VENDORED.md B4: the workers run with --expose-internals, as the product always does. DSH's
// specs that need Node internals reach them through node-addon-require-builtin, which fails on a
// Nix-built Node; under this flag the lifted lookups (P2, P7) find them without the addon.
const execArgv = [...vitestExecArgv, '--expose-internals']

const testPlugins = () => [
  pathsPlugin(),
  standardDecoratorPlugin(),
]

export default defineConfig({
  plugins: testPlugins(),
  test: {
    ...localWorkerBudget,
    setupFiles: ['./scripts/test-proxy-environment.ts'],
    include: testIncludes,
    // Every suite forks for Node stability; process-bound suites stay separate for inventory control.
    projects: [
      {
        plugins: testPlugins(),
        test: {
          name: 'thread-safe',
          execArgv,
          // Node 24 has aborted in its CJS lexer (v8::ToLocalChecked Empty
          // MaybeLocal in cjs_lexer::Parse) from worker threads on macOS,
          // Linux, and Windows. Forked workers avoid that shared thread path.
          pool: 'forks',
          setupFiles: ['./scripts/test-proxy-environment.ts'],
          include: testIncludes,
          exclude: [...processBoundTests],
        },
      },
      {
        plugins: testPlugins(),
        test: {
          name: 'process-bound',
          // Runner import tests require VM modules; the missing-flag test stays in thread-safe.
          execArgv: [...execArgv, '--experimental-vm-modules'],
          pool: 'forks',
          setupFiles: ['./scripts/test-proxy-environment.ts'],
          include: processBoundTests,
        },
      },
    ],
  },
})
