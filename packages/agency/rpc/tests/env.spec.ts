// Donor: agency-agency/agency@0c1631b (nov-spike) packages/agency/rpc/test/env.spec.ts (checkSocketPath, the profile-name refusals, the private directory).
// Changed: the path cases are for AGENCY_CORE_SOCKET, $XDG_RUNTIME_DIR/agency-core/<profile>.sock and /tmp/agency-core-<uid>/<profile>.sock on both systems, each branch with its length limit; the limits are 108 and 104 with "shorter than"; privateDir refuses a wider directory instead of tightening it (DSH's cua rule, shared-native.ts:148-150); worker socket, token and workerEnv cases dropped.
import { chmod, mkdir, mkdtemp, rm, stat, symlink, writeFile } from 'node:fs/promises'
import { userInfo } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { SOCKET_ENV, checkSocketPath, controlSocketPath, privateDir, socketDirectory, sunPathBytes } from '../src/index.ts'

let root: string

beforeEach(async () => {
  root = await mkdtemp('/tmp/agency-rpc-env-')
})

afterEach(async () => {
  await rm(root, { recursive: true, force: true })
})

describe('checkSocketPath', () => {
  it('knows sun_path on Linux and macOS and no other system', () => {
    expect(sunPathBytes('linux')).toBe(108)
    expect(sunPathBytes('darwin')).toBe(104)
    expect(() => sunPathBytes('win32')).toThrow(/win32/)
  })

  it.each([['linux', 108], ['darwin', 104]])('accepts a path shorter than sun_path on %s and refuses one as long', (platform, limit) => {
    const fits = `/${'a'.repeat(limit - 2)}`
    expect(Buffer.byteLength(fits)).toBe(limit - 1)
    expect(checkSocketPath(fits, platform)).toBe(fits)
    expect(() => checkSocketPath(`${fits}a`, platform)).toThrow(new RegExp(`${limit}-byte sun_path of ${platform}`))
  })

  it('measures UTF-8 bytes, not characters', () => {
    const multiByte = '€'.repeat(36)
    expect(Buffer.byteLength(multiByte, 'utf8')).toBe(108)
    expect(() => checkSocketPath(multiByte, 'linux')).toThrow(/108-byte/)
  })
})

