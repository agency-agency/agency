// Derived from deepseek-ai/deepseek-harness@4b399c3 (MIT), packages/util/home-paths/tests/home-paths.spec.ts
// Changed: retargeted to agencyPath and displayPath with agency XDG defaults; dropped dsh and agents cases

import { mkdir, mkdtemp, realpath, rm, symlink, writeFile } from 'node:fs/promises'
import { homedir, tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  AGENCY_HOME_ENV,
  agencyPath,
  canonicalizeWatchPath,
  displayPath,
  expandHomePath,
  type PathCategory,
} from '../src/index.ts'

afterEach(() => {
  vi.unstubAllEnvs()
})

describe('agency path helpers', () => {
  it('names the agency home environment variable', () => {
    expect(AGENCY_HOME_ENV).toBe('AGENCY_HOME')
  })

  it('expands tilde paths without changing non-tilde paths', () => {
    expect(expandHomePath('~')).toBe(homedir())
    expect(expandHomePath('~/work')).toBe(join(homedir(), 'work'))
    expect(expandHomePath('/tmp/work')).toBe('/tmp/work')
    expect(expandHomePath('~other/work')).toBe('~other/work')
  })

  it('expands a backslash tilde prefix', () => {
    expect(expandHomePath('~\\work')).toBe(join(homedir(), 'work'))
  })

  it('joins segments onto an explicit home', () => {
    expect(agencyPath({ category: 'data', home: '~/explicit-home', env: {} }, 'owner', 'file.json')).toBe(
      join(homedir(), 'explicit-home', 'data', 'owner', 'file.json'),
    )
  })

  it('resolves a relative explicit home', () => {
    expect(agencyPath({ category: 'cache', home: './relative-home', env: {} })).toBe(
      resolve('./relative-home/cache'),
    )
  })

  it('uses AGENCY_HOME when no explicit home is given', () => {
    expect(agencyPath({ category: 'state', env: { [AGENCY_HOME_ENV]: '~/env-agency' } })).toBe(
      join(homedir(), 'env-agency', 'state'),
    )
  })

  it('prefers an explicit home over AGENCY_HOME', () => {
    expect(
      agencyPath({
        category: 'config',
        home: '~/explicit-home',
        env: { [AGENCY_HOME_ENV]: '~/env-agency' },
      }),
    ).toBe(join(homedir(), 'explicit-home', 'config'))
  })

  it('treats a whitespace-only AGENCY_HOME as unset', () => {
    expect(agencyPath({ category: 'config', env: { [AGENCY_HOME_ENV]: '   ' } })).toBe(
      join(homedir(), '.config', 'agency'),
    )
  })

  it('reads process.env when the location is a string', () => {
    vi.stubEnv(AGENCY_HOME_ENV, '~/string-home')
    expect(agencyPath('data')).toBe(join(homedir(), 'string-home', 'data'))
  })

  it.each(['config', 'data', 'state', 'cache'] as const)('falls back to the XDG default for %s', (category) => {
    const expected: Record<PathCategory, string> = {
      config: join(homedir(), '.config', 'agency'),
      data: join(homedir(), '.local', 'share', 'agency'),
      state: join(homedir(), '.local', 'state', 'agency'),
      cache: join(homedir(), '.cache', 'agency'),
    }
    expect(agencyPath({ category, env: {} })).toBe(expected[category])
  })

  it('keeps every default category path outside a .agency directory', () => {
    for (const category of ['config', 'data', 'state', 'cache'] as const) {
      const result = agencyPath({ category, env: {} })
      expect(result.split(/[\\/]/)).not.toContain('.agency')
    }
  })

  it.each([
    ['config', 'XDG_CONFIG_HOME', '~/xdg-config'],
    ['data', 'XDG_DATA_HOME', '~/xdg-data'],
    ['state', 'XDG_STATE_HOME', '~/xdg-state'],
    ['cache', 'XDG_CACHE_HOME', '~/xdg-cache'],
  ] as const)('uses %s from %s when AGENCY_HOME is unset', (category, name, value) => {
    expect(agencyPath({ category, env: { [name]: value } })).toBe(
      join(homedir(), value.slice(2), 'agency'),
    )
  })

  it('treats a whitespace-only XDG base as unset', () => {
    expect(agencyPath({ category: 'data', env: { XDG_DATA_HOME: '   ' } })).toBe(
      join(homedir(), '.local', 'share', 'agency'),
    )
  })

  it('displays the home directory as a tilde', () => {
    expect(displayPath(homedir())).toBe('~')
  })

  it('displays paths inside the home directory with a tilde prefix', () => {
    expect(displayPath(join(homedir(), 'a/b'))).toBe('~/a/b')
  })

  it('leaves paths outside the home directory unchanged', () => {
    const outside = `${homedir()}-other`
    expect(displayPath(outside)).toBe(outside)
  })

  it('canonicalizes an existing watcher path through a symlink', async () => {
    const root = await mkdtemp(join(tmpdir(), 'agency-watch-path-'))
    const target = join(root, 'target')
    const alias = join(root, 'alias')
    try {
      await mkdir(target)
      await symlink(target, alias, process.platform === 'win32' ? 'junction' : 'dir')
      await expect(canonicalizeWatchPath(alias)).resolves.toBe(await realpath(target))
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  })

  it('preserves a missing suffix after canonicalizing its ancestor', async () => {
    const root = await mkdtemp(join(tmpdir(), 'agency-watch-path-'))
    const target = join(root, 'target')
    const alias = join(root, 'alias')
    try {
      await mkdir(target)
      await symlink(target, alias, process.platform === 'win32' ? 'junction' : 'dir')
      await expect(canonicalizeWatchPath(join(alias, 'later', 'config.yml'))).resolves.toBe(
        join(await realpath(target), 'later', 'config.yml'),
      )
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  })

  it('rejects a file used as a parent directory', async () => {
    const root = await mkdtemp(join(tmpdir(), 'agency-watch-path-'))
    try {
      const file = join(root, 'file')
      await writeFile(file, 'not a directory')
      await expect(canonicalizeWatchPath(join(file, 'child'))).rejects.toMatchObject({ code: 'ENOTDIR' })
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  })
})
