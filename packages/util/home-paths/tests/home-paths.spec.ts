import { mkdir, mkdtemp, realpath, rm, symlink, writeFile } from 'node:fs/promises'
import { homedir, tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  AGENTS_HOME_DIR_NAME,
  DEFAULT_AGENTS_HOME_DISPLAY,
  DEFAULT_DSH_HOME_DISPLAY,
  DSH_HOME_DIR_NAME,
  agentsHomeDisplay,
  canonicalizeWatchPath,
  defaultAgentsHome,
  defaultDshHome,
  agencyCachePath,
  agencyHomeDisplay,
  agencyHomePath,
  agencyPath,
  expandHomePath,
  resolveAgentsHome,
  resolveDshHome,
} from '@agency-agency/home-paths'

afterEach(() => {
  vi.unstubAllEnvs()
})

describe('agency path helpers', () => {
  it('owns the shared default DSH home directory name', () => {
    expect(DSH_HOME_DIR_NAME).toBe('.agency/core')
    expect(DEFAULT_DSH_HOME_DISPLAY).toBe('~/.agency/core')
    expect(defaultDshHome()).toBe(join(homedir(), '.agency/core'))
  })

  it('expands tilde paths without changing non-tilde paths', () => {
    expect(expandHomePath('~')).toBe(homedir())
    expect(expandHomePath('~/.agency/core')).toBe(join(homedir(), '.agency/core'))
    expect(expandHomePath('~\\.agency/core')).toBe(join(homedir(), '.agency/core'))
    expect(expandHomePath('/tmp/.agency/core')).toBe('/tmp/.agency/core')
    expect(expandHomePath('~other/.agency/core')).toBe('~other/.agency/core')
  })

  it('resolves explicit path before AGENCY_HOME and the default', () => {
    const envHome = join(homedir(), 'env-dsh')

    expect(resolveDshHome('/tmp/explicit-dsh', { AGENCY_HOME: '~/env-dsh' })).toBe(resolve('/tmp/explicit-dsh'))
    expect(resolveDshHome(undefined, { AGENCY_HOME: '~/env-dsh' })).toBe(envHome)
    expect(resolveDshHome(undefined, {})).toBe(defaultDshHome())
  })

  it('treats an empty or whitespace-only AGENCY_HOME as unset', () => {
    expect(resolveDshHome(undefined, { AGENCY_HOME: '' })).toBe(defaultDshHome())
    expect(resolveDshHome(undefined, { AGENCY_HOME: '   ' })).toBe(defaultDshHome())
  })

  it('joins child segments onto the resolved AGENCY_HOME', () => {
    vi.stubEnv('AGENCY_HOME', '~/env-dsh')
    expect(agencyHomePath()).toBe(join(homedir(), 'env-dsh'))
    expect(agencyHomePath('storages', 'cache')).toBe(join(homedir(), 'env-dsh', 'storages', 'cache'))
  })

  it('labels a resolved home by whether it is the default root', () => {
    expect(agencyHomeDisplay(resolve(defaultDshHome()))).toBe('~/.agency/core')
    expect(agencyHomeDisplay('/some/other/root')).toBe('$AGENCY_HOME')
  })

  it('owns the shared default agents home directory name', () => {
    expect(AGENTS_HOME_DIR_NAME).toBe('.agents')
    expect(DEFAULT_AGENTS_HOME_DISPLAY).toBe('~/.agents')
    expect(defaultAgentsHome()).toBe(join(homedir(), '.agents'))
  })

  it('resolves an explicit agents home before AGENCY_AGENTS_HOME and the default', () => {
    const envHome = join(homedir(), 'env-agents')

    expect(resolveAgentsHome('/tmp/explicit-agents', { AGENCY_AGENTS_HOME: '~/env-agents' })).toBe(resolve('/tmp/explicit-agents'))
    expect(resolveAgentsHome(undefined, { AGENCY_AGENTS_HOME: '~/env-agents' })).toBe(envHome)
    expect(resolveAgentsHome(undefined, {})).toBe(defaultAgentsHome())
  })

  it('treats an empty or whitespace-only AGENCY_AGENTS_HOME as unset', () => {
    expect(resolveAgentsHome(undefined, { AGENCY_AGENTS_HOME: '' })).toBe(defaultAgentsHome())
    expect(resolveAgentsHome(undefined, { AGENCY_AGENTS_HOME: '   ' })).toBe(defaultAgentsHome())
  })

  it('labels a resolved agents home by whether it is the default root', () => {
    expect(agentsHomeDisplay(resolve(defaultAgentsHome()))).toBe('~/.agents')
    expect(agentsHomeDisplay('/some/other/root')).toBe('$AGENCY_AGENTS_HOME')
  })

  it.each([
    [undefined, join(homedir(), '.agency/core')],
    ['', join(homedir(), '.agency/core')],
    ['   ', join(homedir(), '.agency/core')],
    ['~/env-dsh', join(homedir(), 'env-dsh')],
    ['./relative-dsh', resolve('./relative-dsh')],
  ] as const)('resolves cache paths with AGENCY_HOME=%j', (home, expectedHome) => {
    vi.stubEnv('AGENCY_HOME', home)
    try {
      expect(agencyCachePath()).toBe(join(expectedHome, 'cache'))
      expect(agencyCachePath('models', 'index.json')).toBe(join(expectedHome, 'cache', 'models', 'index.json'))
    } finally {
      vi.unstubAllEnvs()
    }
  })

  it('resolves configured cache homes before the environment', () => {
    vi.stubEnv('AGENCY_HOME', '~/env-dsh')
    try {
      expect(agencyCachePath({ agencyHome: '~/explicit-dsh' })).toBe(join(homedir(), 'explicit-dsh', 'cache'))
      expect(agencyCachePath({ agencyHome: './explicit-dsh' }, 'attachments', 'request-images'))
        .toBe(resolve('./explicit-dsh/cache/attachments/request-images'))
      expect(agencyCachePath({}, 'attachments')).toBe(join(homedir(), 'env-dsh', 'cache', 'attachments'))
    } finally {
      vi.unstubAllEnvs()
    }
  })

  it.each([
    [undefined, join(homedir(), '.agency/core')],
    ['', join(homedir(), '.agency/core')],
    ['~/env-dsh', join(homedir(), 'env-dsh')],
    ['./relative-dsh', resolve('./relative-dsh')],
  ] as const)('resolves category paths with AGENCY_HOME=%j', (home, expectedHome) => {
    vi.stubEnv('AGENCY_HOME', home)
    for (const category of ['config', 'data', 'state', 'cache', 'backup'] as const) {
      expect(agencyPath(category)).toBe(join(expectedHome, category))
      expect(agencyPath(category, 'owner', 'file.json')).toBe(join(expectedHome, category, 'owner', 'file.json'))
    }
  })

  it('resolves a configured category home before the environment', () => {
    vi.stubEnv('AGENCY_HOME', '~/env-dsh')
    expect(agencyPath({ category: 'state', agencyHome: '~/explicit-dsh' }, 'logs')).toBe(join(homedir(), 'explicit-dsh', 'state', 'logs'))
    expect(agencyPath({ category: 'data', agencyHome: undefined })).toBe(join(homedir(), 'env-dsh', 'data'))
  })

  it('canonicalizes a watcher ancestor while preserving a missing suffix', async () => {
    const root = await mkdtemp(join(tmpdir(), 'dsh-watch-path-'))
    const target = join(root, 'target')
    const alias = join(root, 'alias')
    try {
      await mkdir(target)
      await symlink(target, alias, process.platform === 'win32' ? 'junction' : 'dir')
      await expect(canonicalizeWatchPath(alias)).resolves.toBe(await realpath(target))
      await expect(canonicalizeWatchPath(join(alias, 'later', 'config.yml'))).resolves.toBe(
        join(await realpath(target), 'later', 'config.yml'),
      )
      const file = join(root, 'file')
      await writeFile(file, 'not a directory')
      await expect(canonicalizeWatchPath(join(file, 'child'))).rejects.toMatchObject({ code: 'ENOTDIR' })
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  })
})
