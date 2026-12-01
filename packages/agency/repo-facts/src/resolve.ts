// Donors: deepseek-ai/deepseek-harness@841f76d3 apps/plugin-market-generator/src/generate.ts (`releaseTag`, 206-208: `vX.Y.Z` or `X.Y.Z`, exact SemVer only) and src/fetchers.ts (`gitRefs`, in ./git.ts); Orca src/cli/specs/plugin-install.ts and plugin-git-ref-resolution.ts (`newestPluginVersionTag`: the highest valid version among the tags, stable before prerelease; "Without a version Orca installs the newest version tag, else the default branch, always pinned to the exact commit"); lazy.nvim lua/lazy/manage/git.lua `get_target` (a tag, else the tip of the branch).
// Changed: no donor turns a ref into a commit for an install; with a ref this tries a tag, then a branch, takes a full commit as given and asks for the full commit when a short one is given, which `git ls-remote` cannot resolve.
import semver from 'semver'
import { parseAddress } from './address.ts'
import { RepoFactsError } from './error.ts'
import { gitRefs, type GitOptions } from './git.ts'

/** Which kind of ref the commit was read from. */
export type RefKind = 'tag' | 'branch' | 'head' | 'commit'

export interface ResolvedRef {
  /** The full 40-hex commit. */
  readonly commit: string
  readonly kind: RefKind
  /** The tag or branch name, the default branch's name (or `HEAD`) for `head`, the commit for `commit`. */
  readonly ref: string
  /** The install spec that names the commit, to give the plugin manager. */
  readonly spec: string
  /** The address Git reads the repository from. */
  readonly url: string
}

const FULL_COMMIT = /^[0-9a-f]{40}$/i
const SHORT_COMMIT = /^[0-9a-f]{4,39}$/i

/** The version a tag names: `vX.Y.Z` or `X.Y.Z`, exact SemVer only. */
function releaseVersion(tag: string): string | undefined {
  const version = tag.startsWith('v') ? tag.slice(1) : tag
  return semver.valid(version) === version ? version : undefined
}

/** The newest version tag, a release before any prerelease. */
function newestTag(tags: ReadonlyMap<string, string>): string | undefined {
  const versions = [...tags.keys()].flatMap((tag) => {
    const version = releaseVersion(tag)
    return version === undefined ? [] : [{ tag, version }]
  })
  const stable = versions.filter(({ version }) => semver.prerelease(version) === null)
  return (stable.length > 0 ? stable : versions).sort((left, right) => semver.rcompare(left.version, right.version))[0]?.tag
}

/**
 * Turn what a person pointed at into the commit to install.
 * @param address - `owner/repo`, `owner/repo@ref`, `owner/repo#ref`, `github:owner/repo[#ref]`, `https://host/owner/repo[#ref]`, or a `git+https://` or `git+ssh://` URL.
 * @param ref - a tag, a branch or a full commit; it wins over a ref in the address. Without one, the newest SemVer tag, else the default branch's head.
 * @param options - the Git transports and deadline.
 * @returns the commit and the pinned spec.
 * @throws {RepoFactsError} `invalid-address`, `short-commit`, `ref-not-found`, or `git-failed`.
 */
export async function resolveRef(address: string, ref?: string, options: GitOptions = {}): Promise<ResolvedRef> {
  const parsed = parseAddress(address)
  if (parsed === undefined) throw new RepoFactsError('invalid-address', `${address}: not a repository address`)
  const wanted = ref ?? parsed.ref
  const done = (commit: string, kind: RefKind, name: string): ResolvedRef => {
    const full = commit.toLowerCase()
    return { commit: full, kind, ref: name, spec: parsed.pin(full), url: parsed.url }
  }
  if (wanted !== undefined && FULL_COMMIT.test(wanted)) return done(wanted, 'commit', wanted.toLowerCase())
  const refs = await gitRefs(parsed.url, options)
  if (wanted === undefined) {
    const tag = newestTag(refs.tags)
    return tag === undefined ? done(refs.head, 'head', refs.headBranch ?? 'HEAD') : done(refs.tags.get(tag) as string, 'tag', tag)
  }
  const tagged = refs.tags.get(wanted)
  if (tagged !== undefined) return done(tagged, 'tag', wanted)
  const branched = refs.branches.get(wanted)
  if (branched !== undefined) return done(branched, 'branch', wanted)
  if (wanted === 'HEAD') return done(refs.head, 'head', refs.headBranch ?? 'HEAD')
  if (SHORT_COMMIT.test(wanted)) {
    throw new RepoFactsError('short-commit', `${wanted} looks like a short commit; give the full 40-character commit`)
  }
  throw new RepoFactsError('ref-not-found', `${parsed.url} has no tag or branch named ${wanted}`)
}
