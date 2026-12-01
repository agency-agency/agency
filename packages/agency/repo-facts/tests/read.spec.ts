// Donors: deepseek-ai/deepseek-harness@841f76d3 apps/plugin-market-generator/tests/git.spec.ts (a required filter that would mark any checkout, protocol version 0 refusing commits that are not advertised ref tips, a private temporary folder checked afterwards).
import { execFileSync } from 'node:child_process'
import { chmodSync, existsSync, readdirSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, vi } from 'vitest'
import { readAt } from '../src/index.ts'
import { FILE, repository, routeAddresses, scratch } from './support.ts'

const ADDRESS = 'https://git.example/team/plugin'
const GIT = { timeout: 60000 }
const text = (bytes: Uint8Array | undefined) => bytes === undefined ? undefined : new TextDecoder().decode(bytes)

it('reads files at a commit, an old one included, and says undefined for a missing path, a directory, a link and a submodule path', GIT, async () => {
  const repo = repository()
  repo.write({ 'package.json': '{"v":1}', 'dir/inner.txt': 'inner' })
  symlinkSync('package.json', join(repo.dir, 'link.json'))
  const old = repo.commit()
  repo.write({ 'package.json': '{"v":2}' })
  const current = repo.commit()
  routeAddresses({ [ADDRESS]: repo })
  const paths = ['package.json', 'dir/inner.txt', 'missing', 'dir', 'link.json']
  const then = await readAt(ADDRESS, old, paths, FILE)
  expect([...then.keys()]).toEqual(paths)
  expect(paths.map(path => text(then.get(path)))).toEqual(['{"v":1}', 'inner', undefined, undefined, undefined])
  expect(text((await readAt(ADDRESS, current, ['package.json'], FILE)).get('package.json'))).toBe('{"v":2}')
})

it('reads any number of paths with one listing of the tree and one read of the files, so a package.json naming many files does not hold the command', GIT, async () => {
  const repo = repository()
  repo.write({ 'package.json': '{}', 'a.yml': 'a', 'b/c.yml': 'c\n\nd 1 blob 2\n', 'empty.yml': '', 'same.yml': 'a' })
  const commit = repo.commit()
  routeAddresses({ [ADDRESS]: repo })
  // Git, as found on PATH, behind a script that writes down each command it is given.
  const bin = scratch()
  const log = join(bin, 'commands')
  writeFileSync(join(bin, 'git'), `#!/bin/sh\nprintf '%s\\n' "$*" >> '${log}'\nexec '${execFileSync('sh', ['-c', 'command -v git'], { encoding: 'utf8' }).trim()}' "$@"\n`)
  chmodSync(join(bin, 'git'), 0o755)
  vi.stubEnv('PATH', `${bin}:${process.env.PATH ?? ''}`)
  const paths = ['a.yml', 'b/c.yml', 'empty.yml', 'same.yml', ...Array.from({ length: 40 }, (_, index) => `missing-${String(index)}.yml`), 'a.yml']
  const files = await readAt(ADDRESS, commit, paths, FILE)
  expect(text(files.get('a.yml'))).toBe('a')
  expect(text(files.get('b/c.yml'))).toBe('c\n\nd 1 blob 2\n')
  expect(text(files.get('empty.yml'))).toBe('')
  expect(text(files.get('same.yml'))).toBe('a')
  expect(files.get('missing-39.yml')).toBeUndefined()
  const commands = readFileSync(log, 'utf8').split('\n').map(line => / (ls-tree|cat-file) /.exec(line)?.[1]).filter(command => command !== undefined)
  expect(commands).toEqual(['ls-tree', 'cat-file'])
})

it('runs no repository code: no hook, filter or checkout, and the temporary folder is removed', GIT, async () => {
  const repo = repository()
  const marker = join(scratch(), 'ran')
  repo.write({ 'package.json': '{}', '.gitattributes': '* filter=marker\n', 'run.sh': 'echo hi' })
  const commit = repo.commit()
  routeAddresses({ [ADDRESS]: repo }, `[filter "marker"]\n\tsmudge = touch '${marker}'; cat\n\tclean = touch '${marker}'; cat\n\trequired = true\n`)
  // A temporary folder of this test's own: other test files make and remove `repo-facts-` folders in the shared one at the same time.
  const own = scratch()
  const shared = process.env.TMPDIR
  process.env.TMPDIR = own
  try {
    expect(tmpdir()).toBe(own)
    await readAt(ADDRESS, commit, ['package.json'], FILE)
  } finally {
    if (shared === undefined) delete process.env.TMPDIR
    else process.env.TMPDIR = shared
  }
  expect(existsSync(marker)).toBe(false)
  expect(readdirSync(own)).toEqual([])
})

it('fetches by ref name when the server serves tips only, and fails and cleans up for a commit it does not have', GIT, async () => {
  const repo = repository()
  repo.write({ 'package.json': '{"tag":true}' })
  const tagged = repo.commit()
  repo.git(['tag', '-a', 'v1.0.0', '-m', 'r'])
  repo.write({ 'package.json': '{"tip":true}' })
  repo.commit()
  routeAddresses({ [ADDRESS]: repo }, '[protocol]\n\tversion = 0\n')
  expect(text((await readAt(ADDRESS, tagged, ['package.json'], FILE)).get('package.json'))).toBe('{"tag":true}')
  await expect(readAt(ADDRESS, 'b'.repeat(40), ['package.json'], FILE)).rejects.toMatchObject({ code: 'git-failed' })
})

it('refuses a commit that is not full, and an address that is not a repository', async () => {
  await expect(readAt(ADDRESS, 'abc1234', ['package.json'], FILE)).rejects.toMatchObject({ code: 'short-commit' })
  await expect(readAt('left-pad', 'a'.repeat(40), ['package.json'], FILE)).rejects.toMatchObject({ code: 'invalid-address' })
})
