// Launch tokens. Each worker gets a token file at launch (`AGENCY_FLOOR_TOKEN_FILE`); its `hello` presents the
// token with its `HC_TERMINAL_ID`, and the floor checks it against the sha256 it stored with the binding. The
// token itself is written once and never stored by the floor; the comparison is constant-time.

import { constants } from 'node:fs'
import { open, unlink } from 'node:fs/promises'
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto'
import { join } from 'node:path'

import { ControlError } from './wire.ts'
import { ENV, privateDir, tokenFileOf, type Env } from './env.ts'

export const TOKEN_BYTES = 32

const TOKEN_ID = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/
const SHA256_HEX = /^[0-9a-f]{64}$/

export interface IssuedToken {
  id: string
  /** The token (base64url of 32 random bytes). Hand it to the worker only through its file. */
  token: string
  /** `<dir>/<id>.token`, mode 0600. */
  file: string
  /** What the floor stores and verifies against (hex). */
  sha256: string
}

export function tokenFile(dir: string, id: string): string {
  if (!TOKEN_ID.test(id)) throw new Error(`token id ${JSON.stringify(id)} must be [A-Za-z0-9._-], at most 128`)
  return join(dir, `${id}.token`)
}

export function tokenSha256(token: string): string {
  return createHash('sha256').update(token, 'utf8').digest('hex')
}

/**
 * Write a fresh token for `id` into `dir` (created 0700 when missing). The file is created with
 * `O_CREAT|O_EXCL|O_NOFOLLOW` and mode 0600: an existing file or a symlink in its place is refused.
 */
export async function issueToken(dir: string, id: string): Promise<IssuedToken> {
  const file = tokenFile(dir, id)
  await privateDir(dir)
  const token = randomBytes(TOKEN_BYTES).toString('base64url')
  const flags = constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW
  const handle = await open(file, flags, 0o600)
  try {
    await handle.chmod(0o600)
    await handle.writeFile(`${token}\n`, 'utf8')
  } finally {
    await handle.close()
  }
  return { id, token, file, sha256: tokenSha256(token) }
}

/** Read a token file (no symlinks); the CLI does this inside a worker's terminal. */
export async function readToken(file: string): Promise<string> {
  const handle = await open(file, constants.O_RDONLY | constants.O_NOFOLLOW)
  try {
    return (await handle.readFile('utf8')).trim()
  } finally {
    await handle.close()
  }
}

/** Whether `presented` is the token whose sha256 is `storedSha256`. Constant-time; any malformed input is false. */
export function verifyToken(presented: unknown, storedSha256: unknown): boolean {
  if (typeof presented !== 'string' || presented === '' || typeof storedSha256 !== 'string') return false
  if (!SHA256_HEX.test(storedSha256)) return false
  const actual = createHash('sha256').update(presented, 'utf8').digest()
  return timingSafeEqual(actual, Buffer.from(storedSha256, 'hex'))
}

/** Remove a token file; a missing one is fine. */
export async function revokeToken(dir: string, id: string): Promise<void> {
  try {
    await unlink(tokenFile(dir, id))
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
  }
}

/** What a `hello` carries from a worker's terminal: the terminal's id, and its launch token when there is a token file. */
export interface WorkerHello { terminal: string; token?: string }

/**
 * The `hello` this process says first on a control socket: the worker's own terminal (`HC_TERMINAL_ID`, else `AGENCY_WORKER`) with
 * the launch token its token file holds, or nothing when it is not in a worker's terminal, so the person's socket takes it as
 * the person. The worker-only socket refuses a connection that says nothing, so the floor's verbs and the generic client both
 * say it through this one function. (The MCP bridge says its own on every reconnect, retrying while the binding is written.)
 * @param options.required - the caller is a worker's by its nature (`what` names it): outside a terminal it fails `forbidden`.
 * @throws ControlError `forbidden` when `required` and there is no terminal, or the token file cannot be read.
 */
export async function workerHello(env: Env, options: { required?: boolean; what?: string } = {}): Promise<WorkerHello | undefined> {
  const pick = (name: string): string | undefined => env[name] === undefined || env[name] === '' ? undefined : env[name]
  const terminal = pick(ENV.terminal) ?? pick(ENV.worker)
  const tokenFile = tokenFileOf(env)
  if (options.required && terminal === undefined) {
    throw new ControlError('forbidden', `${options.what ?? 'this'} runs inside a worker's terminal: ${ENV.terminal} is not set`,
      { hint: 'a worker reports on the Ticket the floor launched it for; a person decides with agency eval and agency ticket' })
  }
  if (terminal === undefined || (tokenFile === undefined && !options.required)) return undefined
  if (tokenFile === undefined) return { terminal }
  try {
    return { terminal, token: await readToken(tokenFile) }
  } catch (error) {
    throw new ControlError('forbidden', `cannot read the launch token ${ENV.tokenFile}=${tokenFile}: ${error instanceof Error ? error.message : String(error)}`)
  }
}
