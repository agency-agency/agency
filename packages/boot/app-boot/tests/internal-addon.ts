// Donor: deepseek-ai/deepseek-harness@841f76d3 vendor/loader/src/internal.ts:107-117 (`requireInternal`), the lookup
// `internalModules()` in src/profile-resolution/resolver.ts uses here (VENDORED.md, the resolver internals entry). The
// specs reach Node internals the same way: `--expose-internals` first, then the builtin addon, which fails on a
// Nix-built Node.
import { createRequire } from 'node:module'

/** The same lookup as `internalModules()` in the resolver: `--expose-internals` first, then the builtin addon. */
export function internalAddon(): { requireBuiltin(id: string): unknown } {
  const require = createRequire(import.meta.url)
  return {
    requireBuiltin(id: string): unknown {
      if (process.execArgv.includes('--expose-internals')) {
        try {
          return require(id)
        } catch {}
      }
      return (require('node-addon-require-builtin') as { requireBuiltin(id: string): unknown }).requireBuiltin(id)
    },
  }
}
