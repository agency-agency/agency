import { chmod, mkdir, mkdtemp, readFile, rm, stat, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import {
  issueToken,
  privateDir,
  readToken,
  revokeToken,
  tokenFile,
  tokenSha256,
  verifyToken,
} from '../src/index.ts'

let root: string

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'rpc-token-'))
})

afterEach(async () => {
  await rm(root, { recursive: true, force: true })
})

describe('tokens', () => {
  it('issues 32 random bytes in a 0600 file inside a 0700 dir, and verifies against the sha256', async () => {
    const dir = join(root, 'tokens')
    const issued = await issueToken(dir, 'as-1')
    expect(Buffer.from(issued.token, 'base64url')).toHaveLength(32)
    expect(issued.file).toBe(join(dir, 'as-1.token'))
    expect((await stat(dir)).mode & 0o777).toBe(0o700)
    expect((await stat(issued.file)).mode & 0o777).toBe(0o600)
    expect((await readFile(issued.file, 'utf8')).trim()).toBe(issued.token)
    expect(await readToken(issued.file)).toBe(issued.token)
    expect(issued.sha256).toBe(tokenSha256(issued.token))
    expect(verifyToken(issued.token, issued.sha256)).toBe(true)
  })

  it('a wrong token is refused, and so is anything malformed', async () => {
    const issued = await issueToken(root, 'as-2')
    const other = await issueToken(root, 'as-3')
    expect(verifyToken(other.token, issued.sha256)).toBe(false)
    expect(verifyToken(`${issued.token}x`, issued.sha256)).toBe(false)
    expect(verifyToken('', issued.sha256)).toBe(false)
    expect(verifyToken(undefined, issued.sha256)).toBe(false)
    expect(verifyToken(issued.token, 'short')).toBe(false)
    expect(verifyToken(issued.token, issued.sha256.toUpperCase())).toBe(false)
    expect(verifyToken(issued.token, undefined)).toBe(false)
  })

  it('never overwrites a file or follows a symlink (O_EXCL|O_NOFOLLOW)', async () => {
    await issueToken(root, 'as-4')
    await expect(issueToken(root, 'as-4')).rejects.toMatchObject({ code: 'EEXIST' })
    const target = join(root, 'elsewhere')
    await writeFile(target, 'keep')
    await symlink(target, join(root, 'as-5.token'))
    await expect(issueToken(root, 'as-5')).rejects.toBeDefined()
    expect(await readFile(target, 'utf8')).toBe('keep')
    await expect(readToken(join(root, 'as-5.token'))).rejects.toMatchObject({ code: 'ELOOP' })
  })

  it('refuses ids that could escape the dir; revoke removes and tolerates a missing file', async () => {
    expect(() => tokenFile(root, '../x')).toThrow()
    expect(() => tokenFile(root, '')).toThrow()
    const issued = await issueToken(root, 'as-6')
    await revokeToken(root, 'as-6')
    await expect(stat(issued.file)).rejects.toMatchObject({ code: 'ENOENT' })
    await expect(revokeToken(root, 'as-6')).resolves.toBeUndefined()
  })

  it('privateDir tightens a wider dir to 0700 and refuses a file', async () => {
    const dir = join(root, 'wide')
    await mkdir(dir, { mode: 0o755 })
    await chmod(dir, 0o755)
    await privateDir(dir)
    expect((await stat(dir)).mode & 0o777).toBe(0o700)
    await writeFile(join(root, 'file'), '')
    await expect(privateDir(join(root, 'file'))).rejects.toThrow()
  })
})
