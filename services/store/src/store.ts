// Donors: services/accounts/packages/variant-cloudflare/src/worker.ts and services/accounts/packages/app/src/app.ts (this
// repository, at d531ba1): a Worker whose errors are `{"error": "<code>"}` JSON, with the app's two security headers on
// every answer, `GET /v1/health` answering `{ok, version}` with `cache-control: no-store`, a bearer read as
// `Bearer <token>`, and a refusal that never carries a secret. The index is checked by the lifted validator
// (packages/util/plugin-market-index, `parseMarketIndex`) and the approved list by the lifted generator's reading of its
// source list (apps/plugin-market-generator/src/sources.ts, `parseSources`), both imported unchanged.
//
// agency's index, served from Workers KV and nothing more: two documents, each kept under its own key whenever one is
// accepted, with a pointer to the current one. The service never deletes or overwrites a kept document. The Worker's
// entry (worker.ts) exports `handle` alone, since workerd refuses a main module that exports anything but handlers.
import type { KVNamespace } from '@cloudflare/workers-types';
import { MarketIndexError, parseMarketIndex } from '../../../packages/util/plugin-market-index/src/index.ts';
import { parseSources } from '../../../apps/plugin-market-generator/src/sources.ts';

export interface Env {
  /** The KV namespace `agency-store`. */
  STORE: KVNamespace;
  /** The bearer secret a publish must carry (deploy/secrets.names). Without it the Worker serves and refuses every write. */
  STORE_PUBLISH_SECRET?: string;
}

/** The version `/v1/health` answers (package.json). */
export const VERSION = '0.1.0';
/** Workers KV's largest value: a larger document could not be kept, so it is refused before anything is written. */
export const MAX_DOCUMENT_BYTES = 25 * 1024 * 1024;
/** The shortest publish secret the Worker accepts: the account service's floor for its own secret (CA_AUTH_SECRET). */
export const MIN_SECRET_LENGTH = 32;

/** On every answer: the account service's two security headers. */
const SECURITY_HEADERS: Readonly<Record<string, string>> = Object.freeze({
  'strict-transport-security': 'max-age=31536000; includeSubDomains',
  'x-content-type-options': 'nosniff',
});

export type DocumentName = 'index.json' | 'sources.txt';

interface Document {
  /** The content type a read answers with. */
  readonly type: string;
  /** The cache a read answers with: the index as raw.githubusercontent.com served it (five minutes), the list never. */
  readonly cache: string;
  /** Why the text is not a valid document, or undefined when it is. */
  readonly check: (text: string, url: URL) => string | undefined;
}

const DOCUMENTS: Readonly<Record<DocumentName, Document>> = {
  'index.json': { type: 'application/json', cache: 'public, max-age=300', check: indexProblem },
  'sources.txt': { type: 'text/plain; charset=utf-8', cache: 'no-store', check: sourcesProblem },
};

/** The key that points at the current document. */
export const currentKey = (name: DocumentName): string => `current/${name}`;
/** The prefix of every kept copy of a document; a kept key is `kept/<name>/<ISO time>/<sha256>`. */
export const keptPrefix = (name: DocumentName): string => `kept/${name}/`;

/** A format-1 index, by the lifted validator; `url` is the address the index is served at (relative icons resolve against it). */
function indexProblem(text: string, url: URL): string | undefined {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch (error) {
    return `the document is not JSON: ${(error as Error).message}`;
  }
  try {
    parseMarketIndex(value, url.href);
  } catch (error) {
    if (error instanceof MarketIndexError) return error.message;
    throw error;
  }
  return undefined;
}

/**
 * One repository address per line, as the lifted generator reads its source list; a package name is not one, and neither is a line
 * with a space in it, which the generator would read as an address with `%20` in it that no publisher reads back.
 */
function sourcesProblem(text: string): string | undefined {
  let sources: ReturnType<typeof parseSources>;
  try {
    sources = parseSources(text);
  } catch (error) {
    return (error as Error).message;
  }
  const lines = text.split(/\r?\n/u).map((line) => line.trim());
  for (const source of sources) {
    if (source.kind === 'npm') return `line ${lines.indexOf(source.line) + 1}: a package name, not a repository address: ${source.line}`;
    if (/\s/u.test(source.line)) return `line ${lines.indexOf(source.line) + 1}: a repository address has no space in it: ${source.line}`;
  }
  return undefined;
}

function json(status: number, body: Record<string, unknown>, headers: Readonly<Record<string, string>> = {}): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...SECURITY_HEADERS, 'content-type': 'application/json', 'cache-control': 'no-store', ...headers },
  });
}

const notFound = (): Response => json(404, { error: 'not_found' });
const storageUnavailable = (): Response => json(503, { error: 'storage_unavailable' });

