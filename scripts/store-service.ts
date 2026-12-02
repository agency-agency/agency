// scripts/store-service: the address of the store service, the name of its secret, and reading and writing its two documents.
// Donors: deepseek-ai/deepseek-harness@841f76d3 packages/boot/plugin-market/src/index.ts (`fetchIndexBody`: `redirect: 'error'`, a deadline) and packages/agency/repo-facts/src/agency-index.ts (this repository: https only, http for a loopback address, no credentials in the address).
// Changed: new. The routes and answers are those of services/store (see its README): GET and PUT of /index.json and /sources.txt, the PUT with a bearer secret, answered with {ok, document, changed, kept, sha256, bytes}. No donor has a writer.

import { createHash } from 'node:crypto'

/** The address of the live store service. The one place the publisher names it; `AGENCY_STORE_URL` points it elsewhere (a Worker started locally, a test's stand-in). */
export const STORE_ADDRESS = 'https://store.agency.agency'

/** The environment variable that points the publisher at another service address. */
export const STORE_ADDRESS_ENV = 'AGENCY_STORE_URL'

/** The name of the secret the service accepts a write with: a Worker secret there, a repository secret and an environment variable here. The one place the publisher names it. */
export const STORE_SECRET_NAME = 'STORE_PUBLISH_SECRET'

/** The two documents the service keeps. */
export type StoreDocument = '/index.json' | '/sources.txt'

const REQUEST_TIMEOUT_MS = 30000

/** A failed exchange with the service. `unreachable`: no answer, or a server error. `refused`: the service answered and said no. */
export class StoreServiceError extends Error {
  readonly kind: 'unreachable' | 'refused'
  constructor(kind: 'unreachable' | 'refused', message: string, options?: ErrorOptions) {
    super(message, options)
    this.name = 'StoreServiceError'
    this.kind = kind
  }
}

export interface StoreClientOptions {
  /** The service address; defaults to the environment's `AGENCY_STORE_URL`, else STORE_ADDRESS. */
  readonly address?: string
  /** The write secret; defaults to the environment's STORE_PUBLISH_SECRET. */
  readonly secret?: string
  readonly env?: NodeJS.ProcessEnv
  readonly fetch?: typeof fetch
  readonly timeoutMs?: number
}

const loopback = (host: string): boolean => host === 'localhost' || host === '[::1]' || /^127(?:\.\d{1,3}){3}$/u.test(host)

/** The service address for this environment, checked: https, or http for a loopback address, with no credentials, query or fragment. */
export function storeAddress(options: StoreClientOptions = {}): string {
  const given = options.address ?? (options.env ?? process.env)[STORE_ADDRESS_ENV]?.trim()
  const address = given === undefined || given === '' ? STORE_ADDRESS : given
  if (!URL.canParse(address)) throw new StoreServiceError('refused', `the store address ${JSON.stringify(address)} is not a URL`)
  const url = new URL(address)
  if (url.username !== '' || url.password !== '' || url.search !== '' || url.hash !== '') throw new StoreServiceError('refused', 'the store address must have no credentials, query or fragment')
  if (url.protocol !== 'https:' && !(url.protocol === 'http:' && loopback(url.hostname))) throw new StoreServiceError('refused', 'the store address must be https (http only for a loopback address)')
  return url.origin + url.pathname.replace(/\/+$/u, '')
}

/** The write secret of this environment, or undefined when it is not set or empty. */
export function storeSecret(options: StoreClientOptions = {}): string | undefined {
  const given = options.secret ?? (options.env ?? process.env)[STORE_SECRET_NAME]
  return given === undefined || given === '' ? undefined : given
}

async function exchange(name: StoreDocument, init: RequestInit, options: StoreClientOptions): Promise<Response> {
  const address = storeAddress(options)
  try {
    return await (options.fetch ?? fetch)(`${address}${name}`, { ...init, redirect: 'error', signal: AbortSignal.timeout(options.timeoutMs ?? REQUEST_TIMEOUT_MS) })
  } catch (error) {
    const cause = (error as { cause?: unknown }).cause
    throw new StoreServiceError('unreachable', `the store service at ${address} could not be reached: ${cause instanceof Error ? `${(error as Error).message}: ${cause.message}` : (error as Error).message}`, { cause: error })
  }
}

