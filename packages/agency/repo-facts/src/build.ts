// Donors: deepseek-ai/deepseek-harness@841f76d3 packages/boot/plugin-manager/src/build-approval.ts (the `allowBuilds` key pnpm names for a git-hosted package it refused to prepare, which the plugin manager records under `pendingBuilds` and allows through `approvedBuilds`) and src/install-spec.ts (`pinnedGitOrigin`, imported); pnpm 11.28.5 (`resolvePackageBuildPermission` of exec/prepare-package: the key is the package's name, `@`, and the id pnpm resolved it to; `createGitHostedPkgId` of the Git fetcher: `git+<url>#<commit>`, then `&path:<directory>`; the hosted tarball templates of its Git resolver, `https://codeload.github.com/<user>/<project>/tar.gz/<commit>`, `https://bitbucket.org/<user>/<project>/get/<commit>.tar.gz` and `https://gitlab.com/<user>/<project>/-/archive/<commit>/<project>-<commit>.tar.gz`, then `#path:<directory>`); Node.js's package entry points (`main`, read with `.js`, `.json` and `.node` added and as a folder's `index`, `index.js` when a package names neither `main` nor `exports`; `exports`, a target or a map of subpaths and conditions, with arrays of fallbacks, `*` patterns and null targets).
// Changed: no donor says which files a package's entry points name without loading it, or which pending key is a plugin's own build. `packageEntries` reads them from a package.json for a check made before pnpm runs and after it built: every file `main` and `exports` name, but a `types` condition's (TypeScript reads it; Node loads none of it) and a pattern's. `ownBuildKey` picks out of `pendingBuilds` the key pnpm named for the package itself at the commit an install pins, from the repository it pins, in either form pnpm takes (cloned, or a host's tarball), so that what allowed the install allows that build and nothing wider.
import { pinnedGitOrigin } from '@agency-agency/plugin-manager'
import { comparable, pinnedCommit } from './standing.ts'

/** One entry point a package.json names. */
export interface PackageEntry {
  /** The member that names it. */
  readonly field: 'main' | 'exports'
  /** The path as the package.json writes it, without a leading `./`. */
  readonly path: string
  /** The files any one of which is the entry, as paths from the package root. */
  readonly files: readonly string[]
}

const isObject = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value)

/** A path a package.json names, from the package root, or undefined for one outside it. */
function inside(path: string): string | undefined {
  const parts = path.replace(/^(?:\.\/)+/, '').split('/').filter(part => part !== '' && part !== '.')
  return path.startsWith('/') || parts.includes('..') || parts.length === 0 ? undefined : parts.join('/')
}

/** The targets `exports` names: a string, the values of a map (a `types` condition's left out), the members of an array of fallbacks. */
function exportTargets(value: unknown): string[] {
  if (typeof value === 'string') return value.startsWith('./') && !value.includes('*') ? [value] : []
  if (Array.isArray(value)) return value.flatMap(exportTargets)
  if (isObject(value)) return Object.entries(value).filter(([key]) => key !== 'types').flatMap(([, target]) => exportTargets(target))
  return []
}

/**
 * The entry points a package.json names: `main`, and every file `exports` names but a `types` condition's and a pattern's.
 * @param manifest - the package.json, parsed.
 * @returns each entry once, `main` first; `index.js` as `main` when the package names neither.
 */
export function packageEntries(manifest: unknown): PackageEntry[] {
  const json = isObject(manifest) ? manifest : {}
  const entries: PackageEntry[] = []
  const main = typeof json.main === 'string' ? inside(json.main) : undefined
  if (main !== undefined) {
    const files = [main, `${main}.js`, `${main}.json`, `${main}.node`, `${main}/index.js`, `${main}/index.json`, `${main}/index.node`]
    entries.push({ field: 'main', path: main, files })
  }
  for (const target of exportTargets(json.exports)) {
    const path = inside(target)
    if (path !== undefined && !entries.some(entry => entry.field === 'exports' && entry.path === path)) entries.push({ field: 'exports', path, files: [path] })
  }
  if (typeof json.main !== 'string' && json.exports === undefined) entries.push({ field: 'main', path: 'index.js', files: ['index.js'] })
  return entries
}

