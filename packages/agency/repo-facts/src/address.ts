// Donors: Orca src/cli/specs/plugin-install.ts (the spellings `owner/repo[@ref]`, a Git URL; "Without a version Orca installs the newest version tag, else the default branch"); lazy.nvim's `"owner/repo"`; packages/boot/plugin-manager/src/install-spec.ts of deepseek-ai/deepseek-harness@841f76d3 (the spellings pnpm accepts: `github:owner/repo#ref`, `git+https://`, `git+ssh://`, and the pinned forms `pinnedGitOrigin` reads).
// Changed: no donor splits an address into a Git address and a ref; this does, for the spellings of the store's scope, and refuses the rest of what pnpm would take (a URL whose last segment carries the short form's `@ref`, with the `#ref` form it takes, a `semver:` range, a `path:` directory, credentials, plain http); Git reads an https repository at the address its pin installs from (`.git` added, as a forge such as GitLab serves it without a redirect), and a `github:` owner and repository take only the characters `owner/repo` does.
import { RepoFactsError } from './error.ts'

/** A repository the person pointed at: where Git reads it, the ref they named, and how a commit of it is spelled to install. */
export interface RepositoryAddress {
  /** The address Git is given. */
  readonly url: string
  /** The tag, branch or commit the address names, when it names one. */
  readonly ref?: string
  /** The install spec that names `commit`: `github:owner/repo#<commit>`, or `git+https://host/owner/repo.git#<commit>`, or the ssh address with the commit. */
  readonly pin: (commit: string) => string
}

const GITHUB = /^github:([^/\s#]+)\/([^/\s#]+?)(?:\.git)?(?:#(.+))?$/i
const SHORT = /^([A-Za-z0-9][A-Za-z0-9-]*)\/([A-Za-z0-9._-]+?)(?:\.git)?(?:[@#](.+))?$/
/** A GitHub owner and a repository name, as `owner/repo` takes them. */
const OWNER = /^[A-Za-z0-9][A-Za-z0-9-]*$/
const REPOSITORY = /^[A-Za-z0-9._-]+$/

function fail(text: string, why: string): never {
  throw new RepoFactsError('invalid-address', `${text}: ${why}`)
}

/** The fragment or `@` part of an address, which names a ref; what pnpm reads as a range or a directory is refused. */
function refOf(text: string, ref: string | undefined): string | undefined {
  if (ref === undefined) return undefined
  if (ref === '' || ref.includes('&') || /^(?:semver|path):/i.test(ref)) fail(text, 'the part after # must be one tag, branch or full commit')
  return ref
}

function github(owner: string, repo: string, ref: string | undefined): RepositoryAddress {
  return {
    url: `https://github.com/${owner}/${repo}.git`,
    ...ref === undefined ? {} : { ref },
    pin: commit => `github:${owner}/${repo}#${commit}`,
  }
}

/**
 * Read the spelling a person typed for a repository.
 * @param text - `owner/repo`, `owner/repo@ref`, `owner/repo#ref`, `github:owner/repo[#ref]`, `https://host/owner/repo[#ref]`, or a `git+https://` or `git+ssh://` URL with an optional `#ref`.
 * @returns the address, or undefined when the text is not a repository address (a registry name, a tarball or a folder).
 * @throws {RepoFactsError} `invalid-address` for a repository address that cannot be used.
 */
export function parseAddress(text: string): RepositoryAddress | undefined {
  const trimmed = text.trim()
  const hosted = GITHUB.exec(trimmed)
  if (hosted !== null) {
    if (!OWNER.test(hosted[1] as string) || !REPOSITORY.test(hosted[2] as string)) fail(trimmed, 'not a GitHub owner/repo')
    return github(hosted[1] as string, hosted[2] as string, refOf(trimmed, hosted[3]))
  }
  const bare = SHORT.exec(trimmed)
  if (bare !== null && !/^[a-z][a-z0-9+.-]*:/i.test(trimmed)) return github(bare[1] as string, bare[2] as string, refOf(trimmed, bare[3]))
  const scheme = /^(?:git\+)?(https|ssh):\/\//i.exec(trimmed)
  if (scheme === null) return undefined
  const hash = trimmed.indexOf('#')
  const location = (hash === -1 ? trimmed : trimmed.slice(0, hash)).replace(/^git\+/i, '')
  const ref = refOf(trimmed, hash === -1 ? undefined : trimmed.slice(hash + 1))
  if (!URL.canParse(location)) fail(trimmed, 'not a URL')
  const parsed = new URL(location)
  if (parsed.password !== '' || (parsed.protocol === 'https:' && parsed.username !== '')) fail(trimmed, 'an address with credentials is refused')
  if (parsed.search !== '' || parsed.hash !== '') fail(trimmed, 'a query is not part of a repository address')
  const path = parsed.pathname.replace(/\/+$/, '')
  // One path segment, or a file name that pnpm installs as a tarball, is not a repository.
  if (path.split('/').filter(part => part !== '').length < 2 || /\.(?:tgz|tar|tar\.gz)$/i.test(path)) return undefined
  // `owner/repo@ref` is the short form's; a URL that ends so would be read as a repository named `repo@ref`.
  const at = /^(.*\/[^/@]+)@([^/@]+)$/.exec(path)
  if (at !== null && hash === -1) fail(trimmed, `a URL takes its ref after #, as in ${parsed.protocol}//${parsed.host}${at[1]}#${at[2]}`)
  if (parsed.protocol === 'ssh:') {
    return { url: location, ...ref === undefined ? {} : { ref }, pin: commit => `git+${location}#${commit}` }
  }
  const owned = /^github\.com$/i.test(parsed.hostname) ? /^\/([^/]+)\/([^/]+?)(?:\.git)?$/.exec(path) : null
  if (owned !== null) return github(owned[1] as string, owned[2] as string, ref)
  const git = `https://${parsed.host}${path.endsWith('.git') ? path : `${path}.git`}`
  return { url: git, ...ref === undefined ? {} : { ref }, pin: commit => `git+${git}#${commit}` }
}