/**
 * What the service said, without the secret, however it came to be in the text. An error answer is `{"error": code, "reason"?: text}`:
 * the code and the reason are kept, the rest of the body is not. Every answer of the service is JSON, so a body that is not (a host's
 * error page, a proxy's) is not quoted, only said to be another's.
 */
function words(text: string, options: StoreClientOptions): string {
  let said: string
  try {
    const body = JSON.parse(text) as { error?: unknown; reason?: unknown }
    said = typeof body.error === 'string' ? typeof body.reason === 'string' ? `${body.error}: ${body.reason}` : body.error : text
  } catch {
    said = 'an answer that is not JSON, so not the store service\'s'
  }
  const secret = storeSecret(options)
  const clean = secret === undefined ? said : said.split(secret).join('[secret]')
  return clean.replace(/[\u0000-\u001f\u007f]+/gu, ' ').trim().slice(0, 300)
}

/**
 * Read one document.
 * @returns its text, or undefined when the service has no such document (a plain not-found).
 * @throws {StoreServiceError} `unreachable` when there is no answer or the service fails, `refused` for any other answer.
 */
export async function readDocument(name: StoreDocument, options: StoreClientOptions = {}): Promise<string | undefined> {
  const response = await exchange(name, { method: 'GET', headers: { accept: name === '/index.json' ? 'application/json' : 'text/plain' } }, options)
  const text = await response.text()
  if (response.status === 404) return undefined
  if (!response.ok) throw new StoreServiceError(response.status >= 500 ? 'unreachable' : 'refused', `GET ${name} answered HTTP ${String(response.status)}: ${words(text, options)}`)
  return text
}

/** What the service answers to an accepted write. */
export interface Accepted {
  /** False when the document was byte-equal to the current one and nothing was written. */
  readonly changed: boolean
  readonly sha256: string
  readonly bytes: number
}

/**
 * Write one document with the bearer secret, and confirm it by the SHA-256 the service answers (not by a read: the service's storage is eventually consistent and the index is cached).
 * @throws {StoreServiceError} `unreachable` when there is no answer, the service fails (a 5xx: not configured, storage), or its answer does not confirm the document; `refused` when it says no (a wrong secret, a document it does not accept). A refused write changed nothing.
 */
export async function writeDocument(name: StoreDocument, body: string, options: StoreClientOptions = {}): Promise<Accepted> {
  const secret = storeSecret(options)
  if (secret === undefined) throw new StoreServiceError('refused', `${STORE_SECRET_NAME} is not set`)
  const response = await exchange(name, {
    method: 'PUT', body,
    headers: { authorization: `Bearer ${secret}`, 'content-type': name === '/index.json' ? 'application/json' : 'text/plain; charset=utf-8' },
  }, options)
  const text = await response.text()
  if (!response.ok) throw new StoreServiceError(response.status >= 500 ? 'unreachable' : 'refused', `PUT ${name} answered HTTP ${String(response.status)}: ${words(text, options)}`)
  const sent = createHash('sha256').update(body, 'utf8').digest('hex')
  let answer: { ok?: unknown; changed?: unknown; sha256?: unknown; bytes?: unknown } = {}
  try { answer = JSON.parse(text) as typeof answer } catch { /* checked below */ }
  if (answer.ok !== true || answer.sha256 !== sent || typeof answer.changed !== 'boolean') {
    throw new StoreServiceError('unreachable', `PUT ${name} answered HTTP ${String(response.status)} but did not confirm the document (expected sha256 ${sent}): ${words(text, options)}`)
  }
  return { changed: answer.changed, sha256: sent, bytes: Buffer.byteLength(body, 'utf8') }
}