/**
 * The entries none of whose files is there.
 * @param entries - what `packageEntries` read.
 * @param has - whether a file, by its path from the package root, is there.
 */
export function missingEntries(entries: readonly PackageEntry[], has: (file: string) => boolean): PackageEntry[] {
  return entries.filter(entry => !entry.files.some(has))
}

/** The entries as words: `lib/index.js (main)`, joined with commas and a last `and`. */
export function entryWords(entries: readonly PackageEntry[]): string {
  const words = entries.map(entry => `${entry.path} (${entry.field})`)
  return words.length <= 1 ? words.join('') : `${words.slice(0, -1).join(', ')} and ${words.at(-1) as string}`
}

/** pnpm's tarball of a Git host, as its Git resolver writes it: the host, the user, the project and the commit. */
const HOSTED_TARBALLS: readonly [RegExp, string][] = [
  [/^https:\/\/codeload\.github\.com\/([^/#?]+)\/([^/#?]+)\/tar\.gz\/([0-9a-f]{40})$/i, 'github.com'],
  [/^https:\/\/bitbucket\.org\/([^/#?]+)\/([^/#?]+)\/get\/([0-9a-f]{40})\.tar\.gz$/i, 'bitbucket.org'],
  [/^https:\/\/gitlab\.com\/([^/#?]+)\/([^/#?]+)\/-\/archive\/([0-9a-f]{40})\/[^/#?]+-\3\.tar\.gz$/i, 'gitlab.com'],
]

/** Where the id pnpm resolved a Git package to says it comes from: its origin (as `pinnedGitOrigin` writes one) and its commit. */
function sourceOf(id: string): { origin: string; commit: string } | undefined {
  const hash = id.indexOf('#')
  const location = hash === -1 ? id : id.slice(0, hash)
  const fragment = hash === -1 ? '' : id.slice(hash + 1)
  for (const [pattern, host] of HOSTED_TARBALLS) {
    const found = pattern.exec(location)
    if (found === null) continue
    // A tarball's directory follows as `#path:<directory>`, and nothing else may.
    if (fragment !== '' && !fragment.startsWith('path:')) return undefined
    const path = fragment.slice('path:'.length).replace(/^\/+|\/+$/g, '')
    return { origin: comparable(`${host}/${found[1] as string}/${found[2] as string}#${path}`), commit: (found[3] as string).toLowerCase() }
  }
  const origin = pinnedGitOrigin(id)
  const commit = pinnedCommit(id)
  return origin === undefined || commit === undefined ? undefined : { origin: comparable(origin), commit }
}

/**
 * The key of `pending` that pnpm named for a plugin's own build: the package `name` at the commit `spec` pins, from the repository
 * `spec` names, cloned (`<name>@git+<url>#<commit>`) or as its host's tarball (`<name>@https://codeload.github.com/…/<commit>`).
 * @param pending - the plugin manager's `pendingBuilds`.
 * @param name - the package name the package.json at the commit declares.
 * @param spec - the Git spec the install pins: `git+<url>#<commit>`, `github:<owner>/<repo>#<commit>`, with `&path:` when in a directory.
 * @returns that key, or undefined: a key of another package, another commit or another repository is never it.
 */
export function ownBuildKey(pending: readonly string[], name: string, spec: string): string | undefined {
  const own = sourceOf(spec)
  if (own === undefined) return undefined
  return pending.find((key) => {
    if (!key.startsWith(`${name}@`)) return false
    const source = sourceOf(key.slice(name.length + 1))
    return source !== undefined && source.origin === own.origin && source.commit === own.commit
  })
}
