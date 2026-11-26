import { chmod, mkdir, mkdtemp, rm, stat, writeFile } from 'node:fs/promises'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import {
  CORE_ENV,
  CORE_SOCKET_DIR,
  SOCKET_PATH_MAX,
  checkSocketPath,
  coreSocketPath,
  privateDir,
} from '../src/index.ts'

let root: string

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'rpc-env-'))
})

afterEach(async () => {
  await rm(root, { recursive: true, force: true })
})

describe('env', () => {
  describe('checkSocketPath', () => {
    it('accepts paths up to SOCKET_PATH_MAX bytes', () => {
      const ok = `/${'a'.repeat(SOCKET_PATH_MAX - 1)}`
      expect(checkSocketPath(ok)).toBe(ok)
    })

    it('rejects paths exceeding SOCKET_PATH_MAX bytes', () => {
      const tooLong = `/${'a'.repeat(SOCKET_PATH_MAX)}`
      expect(() => checkSocketPath(tooLong)).toThrow(/107-byte/)
    })

    it('measures UTF-8 bytes, not characters', () => {
      const multiByte = '€'.repeat(36)
      expect(Buffer.byteLength(multiByte, 'utf8')).toBe(108)
      expect(() => checkSocketPath(multiByte)).toThrow(/107-byte/)
    })
  })

  describe('coreSocketPath', () => {
    it('uses $AGENCY_CORE_SOCKET when set and non-empty', () => {
      expect(
        coreSocketPath({
          profile: 'main',
          env: {
            [CORE_ENV.socket]: '/tmp/override.sock',
            XDG_RUNTIME_DIR: '/run/user/1000',
          },
        }),
      ).toBe('/tmp/override.sock')
    })

    it('ignores $AGENCY_CORE_SOCKET if empty', () => {
      expect(
        coreSocketPath({
          profile: 'main',
          env: {
            [CORE_ENV.socket]: '',
            XDG_RUNTIME_DIR: '/run/user/1000',
          },
        }),
      ).toBe(`/run/user/1000/${CORE_SOCKET_DIR}/main.sock`)
    })

    it('uses $XDG_RUNTIME_DIR/agency-core/<profile>.sock when set and non-empty', () => {
      expect(
        coreSocketPath({
          profile: 'test-profile',
          env: { XDG_RUNTIME_DIR: '/run/user/1000' },
        }),
      ).toBe('/run/user/1000/agency-core/test-profile.sock')
    })

    it('falls back to $XDG_STATE_HOME/agency/run/<profile>.sock when XDG_RUNTIME_DIR is absent or empty', () => {
      expect(
        coreSocketPath({
          profile: 'state-profile',
          env: { XDG_STATE_HOME: '/custom/state' },
        }),
      ).toBe('/custom/state/agency/run/state-profile.sock')

      expect(
        coreSocketPath({
          profile: 'state-profile',
          env: { XDG_RUNTIME_DIR: '', XDG_STATE_HOME: '/custom/state' },
        }),
      ).toBe('/custom/state/agency/run/state-profile.sock')
    })

    it('falls back to ~/.local/state/agency/run/<profile>.sock when both XDG_RUNTIME_DIR and XDG_STATE_HOME are absent or empty', () => {
      expect(
        coreSocketPath({
          profile: 'home-profile',
          env: {},
        }),
      ).toBe(join(homedir(), '.local', 'state', 'agency', 'run', 'home-profile.sock'))

      expect(
        coreSocketPath({
          profile: 'home-profile',
          env: { XDG_RUNTIME_DIR: '', XDG_STATE_HOME: '' },
        }),
      ).toBe(join(homedir(), '.local', 'state', 'agency', 'run', 'home-profile.sock'))
    })

    it('refuses bad profile names', () => {
      expect(() => coreSocketPath({ profile: '../escape', env: { XDG_RUNTIME_DIR: '/run' } })).toThrow(/profile/)
      expect(() => coreSocketPath({ profile: '', env: { XDG_RUNTIME_DIR: '/run' } })).toThrow(/profile/)
      expect(() => coreSocketPath({ profile: '-invalid', env: { XDG_RUNTIME_DIR: '/run' } })).toThrow(/profile/)
      expect(() => coreSocketPath({ profile: '.invalid', env: { XDG_RUNTIME_DIR: '/run' } })).toThrow(/profile/)
      expect(() => coreSocketPath({ profile: 'bad/slash', env: { XDG_RUNTIME_DIR: '/run' } })).toThrow(/profile/)
      expect(() => coreSocketPath({ profile: 'bad space', env: { XDG_RUNTIME_DIR: '/run' } })).toThrow(/profile/)
    })

    it('refuses socket paths exceeding 107 bytes', () => {
      expect(() =>
        coreSocketPath({
          profile: 'p',
          env: { XDG_RUNTIME_DIR: `/${'r'.repeat(100)}` },
        }),
      ).toThrow(/107-byte/)

      expect(() =>
        coreSocketPath({
          profile: 'p',
          env: { XDG_STATE_HOME: `/${'s'.repeat(100)}` },
        }),
      ).toThrow(/107-byte/)

      expect(() =>
        coreSocketPath({
          profile: 'p',
          env: { [CORE_ENV.socket]: `/${'x'.repeat(107)}` },
        }),
      ).toThrow(/107-byte/)
    })
  })

  describe('privateDir', () => {
    it('creates missing directory with mode 0700', async () => {
      const dir = join(root, 'new-dir')
      await privateDir(dir)
      const st = await stat(dir)
      expect(st.isDirectory()).toBe(true)
      expect(st.mode & 0o777).toBe(0o700)
    })

    it('tightens wider directory mode to 0700', async () => {
      const dir = join(root, 'wide-dir')
      await mkdir(dir, { mode: 0o755 })
      await chmod(dir, 0o755)
      await privateDir(dir)
      expect((await stat(dir)).mode & 0o777).toBe(0o700)
    })

    it('refuses a file', async () => {
      const file = join(root, 'a-file')
      await writeFile(file, 'data')
      await expect(privateDir(file)).rejects.toThrow(/EEXIST|not a directory/)
    })
  })
})
