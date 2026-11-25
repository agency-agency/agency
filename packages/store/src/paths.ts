// Derived from mecattaf/dsh-superagent-prototype@27e244b (MIT), src/infra/paths.ts
// Changed: the package is named by the caller and found upward from the caller's module URL (the donor hard-coded its own
// manifest name, which made its importers throw under any other name).
/** Resolves packaged asset paths from either the source tree or a compiled output directory. */
import { existsSync, readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const cached = new Map<string, string>()
/**
 * The root directory of the package named `name`: the nearest directory, upward from the module at URL `from` (pass
 * `import.meta.url`), whose `package.json` has that name.
 */
export function packageRoot(name: string, from: string): string {
  const start = dirname(fileURLToPath(from)), id = `${name}\0${start}`
  const known = cached.get(id)
  if (known) return known
  let directory = start
  for (let depth = 0; depth < 6; depth++) {
    const manifest = join(directory, 'package.json')
    if (existsSync(manifest)) {
      try {
        if ((JSON.parse(readFileSync(manifest, 'utf8')) as { name?: string }).name === name) { cached.set(id, directory); return directory }
      } catch { /* A foreign package.json on the way up is not this package. */ }
    }
    directory = dirname(directory)
  }
  throw new Error(`${name} package root not found above ${start}`)
}
/** A path inside the package named `name`, found from the module at URL `from`. */
export const packagePath = (name: string, from: string, ...parts: string[]): string => join(packageRoot(name, from), ...parts)
