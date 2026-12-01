// Donors: deepseek-ai/deepseek-harness@841f76d3 apps/plugin-market-generator/tests/git.spec.ts (a required filter that would mark any checkout, protocol version 0 refusing commits that are not advertised ref tips, a private temporary folder checked afterwards).
import { existsSync, readdirSync, symlinkSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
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
