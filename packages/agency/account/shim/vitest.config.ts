// SHIM, for this package's own tests only (new; the pattern is packages/agency/shim-command/vitest.config.ts). Remove it, with
// tsconfig.json beside it, when the root tsconfig.base.json has the path for @agency-agency/account and `pnpm install` has put
// zod 4.6.7 in the workspace: the root vitest.config.ts then runs packages/agency/*/tests with no help.
import { fileURLToPath } from 'node:url'
import { mergeConfig } from 'vitest/config'
import base from '../../shim-command/vitest.config.ts'

const root = fileURLToPath(new URL('../../../../', import.meta.url))

export default mergeConfig(base, {
  resolve: {
    alias: {
      '@agency-agency/account': `${root}packages/agency/account/src/index.ts`,
      // The credentials provider's two npm imports, until `pnpm install` has put them in the workspace: a private copy in this package's ignored node_modules.
      chokidar: `${root}packages/agency/account/node_modules/chokidar`,
      yaml: `${root}packages/agency/account/node_modules/yaml`,
    },
  },
  test: {
    include: ['packages/agency/*/tests/**/*.spec.ts'],
  },
})
