// Donors: deepseek-ai/deepseek-harness@841f76d3 apps/plugin-market-generator/src/fetchers.ts (`withGitObjects`, 215-260: a private temporary bare repository, `fetch --quiet --depth 1 --no-tags --stdin -- <url>` with the commits on standard input, the refs fetched by name when the server refuses a commit, `ls-tree` and `cat-file blob`, regular files only, the directory removed at the end); packages/boot/plugin-market/src/repository-cache.ts (the Git safety settings, in ./git.ts).
// Changed: the files wanted are named by path instead of listed as a tree, and the names for the fallback fetch come from a second `ls-remote` because the caller gives a commit and no refs. Nothing is checked out, so no filter, hook, LFS download or link takes effect.
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { parseAddress } from './address.ts'
import { RepoFactsError } from './error.ts'
import { git, type GitOptions } from './git.ts'

/** Each requested path with its bytes, or undefined where the commit has no regular file there. */
export type FilesAt = ReadonlyMap<string, Uint8Array | undefined>

/**
 * Read files of a repository at a commit, without running any of its code and without a working tree.
 * @param address - any spelling `resolveRef` accepts (a ref in it is ignored).
 * @param commit - a full commit.
 * @param paths - `/`-separated paths from the repository root.
 * @param options - the Git transports and deadline.
 * @returns the bytes of each path, or undefined for a path that is missing or is not a regular file (a link or a submodule).
 * @throws {RepoFactsError} `invalid-address`, or `git-failed` when the commit cannot be fetched.
 */
export async function readAt(address: string, commit: string, paths: readonly string[], options: GitOptions = {}): Promise<FilesAt> {
  const parsed = parseAddress(address)
  if (parsed === undefined) throw new RepoFactsError('invalid-address', `${address}: not a repository address`)
  if (!/^[0-9a-f]{40}$/i.test(commit)) throw new RepoFactsError('short-commit', `${commit} is not a full 40-character commit`)
  const id = commit.toLowerCase()
  const dir = mkdtempSync(join(tmpdir(), 'repo-facts-'))
  const inRepository = (args: readonly string[], input?: string) => git(args, options, dir, input)
  try {
    await inRepository(['init', '--quiet', '--bare'])
    const fetch = (targets: readonly string[]) => inRepository(['fetch', '--quiet', '--depth', '1', '--no-tags', '--stdin', '--', parsed.url], `${targets.join('\n')}\n`)
    await fetch([id]).catch(async (refused: unknown) => {
      // A server that serves tips only: fetch the refs that point at the commit, by name.
      const listing = (await inRepository(['ls-remote', '--', parsed.url, 'HEAD', 'refs/heads/*', 'refs/tags/*'])).toString('utf8')
      const names = [...listing.matchAll(/^([0-9a-f]{40})\t(\S+?)(?:\^\{\})?$/gmu)].filter(([, sha]) => sha === id).map(([, , ref]) => ref as string)
      if (names.length === 0) throw refused
      await fetch([...new Set(names)])
    })
    const files = new Map<string, Uint8Array | undefined>()
    for (const path of paths) {
      const listing = (await inRepository(['ls-tree', '-z', '--full-tree', id, '--', path])).toString('utf8')
      // Symbolic links (120000) and submodules (160000) are not files.
      const blob = listing.split('\0').map(line => /^100(?:644|755) blob ([0-9a-f]+)\t(.+)$/su.exec(line)).find(found => found?.[2] === path)?.[1]
      files.set(path, blob === undefined ? undefined : new Uint8Array(await inRepository(['cat-file', 'blob', blob])))
    }
    return files
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}
