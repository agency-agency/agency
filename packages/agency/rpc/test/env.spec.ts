import { chmod, mkdir, mkdtemp, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import {
  ENV,
  SOCKET_DIR,
  SOCKET_PATH_MAX,
  checkSocketPath,
  controlSocketPath,
  privateDir,
  tokenFileOf,
  workerEnv,
  workerSocketPath,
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

  describe('controlSocketPath', () => {
    it('uses $AGENCY_FLOOR_SOCKET when set and non-empty', () => {
      expect(controlSocketPath({ profile: 'main', env: { [ENV.socket]: '/tmp/override.sock', XDG_RUNTIME_DIR: '/run/user/1000' } })).toBe('/tmp/override.sock')
    })

    it('ignores $AGENCY_FLOOR_SOCKET if empty', () => {
      expect(controlSocketPath({ profile: 'main', env: { [ENV.socket]: '', XDG_RUNTIME_DIR: '/run/user/1000' } })).toBe(`/run/user/1000/${SOCKET_DIR}/main.sock`)
    })

    it('uses $XDG_RUNTIME_DIR/agency-floor/<profile>.sock, and has no place for a socket without either variable', () => {
      expect(controlSocketPath({ profile: 'floor', env: { XDG_RUNTIME_DIR: '/run/user/1000' } })).toBe('/run/user/1000/agency-floor/floor.sock')
      expect(() => controlSocketPath({ profile: 'floor', env: {} })).toThrow(/XDG_RUNTIME_DIR/)
      expect(() => controlSocketPath({ profile: 'floor', env: { XDG_RUNTIME_DIR: '', XDG_STATE_HOME: '/custom/state' } })).toThrow(/XDG_RUNTIME_DIR/)
    })

    it('refuses bad profile names, among them one the worker-only socket would take', () => {
      for (const profile of ['../escape', '', '-invalid', '.invalid', 'bad/slash', 'bad space', 'x.worker']) {
        expect(() => controlSocketPath({ profile, env: { XDG_RUNTIME_DIR: '/run' } })).toThrow(/profile/)
      }
    })

    it('refuses socket paths exceeding 107 bytes', () => {
      expect(() => controlSocketPath({ profile: 'p', env: { XDG_RUNTIME_DIR: `/${'r'.repeat(100)}` } })).toThrow(/107-byte/)
      expect(() => controlSocketPath({ profile: 'p', env: { [ENV.socket]: `/${'x'.repeat(107)}` } })).toThrow(/107-byte/)
    })

    it('has a worker-only socket beside it, and the one scheme names no core-only variable', () => {
      expect(workerSocketPath('/run/user/1000/agency-floor/floor.sock')).toBe('/run/user/1000/agency-floor/floor.worker.sock')
      expect(workerSocketPath('/tmp/x')).toBe('/tmp/x.worker.sock')
      expect(Object.values(ENV)).not.toContain('AGENCY_CORE_SOCKET')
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

  it('workerEnv names the plan §2.6 variables', () => {
    expect(
      workerEnv({ socket: '/s', tokenFile: '/t', worker: 'w', ticket: 'tk', assignment: 'as', recipe: 'claude' }),
    ).toEqual({
      AGENCY_FLOOR_SOCKET: '/s',
      AGENCY_FLOOR_TOKEN_FILE: '/t',
      AGENCY_FLOOR_LAUNCH_FILE: '/t',
      AGENCY_WORKER: 'w',
      AGENCY_TICKET: 'tk',
      AGENCY_ASSIGNMENT: 'as',
      AGENCY_RECIPE: 'claude',
    })
    expect(workerEnv({ socket: '/s', tokenFile: '/t', worker: 'brain' })).toEqual({
      AGENCY_FLOOR_SOCKET: '/s',
      AGENCY_FLOOR_TOKEN_FILE: '/t',
      AGENCY_FLOOR_LAUNCH_FILE: '/t',
      AGENCY_WORKER: 'brain',
    })
  })

  it('the launch token file has a twin name that no credential scrub matches, and readers take either', () => {
    // dsh 0.2.2 drops /KEY|PASSWORD|SECRET|TOKEN/i names from what its bash runs (measured in H1)
    const scrub = /KEY|PASSWORD|SECRET|TOKEN/i
    const env = workerEnv({ socket: '/s', tokenFile: '/t', worker: 'w' })
    const scrubbed = Object.fromEntries(Object.entries(env).filter(([name]) => !scrub.test(name)))
    expect(scrubbed[ENV.launchFile]).toBe('/t')
    expect(tokenFileOf(scrubbed)).toBe('/t')
    expect(tokenFileOf({ [ENV.tokenFile]: '/a', [ENV.launchFile]: '/b' })).toBe('/a')
    expect(tokenFileOf({ [ENV.tokenFile]: '', [ENV.launchFile]: '/b' })).toBe('/b')
    expect(tokenFileOf({})).toBeUndefined()
  })
})