function hex(bytes: ArrayBuffer): string {
  return [...new Uint8Array(bytes)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

/** The SHA-256 at the end of a kept key. */
const shaOf = (kept: string): string => kept.slice(kept.lastIndexOf('/') + 1);

/** Whether the request carries `Bearer <secret>`. Both sides are hashed first, so the comparison takes the same time whatever the token's length. */
async function authorized(request: Request, secret: string): Promise<boolean> {
  const token = /^Bearer\s+(\S+)$/iu.exec(request.headers.get('authorization') ?? '')?.[1];
  if (token === undefined) return false;
  const encode = (value: string) => crypto.subtle.digest('SHA-256', new TextEncoder().encode(value));
  const [given, expected] = await Promise.all([encode(token), encode(secret)]);
  return crypto.subtle.timingSafeEqual(given, expected);
}

/** The request body, or undefined once it is larger than MAX_DOCUMENT_BYTES (declared or counted as it arrives). */
async function boundedBody(request: Request): Promise<Uint8Array | undefined> {
  const declared = request.headers.get('content-length');
  if (declared !== null && Number(declared) > MAX_DOCUMENT_BYTES) return undefined;
  const chunks: Uint8Array[] = [];
  let total = 0;
  if (request.body !== null) {
    const reader = request.body.getReader();
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > MAX_DOCUMENT_BYTES) {
        await reader.cancel();
        return undefined;
      }
      chunks.push(value);
    }
  }
  const body = new Uint8Array(total);
  let at = 0;
  for (const chunk of chunks) {
    body.set(chunk, at);
    at += chunk.byteLength;
  }
  return body;
}

async function read(name: DocumentName, env: Env): Promise<Response> {
  const document = DOCUMENTS[name];
  let kept: string | null;
  let body: ArrayBuffer | null;
  try {
    kept = await env.STORE.get(currentKey(name));
    if (kept === null) {
      if (name === 'index.json') return notFound();
      return new Response('', { status: 200, headers: { ...SECURITY_HEADERS, 'content-type': document.type, 'cache-control': document.cache, 'access-control-allow-origin': '*' } });
    }
    if (!kept.startsWith(keptPrefix(name))) {
      console.error(`agency-store: ${currentKey(name)} does not name a kept ${name}`);
      return storageUnavailable();
    }
    body = await env.STORE.get(kept, 'arrayBuffer');
  } catch (error) {
    console.error(`agency-store: reading ${name} failed: ${String(error)}`);
    return storageUnavailable();
  }
  if (body === null) {
    console.error(`agency-store: ${currentKey(name)} names ${kept}, which is not there`);
    return storageUnavailable();
  }
  return new Response(body, {
    status: 200,
    headers: {
      ...SECURITY_HEADERS,
      'content-type': document.type,
      'cache-control': document.cache,
      etag: `"${shaOf(kept)}"`,
      'access-control-allow-origin': '*',
    },
  });
}

async function write(name: DocumentName, request: Request, env: Env): Promise<Response> {
  const secret = env.STORE_PUBLISH_SECRET;
  if (typeof secret !== 'string' || secret.length < MIN_SECRET_LENGTH) return json(503, { error: 'not_configured' });
  if (!(await authorized(request, secret))) return json(401, { error: 'unauthorized' }, { 'www-authenticate': 'Bearer' });
  const body = await boundedBody(request);
  if (body === undefined) return json(413, { error: 'payload_too_large', limit: 'bytes', max: MAX_DOCUMENT_BYTES });
  let text: string;
  try {
    // The byte order mark is kept in the text, as Node's reading of the file keeps it, so a document a client could not parse is refused here.
    text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(body);
  } catch {
    return json(400, { error: 'invalid_request', reason: 'the document is not UTF-8 text' });
  }
  const reason = DOCUMENTS[name].check(text, new URL(`/${name}`, request.url));
  if (reason !== undefined) return json(400, { error: 'invalid_request', reason });
  const sha256 = hex(await crypto.subtle.digest('SHA-256', body));
  const answer = (changed: boolean, kept: string) => json(200, { ok: true, document: name, changed, kept, sha256, bytes: body.byteLength });
  try {
    const current = await env.STORE.get(currentKey(name));
    if (current !== null && current.startsWith(keptPrefix(name)) && shaOf(current) === sha256) return answer(false, current);
    const kept = `${keptPrefix(name)}${new Date().toISOString()}/${sha256}`;
    // The copy first, then the pointer: a write that fails half way leaves the current document current.
    await env.STORE.put(kept, body);
    await env.STORE.put(currentKey(name), kept);
    return answer(true, kept);
  } catch (error) {
    console.error(`agency-store: writing ${name} failed: ${String(error)}`);
    return storageUnavailable();
  }
}

const ROUTES: Readonly<Record<string, { readonly allow: string; readonly handle: (request: Request, env: Env) => Promise<Response> | Response }>> = {
  '/index.json': { allow: 'GET, HEAD, PUT', handle: (request, env) => (request.method === 'PUT' ? write('index.json', request, env) : read('index.json', env)) },
  '/sources.txt': { allow: 'GET, HEAD, PUT', handle: (request, env) => (request.method === 'PUT' ? write('sources.txt', request, env) : read('sources.txt', env)) },
  '/v1/health': { allow: 'GET, HEAD', handle: () => json(200, { ok: true, version: VERSION }) },
};

async function route(request: Request, env: Env): Promise<Response> {
  const path = new URL(request.url).pathname;
  const found = Object.hasOwn(ROUTES, path) ? ROUTES[path] : undefined;
  if (found === undefined) return notFound();
  if (!found.allow.split(', ').includes(request.method)) return json(405, { error: 'method_not_allowed' }, { allow: found.allow });
  return found.handle(request, env);
}

/** The Worker's `fetch`: every answer is one of the contract's, and a `HEAD` answer has no body. */
export async function handle(request: Request, env: Env): Promise<Response> {
  let response: Response;
  try {
    response = await route(request, env);
  } catch (error) {
    console.error(`agency-store: ${request.method} ${new URL(request.url).pathname} failed: ${String(error)}`);
    response = json(500, { error: 'internal' });
  }
  return request.method === 'HEAD' ? new Response(null, response) : response;
}