describe('controlSocketPath', () => {
  const uid = 1000

  it.each(['linux', 'darwin'])('is $XDG_RUNTIME_DIR/agency-core/<profile>.sock on %s when XDG_RUNTIME_DIR is set, whatever TMPDIR is', (platform) => {
    expect(controlSocketPath({ profile: 'main', uid, platform, env: { XDG_RUNTIME_DIR: '/run/user/1000' } })).toBe('/run/user/1000/agency-core/main.sock')
    expect(controlSocketPath({ profile: 'main', uid, platform, env: { XDG_RUNTIME_DIR: '/run/user/1000', TMPDIR: '/var/folders/q2/T/' } })).toBe('/run/user/1000/agency-core/main.sock')
  })

  it.each(['linux', 'darwin'])('is /tmp/agency-core-<uid>/<profile>.sock on %s when XDG_RUNTIME_DIR is unset or empty, whatever TMPDIR is', (platform) => {
    const want = '/tmp/agency-core-1000/main.sock'
    expect(controlSocketPath({ profile: 'main', uid, platform, env: {} })).toBe(want)
    expect(controlSocketPath({ profile: 'main', uid, platform, env: { XDG_RUNTIME_DIR: '' } })).toBe(want)
    expect(controlSocketPath({ profile: 'main', uid, platform, env: { TMPDIR: '/var/folders/q2/T/' } })).toBe(want)
  })

  it('never names the folder of the running floor', () => {
    expect(controlSocketPath({ profile: 'main', uid, env: {} })).not.toContain('agency-floor')
    expect(socketDirectory(uid)).toBe('/tmp/agency-core-1000')
  })

  it('takes the user id of the running process by default', () => {
    expect(controlSocketPath({ profile: 'main', env: {} })).toBe(`/tmp/agency-core-${userInfo().uid}/main.sock`)
  })

  it('uses $AGENCY_CORE_SOCKET when set and not empty, and ignores it when empty', () => {
    expect(controlSocketPath({ profile: 'main', uid, env: { [SOCKET_ENV]: '/tmp/override.sock' } })).toBe('/tmp/override.sock')
    expect(controlSocketPath({ uid, env: { [SOCKET_ENV]: '/tmp/override.sock' } })).toBe('/tmp/override.sock')
    expect(controlSocketPath({ profile: 'main', uid, env: { [SOCKET_ENV]: '' } })).toBe('/tmp/agency-core-1000/main.sock')
    expect(controlSocketPath({ profile: 'main', uid, env: { [SOCKET_ENV]: '/tmp/override.sock', XDG_RUNTIME_DIR: '/run/user/1000' } })).toBe('/tmp/override.sock')
  })

  it('has no place for a socket without a profile name or the override', () => {
    expect(() => controlSocketPath({ uid, env: {} })).toThrow(/no profile name/)
    expect(() => controlSocketPath({ profile: undefined, uid, env: { [SOCKET_ENV]: '' } })).toThrow(/AGENCY_CORE_SOCKET/)
  })

  it('refuses a profile name that is not one path segment', () => {
    for (const profile of ['../escape', '', '-invalid', '.invalid', 'bad/slash', 'bad space']) {
      expect(() => controlSocketPath({ profile, uid, env: {} }), profile).toThrow(/profile name/)
    }
  })

  it.each([['linux', 108], ['darwin', 104]])('refuses a path at the sun_path limit on %s, from the profile and from the override', (platform, limit) => {
    const base = `${socketDirectory(uid)}/`.length + '.sock'.length
    const fits = 'p'.repeat(limit - 1 - base)
    expect(controlSocketPath({ profile: fits, uid, platform, env: {} })).toHaveLength(limit - 1)
    expect(() => controlSocketPath({ profile: `${fits}p`, uid, platform, env: {} })).toThrow(/sun_path/)
    expect(() => controlSocketPath({ uid, platform, env: { [SOCKET_ENV]: `/${'x'.repeat(limit)}` } })).toThrow(/sun_path/)
  })

  it.each([['linux', 108], ['darwin', 104]])('refuses a path at the sun_path limit on %s under XDG_RUNTIME_DIR', (platform, limit) => {
    const runtime = '/run/user/1000'
    const base = `${runtime}/agency-core/`.length + '.sock'.length
    const fits = 'p'.repeat(limit - 1 - base)
    expect(controlSocketPath({ profile: fits, uid, platform, env: { XDG_RUNTIME_DIR: runtime } })).toHaveLength(limit - 1)
    expect(() => controlSocketPath({ profile: `${fits}p`, uid, platform, env: { XDG_RUNTIME_DIR: runtime } })).toThrow(/sun_path/)
  })
})

describe('privateDir', () => {
  it('creates a missing directory, parents included, with mode 0700', async () => {
    const dir = join(root, 'a', 'new-dir')
    await privateDir(dir)
    const info = await stat(dir)
    expect(info.isDirectory()).toBe(true)
    expect(info.mode & 0o777).toBe(0o700)
  })

  it('accepts a directory that is ours with mode 0700', async () => {
    const dir = join(root, 'ours')
    await mkdir(dir, { mode: 0o700 })
    await expect(privateDir(dir)).resolves.toBeUndefined()
  })

  it('refuses a wider directory and leaves its mode alone', async () => {
    const dir = join(root, 'wide-dir')
    await mkdir(dir, { mode: 0o755 })
    await chmod(dir, 0o755)
    await expect(privateDir(dir)).rejects.toMatchObject({ code: 'SOCKET_DIRECTORY' })
    expect((await stat(dir)).mode & 0o777).toBe(0o755)
  })

  it('refuses a file and a link to a directory', async () => {
    const file = join(root, 'a-file')
    await writeFile(file, 'data')
    await expect(privateDir(file)).rejects.toMatchObject({ code: 'SOCKET_DIRECTORY' })
    const real = join(root, 'real')
    await mkdir(real, { mode: 0o700 })
    const link = join(root, 'link')
    await symlink(real, link)
    await expect(privateDir(link)).rejects.toMatchObject({ code: 'SOCKET_DIRECTORY' })
  })
})
