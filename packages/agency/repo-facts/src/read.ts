// Donors: deepseek-ai/deepseek-harness@841f76d3 apps/plugin-market-generator/src/fetchers.ts (`withGitObjects`, 215-260: a private temporary bare repository, `fetch --quiet --depth 1 --no-tags --stdin -- <url>` with the commits on standard input, the refs fetched by name when the server refuses a commit, `ls-tree` and `cat-file blob`, regular files only, the directory removed at the end); packages/boot/plugin-market/src/repository-cache.ts (the Git safety settings, in ./git.ts).
// Changed: the files wanted are picked from one listing of the tree and read with one `cat-file --batch`, so the number of Git commands does not grow with the number of paths asked for, and the names for the fallback fetch come from a second `ls-remote` because the caller gives a commit and no refs. Nothing is checked out, so no filter, hook, LFS download or link takes effect.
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
    // One listing of the tree and one read of the files, however many paths are asked for.
    const wanted = new Set(paths)
    const blobs = new Map<string, string>()
    for (const line of (await inRepository(['ls-tree', '-r', '-z', '--full-tree', id])).toString('utf8').split('\0')) {
      // Symbolic links (120000) and submodules (160000) are not files.
      const found = /^100(?:644|755) blob ([0-9a-f]+)\t(.+)$/su.exec(line)
      if (found !== null && wanted.has(found[2] as string)) blobs.set(found[2] as string, found[1] as string)
    }
    const contents = await objects([...new Set(blobs.values())], inRepository)
    return new Map(paths.map((path) => {
      const blob = blobs.get(path)
      return [path, blob === undefined ? undefined : contents.get(blob)]
    }))
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

/** The contents of the blobs `ids` names, read with one `cat-file --batch`. */
async function objects(ids: readonly string[], inRepository: (args: readonly string[], input?: string) => Promise<Buffer>): Promise<Map<string, Uint8Array>> {
  const contents = new Map<string, Uint8Array>()
  if (ids.length === 0) return contents
  // Each object is `<id> blob <size>\n<contents>\n`.
  const out = await inRepository(['cat-file', '--batch'], ids.map(blob => `${blob}\n`).join(''))
  let at = 0
  while (at < out.length) {
    const end = out.indexOf(10, at)
    const header = /^([0-9a-f]+) blob (\d+)$/u.exec(out.subarray(at, end === -1 ? out.length : end).toString('utf8'))
    if (header === null || end === -1) throw new RepoFactsError('git-failed', 'git cat-file answered what is not a blob')
    const start = end + 1
    contents.set(header[1] as string, new Uint8Array(out.subarray(start, start + Number(header[2]))))
    at = start + Number(header[2]) + 1
  }
  return contents
}
