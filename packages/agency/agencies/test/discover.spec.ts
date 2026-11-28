// Derived from mecattaf/dotfiles@15b1b4d6 (own), pkgs/scheduled/test/discover.test.mjs
// Changed: Ported to vitest; removed scheduled-item assertions and added cases for symlinked .agency, unreadable dirs, agencyId, and agencyOf.
import { chmodSync, mkdirSync, mkdtempSync, realpathSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { MASTER, agencyId, agencyOf, discoverAgencies } from '../src/index.ts'

function createTempDir(): string {
  return realpathSync(mkdtempSync(join(tmpdir(), 'agencies-discover-test-')))
}

function makeAgency(root: string, mode = 0o700): string {
  const dir = join(root, '.agency')
  mkdirSync(dir, { recursive: true })
  chmodSync(dir, mode)
  return dir
}

describe('discoverAgencies', () => {
  let testHome: string
  const extraDirs: string[] = []
  const chmodRestores: Array<{ path: string; mode: number }> = []

  beforeEach(() => {
    testHome = createTempDir()
  })

  afterEach(() => {
    for (const entry of chmodRestores.splice(0)) {
      try {
        chmodSync(entry.path, entry.mode)
      } catch {
        // Ignore cleanup errors on already-removed paths
      }
    }
    for (const dir of extraDirs.splice(0)) {
      rmSync(dir, { recursive: true, force: true })
    }
    rmSync(testHome, { recursive: true, force: true })
  })

  it('discovers the home directory as master without reading inside .agency', async () => {
    const agencyDir = makeAgency(testHome)
    const lockedChild = join(agencyDir, 'secret')
    mkdirSync(lockedChild, { mode: 0o000 })
    chmodRestores.push({ path: lockedChild, mode: 0o700 })

    const uid = statSync(testHome).uid
    const result = await discoverAgencies({ home: testHome, uid })

    expect(result.agencies).toEqual([
      { id: 'master', root: testHome, dir: agencyDir },
    ])
    expect(result.problems).toEqual([])
    expect(result.unreadable).toEqual([])
  })

  it('discovers nested agencies up to depth 3 and excludes depth 4 and deeper', async () => {
    const d1 = join(testHome, 'a')
    const d2 = join(d1, 'b')
    const d3 = join(d2, 'c')
    const d4 = join(d3, 'd')
    const d5 = join(d4, 'e')

    makeAgency(d1)
    makeAgency(d2)
    makeAgency(d3)
    makeAgency(d4)
    makeAgency(d5)

    const uid = statSync(testHome).uid
    const result = await discoverAgencies({ home: testHome, uid })

    expect(result.agencies.map((a) => a.id)).toEqual(['a', 'a/b', 'a/b/c'])
  })

  it('skips dot-directories and node_modules', async () => {
    makeAgency(testHome)
    makeAgency(join(testHome, '.hidden'))
    makeAgency(join(testHome, '.config', 'nested'))
    makeAgency(join(testHome, 'node_modules'))
    makeAgency(join(testHome, 'node_modules', 'pkg'))

    const uid = statSync(testHome).uid
    const result = await discoverAgencies({ home: testHome, uid })

    expect(result.agencies.map((a) => a.id)).toEqual(['master'])
  })

  it('does not follow symlinked directories while walking', async () => {
    makeAgency(testHome)

    const outside = createTempDir()
    extraDirs.push(outside)
    const outsideAgency = join(outside, 'external-proj')
    makeAgency(outsideAgency)
    symlinkSync(outsideAgency, join(testHome, 'linked-proj'))

    const uid = statSync(testHome).uid
    const result = await discoverAgencies({ home: testHome, uid })

    expect(result.agencies.map((a) => a.id)).toEqual(['master'])
  })

  it('does not count a symlinked .agency directory as an agency', async () => {
    const outside = createTempDir()
    extraDirs.push(outside)
    const targetDir = join(outside, 'real-agency-dir')
    mkdirSync(targetDir, { recursive: true, mode: 0o700 })

    const projRoot = join(testHome, 'sym-agency')
    mkdirSync(projRoot, { recursive: true })
    symlinkSync(targetDir, join(projRoot, '.agency'))

    const fileProj = join(testHome, 'file-agency')
    mkdirSync(fileProj, { recursive: true })
    writeFileSync(join(fileProj, '.agency'), 'not a directory')

    const uid = statSync(testHome).uid
    const result = await discoverAgencies({ home: testHome, uid })

    expect(result.agencies).toEqual([])
    expect(result.problems).toEqual([])
  })

  it('reports ownership problems for group/world-writable .agency and uid mismatch', async () => {
    const writableDir = makeAgency(join(testHome, 'permissive'), 0o777)
    const cleanDir = makeAgency(join(testHome, 'clean'), 0o700)
    const realUid = statSync(testHome).uid

    const permResult = await discoverAgencies({ home: testHome, uid: realUid })
    expect(permResult.problems).toEqual([
      expect.objectContaining({
        severity: 'error',
        code: 'ownership',
        path: writableDir,
      }),
    ])

    const uidResult = await discoverAgencies({ home: testHome, uid: realUid + 1 })
    expect(uidResult.problems).toHaveLength(2)
    expect(uidResult.problems.map((p) => p.path).sort()).toEqual([cleanDir, writableDir].sort())
    for (const problem of uidResult.problems) {
      expect(problem.severity).toBe('error')
      expect(problem.code).toBe('ownership')
    }
  })

  it('records agency-name problem and excludes <home>/master from agencies', async () => {
    makeAgency(testHome)
    const fakeMasterDir = makeAgency(join(testHome, 'master'))

    const uid = statSync(testHome).uid
    const result = await discoverAgencies({ home: testHome, uid })

    expect(result.agencies).toEqual([
      { id: 'master', root: testHome, dir: join(testHome, '.agency') },
    ])
    expect(result.problems).toEqual([
      expect.objectContaining({
        severity: 'error',
        code: 'agency-name',
        path: fakeMasterDir,
      }),
    ])
  })

  it('sorts discovered agencies by id using localeCompare', async () => {
    makeAgency(join(testHome, 'z-agency'))
    makeAgency(join(testHome, 'a-agency'))
    makeAgency(join(testHome, 'm', 'sub'))
    makeAgency(testHome)

    const uid = statSync(testHome).uid
    const result = await discoverAgencies({ home: testHome, uid })
    const ids = result.agencies.map((a) => a.id)
    const expected = [...ids].sort((a, b) => a.localeCompare(b))

    expect(ids).toEqual(expected)
    expect(ids).toHaveLength(4)
  })

  it('records unreadable directories in unreadable', async () => {
    makeAgency(testHome)
    const locked = join(testHome, 'unreadable-dir')
    mkdirSync(locked, { mode: 0o000 })
    chmodRestores.push({ path: locked, mode: 0o700 })

    const uid = statSync(testHome).uid
    const result = await discoverAgencies({ home: testHome, uid })

    expect(result.agencies.map((a) => a.id)).toEqual(['master'])
    if (process.getuid?.() !== 0) {
      expect(result.unreadable).toEqual([locked])
    }
  })
})

describe('agencyId and agencyOf', () => {
  it('computes master for home and POSIX relative paths for subdirectories', () => {
    expect(MASTER).toBe('master')
    const home = join('/tmp', 'home-root')
    expect(agencyId(home, home)).toBe('master')
    expect(agencyId(join(home, 'work', 'widgets'), home)).toBe('work/widgets')
  })

  it('matches the agency with the longest containing root', () => {
    const agencies = [
      { id: 'master', root: '/tmp/home', dir: '/tmp/home/.agency' },
      { id: 'work', root: '/tmp/home/work', dir: '/tmp/home/work/.agency' },
      { id: 'work/widgets', root: '/tmp/home/work/widgets', dir: '/tmp/home/work/widgets/.agency' },
    ]

    expect(agencyOf('/tmp/home', agencies)?.id).toBe('master')
    expect(agencyOf('/tmp/home/work/widgets', agencies)?.id).toBe('work/widgets')
    expect(agencyOf('/tmp/home/work/widgets/src/index.ts', agencies)?.id).toBe('work/widgets')
    expect(agencyOf('/tmp/home/work/widgets-extra/file.ts', agencies)?.id).toBe('work')
    expect(agencyOf('/tmp/home/notes/readme.txt', agencies)?.id).toBe('master')
    expect(agencyOf('/tmp/elsewhere/file.ts', agencies)).toBeUndefined()
  })

  it('compares resolved paths, so another spelling of a root is the same agency', () => {
    const home = join('/tmp', 'home-root')
    expect(agencyId(`${home}/`, home)).toBe('master')
    expect(agencyId(join(home, 'work', 'widgets'), `${home}/.`)).toBe('work/widgets')

    const agencies = [
      { id: 'master', root: '/tmp/home', dir: '/tmp/home/.agency' },
      { id: 'work/widgets', root: '/tmp/home/work/widgets', dir: '/tmp/home/work/widgets/.agency' },
    ]
    // `..` leaves the agency it passes through; a doubled or trailing separator does not.
    expect(agencyOf('/tmp/home/work/widgets/../../notes/readme.txt', agencies)?.id).toBe('master')
    expect(agencyOf('/tmp/home//work/widgets/src', agencies)?.id).toBe('work/widgets')
    expect(agencyOf('/tmp/home/work/widgets/', agencies)?.id).toBe('work/widgets')
  })
})
