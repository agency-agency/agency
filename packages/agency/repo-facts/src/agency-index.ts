// Donors: deepseek-ai/deepseek-harness@841f76d3 packages/boot/plugin-market/src/index.ts (`fetchIndexBody`: `redirect: 'error'`, the body read under a size bound as it arrives, a deadline; `fetchTimeoutMs` 15000 and `maxBytes` 128 MiB, 113-126) and packages/boot/plugin-market/src/index-url.ts (`normalizeIndexUrl`: http and https, no credentials, no fragment); packages/util/plugin-market-index/src/index.ts (`parseMarketIndex`, imported).
// Changed: the address is an argument, plain http is allowed only for a loopback address, and the raw plugin entries are returned beside the parsed index, because the optional members of agency's index are not in the lifted parser's result. A failure is a value, never a throw. The one way to point a core at another index is the AGENCY_INDEX_URL environment variable (the name table's `AGENCY_` prefix), which each plugin that reads agency's index reads once through `agencyIndexUrl`, when the core starts it.
import { parseMarketIndex, type MarketIndex } from '@agency-agency/plugin-market-index'

/** The address of the curated index that agency ships, served by the store service (services/store). */
export const AGENCY_INDEX_URL = 'https://store.agency.agency/index.json'

/** The environment variable that points a core at another index than the one agency ships, such as a test's stand-in on loopback. */
export const AGENCY_INDEX_ENV = 'AGENCY_INDEX_URL'

/**
 * The address of agency's index for this core.
 * @param env - the environment the core started with.
 * @returns AGENCY_INDEX_URL from `env` when it is set and not empty, else the constant. Each plugin that reads agency's index calls this once, when the core starts it.
 */
export function agencyIndexUrl(env: NodeJS.ProcessEnv = process.env): string {
  const given = env[AGENCY_INDEX_ENV]?.trim()
  return given === undefined || given === '' ? AGENCY_INDEX_URL : given
}

const FETCH_TIMEOUT_MS = 15000
const MAX_BYTES = 128 * 1024 * 1024

export interface FetchIndexOptions {
  /** Deadline of the request; defaults to DSH's 15000. */
  readonly timeoutMs?: number
}

/** What reading agency's index gave: the parsed index and the entries as the file wrote them, or the reason it could not be read. */
export type AgencyIndex =
  | { readonly ok: true; readonly url: string; readonly index: MarketIndex; readonly entries: readonly Record<string, unknown>[] }
  | { readonly ok: false; readonly url: string; readonly error: string }

function loopback(host: string): boolean {
  return host === 'localhost' || host === '[::1]' || /^127(?:\.\d{1,3}){3}$/.test(host)
}

async function body(response: Response): Promise<string> {
  const chunks: Uint8Array[] = []
  let total = 0
  for await (const chunk of response.body as ReadableStream<Uint8Array>) {
    total += chunk.length
    if (total > MAX_BYTES) throw new Error(`the index is larger than ${String(MAX_BYTES)} bytes`)
    chunks.push(chunk)
  }
  return Buffer.concat(chunks).toString('utf8')
}

/**
 * Fetch and parse agency's own index.
 * @param url - the index address; https, or http for a loopback address.
 * @param options - the deadline.
 * @returns the index and its raw entries, or `{ok: false, error}` when the address is refused, the host cannot be reached or redirects, the answer is not a success, or the file is not a format-1 index. It never throws, so "could not be read" differs from "not listed".
 */
export async function fetchAgencyIndex(url: string = AGENCY_INDEX_URL, options: FetchIndexOptions = {}): Promise<AgencyIndex> {
  const refused = (error: string): AgencyIndex => ({ ok: false, url, error })
  if (!URL.canParse(url)) return refused('the index address is not a URL')
  const address = new URL(url)
  if (address.username !== '' || address.password !== '' || address.hash !== '') return refused('the index address must have no credentials and no fragment')
  if (address.protocol !== 'https:' && !(address.protocol === 'http:' && loopback(address.hostname))) {
    return refused('the index address must be https (http only for a loopback address)')
  }
  try {
    const response = await fetch(address, { redirect: 'error', signal: AbortSignal.timeout(options.timeoutMs ?? FETCH_TIMEOUT_MS) })
    if (!response.ok) {
      await response.body?.cancel()
      return refused(`the index answered HTTP ${String(response.status)}`)
    }
    const document: unknown = JSON.parse(await body(response))
    const index = parseMarketIndex(document, address.href)
    const raw = (document as { plugins: unknown[] }).plugins
    return { ok: true, url, index, entries: raw.map(entry => entry as Record<string, unknown>) }
  } catch (error) {
    // fetch reports its cause, such as an unexpected redirect, one level down.
    const cause = (error as { cause?: unknown }).cause
    return refused(cause instanceof Error ? `${(error as Error).message}: ${cause.message}` : (error as Error).message)
  }
}
