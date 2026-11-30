// SHIM, for this lane's own tests only. Remove it, with tsconfig.json beside it, when the root tsconfig.base.json has
// the paths for @agency-agency/{rpc,commands,commands-socket,sdk-protocol} and packages/sdk/protocol is a package:
// the root vitest.config.ts then runs packages/agency/*/tests with no help.
import { fileURLToPath } from 'node:url'
import tsconfigPaths from 'vite-tsconfig-paths'
import { defineConfig } from 'vitest/config'
import { standardDecoratorPlugin } from '../../../vitest.shared.ts'

const root = fileURLToPath(new URL('../../../', import.meta.url))

export default defineConfig({
  plugins: [tsconfigPaths({ projects: [`${root}tsconfig.base.json`] }), standardDecoratorPlugin()],
  resolve: {
    alias: {
      '@agency-agency/sdk-protocol': `${root}packages/sdk/protocol/src/transport.ts`,
      '@agency-agency/rpc': `${root}packages/agency/rpc/src/index.ts`,
      '@agency-agency/commands': `${root}packages/agency/commands/src/index.ts`,
      '@agency-agency/commands-socket': `${root}packages/agency/commands-socket/src/index.ts`,
      '@agency-agency/inventory': `${root}packages/agency/inventory/src/index.ts`,
      '@agency-agency/cli': `${root}packages/agency/cli/src/index.ts`,
      '@agency-agency/plugin-commands': `${root}packages/agency/plugin-commands/src/index.ts`,
    },
  },
  test: {
    root,
    pool: 'forks',
    include: ['packages/agency/*/tests/**/*.spec.ts'],
  },
})
