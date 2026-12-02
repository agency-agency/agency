// Donor: services/accounts/packages/variant-cloudflare/test/worker/live.test.ts (this repository, at d531ba1): the Worker
// inside workerd with its local bindings and a secret made for the run, called through its handler with bindings a test
// changes, and through the entry workerd loads.
// Every route and every refusal of the store service; a refused document changes nothing; accepted documents are all
// kept and the last one is current; the secret is in no answer and no log line.
import { env, reset } from 'cloudflare:test';
import { exports } from 'cloudflare:workers';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MAX_DOCUMENT_BYTES, handle, type Env } from '../../src/store.ts';

const BASE = 'https://store.example.test';
const bindings = env as unknown as Env & { STORE_PUBLISH_SECRET: string };
const SECRET = bindings.STORE_PUBLISH_SECRET;
const KEPT_INDEX = /^kept\/index\.json\/\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z\/[0-9a-f]{64}$/;
const KEPT_SOURCES = /^kept\/sources\.txt\/\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z\/[0-9a-f]{64}$/;

beforeEach(() => reset());
afterEach(() => vi.restoreAllMocks());

/** The index agency's repository held as store/index.json: format 1 with agency's optional members. */
const INDEX_A = `${JSON.stringify(
  {
    format: 1,
    title: 'agency',
    description: 'The plugins agency lists.',
    plugins: [
      {
        name: 'agency-example-plugin',
        title: 'agency-example-plugin',
        description: 'The smallest agency plugin: one row that registers one command.',
        repository: { url: 'https://github.com/agency-agency/example-plugin' },
        versions: [{ version: '1.0.0', publishTimestamp: 1796150745, source: { type: 'git', url: 'https://github.com/agency-agency/example-plugin', commit: '9437b7ea94b0330167e37bca0ae2f855606e00cf' } }],
        publisher: 'agency-agency',
        license: 'MIT',
        metadata: { labels: ['first-party'] },
      },
    ],
    metadata: { labels: { 'first-party': { title: 'First-party' } } },
  },
  null,
  2,
)}\n`;
/** A second index: a newer version beside the first, and a plugin someone else publishes. */
const INDEX_B = INDEX_A.replace(
  '"versions": [',
  '"versions": [\n        {\n          "version": "1.1.0",\n          "publishTimestamp": 1796200000,\n          "source": {\n            "type": "git",\n            "url": "https://github.com/agency-agency/example-plugin",\n            "commit": "1111111111111111111111111111111111111111"\n          }\n        },',
);
const SOURCES_A = '# approved third-party plugins\r\nhttps://github.com/someone/a-plugin\r\n\r\nhttps://github.com/someone-else/b-plugin.git\r\n';
const SOURCES_B = 'https://github.com/someone/a-plugin/\n';

const sha256 = async (text: string | Uint8Array) =>
  [...new Uint8Array(await crypto.subtle.digest('SHA-256', typeof text === 'string' ? new TextEncoder().encode(text) : text))].map((b) => b.toString(16).padStart(2, '0')).join('');

function call(path: string, init: RequestInit = {}, on: Env = bindings): Promise<Response> {
  return handle(new Request(BASE + path, init), on);
}

function put(path: string, body: BodyInit | null, token: string | undefined = SECRET, on: Env = bindings, headers: Record<string, string> = {}): Promise<Response> {
  return call(path, { method: 'PUT', body, headers: { ...(token === undefined ? {} : { authorization: `Bearer ${token}` }), ...headers } }, on);
}

async function keys(): Promise<string[]> {
  return (await bindings.STORE.list()).keys.map((k) => k.name).sort();
}

function expectSecurityHeaders(res: Response) {
  expect(res.headers.get('strict-transport-security')).toBe('max-age=31536000; includeSubDomains');
  expect(res.headers.get('x-content-type-options')).toBe('nosniff');
}

async function expectError(res: Response, status: number, body: Record<string, unknown>) {
  expect(res.status).toBe(status);
  expect(res.headers.get('content-type')).toBe('application/json');
  expect(res.headers.get('cache-control')).toBe('no-store');
  expectSecurityHeaders(res);
  expect(await res.json()).toEqual(body);
}

/** A stream of `size` bytes of `#` comment lines, sent without a content-length. */
function streamOf(size: number): ReadableStream<Uint8Array> {
  const chunk = new TextEncoder().encode(`${'#'.repeat(1023)}\n`);
  let left = size;
  return new ReadableStream({
    pull(controller) {
      if (left <= 0) return controller.close();
      const piece = left >= chunk.byteLength ? chunk : chunk.subarray(0, left);
      left -= piece.byteLength;
      controller.enqueue(piece);
    },
  });
}

/** `size` bytes of `#` comment lines: a valid approved list. */
function commentsOf(size: number): Uint8Array {
  const bytes = new Uint8Array(size).fill(0x23);
  for (let at = 1023; at < size; at += 1024) bytes[at] = 0x0a;
  return bytes;
}

describe('the entry workerd loads', () => {
  it('is wired to the handler with the bindings of the configuration', async () => {
    const health = await exports.default.fetch(`${BASE}/v1/health`);
    expect(health.status).toBe(200);
    expect(await health.json()).toEqual({ ok: true, version: '0.1.0' });
    const published = await exports.default.fetch(`${BASE}/index.json`, { method: 'PUT', body: INDEX_A, headers: { authorization: `Bearer ${SECRET}` } });
    expect(published.status).toBe(200);
    const read = await exports.default.fetch(`${BASE}/index.json`);
    expect(read.status).toBe(200);
    expect(await read.text()).toBe(INDEX_A);
  });
});

describe('before anything is published', () => {
  it('GET /index.json is a plain not-found', async () => {
    await expectError(await call('/index.json'), 404, { error: 'not_found' });
    const head = await call('/index.json', { method: 'HEAD' });
    expect(head.status).toBe(404);
    expect(head.body).toBeNull();
  });

  it('GET /sources.txt is an empty list', async () => {
    const res = await call('/sources.txt');
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toBe('text/plain; charset=utf-8');
    expect(res.headers.get('cache-control')).toBe('no-store');
    expect(res.headers.get('access-control-allow-origin')).toBe('*');
    expect(res.headers.get('etag')).toBeNull();
    expectSecurityHeaders(res);
    expect(await res.text()).toBe('');
  });
});

describe('GET /v1/health', () => {
  it('answers as the account service does, without reading storage', async () => {
    const untouchable = new Proxy({}, { get: () => { throw new Error('storage was read'); } }) as Env['STORE'];
    const res = await call('/v1/health', {}, { ...bindings, STORE: untouchable });
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toBe('application/json');
    expect(res.headers.get('cache-control')).toBe('no-store');
    expectSecurityHeaders(res);
    expect(await res.json()).toEqual({ ok: true, version: '0.1.0' });
    const head = await call('/v1/health', { method: 'HEAD' });
    expect(head.status).toBe(200);
    expect(head.body).toBeNull();
  });
});

describe('PUT /index.json', () => {
  it('keeps the accepted index under its time and SHA-256, points at it, and serves it byte for byte', async () => {
    const res = await put('/index.json', INDEX_A);
    expect(res.status).toBe(200);
    expect(res.headers.get('cache-control')).toBe('no-store');
    expectSecurityHeaders(res);
    const answer = (await res.json()) as Record<string, unknown>;
    const digest = await sha256(INDEX_A);
    expect(answer).toEqual({ ok: true, document: 'index.json', changed: true, kept: expect.stringMatching(KEPT_INDEX), sha256: digest, bytes: new TextEncoder().encode(INDEX_A).byteLength });
    expect(answer.kept).toMatch(new RegExp(`/${digest}$`));
    expect(await keys()).toEqual([answer.kept, 'current/index.json'].sort());
    expect(await bindings.STORE.get('current/index.json')).toBe(answer.kept);

    const read = await call('/index.json');
    expect(read.status).toBe(200);
    expect(read.headers.get('content-type')).toBe('application/json');
    expect(read.headers.get('cache-control')).toBe('public, max-age=300');
    expect(read.headers.get('etag')).toBe(`"${digest}"`);
    expect(read.headers.get('access-control-allow-origin')).toBe('*');
    expectSecurityHeaders(read);
    expect(await read.text()).toBe(INDEX_A);

    const head = await call('/index.json', { method: 'HEAD' });
    expect(head.status).toBe(200);
    expect(head.headers.get('etag')).toBe(`"${digest}"`);
    expect(head.body).toBeNull();
    // A query string does not change what is served.
    expect(await (await call('/index.json?v=2')).text()).toBe(INDEX_A);
  });

  it('keeps the `package` member of a version, which the validator does not read, and serves it byte for byte', async () => {
    const integrity = `sha512-${'A'.repeat(86)}==`;
    const document = JSON.parse(INDEX_A) as { plugins: { versions: Record<string, unknown>[] }[] };
    document.plugins[0]!.versions[0]!.package = { type: 'npm', integrity };
    const withPackage = `${JSON.stringify(document, null, 2)}\n`;
    expect(withPackage).toContain('"package"');
    expect(withPackage).not.toBe(INDEX_A);
    const res = await put('/index.json', withPackage);
    expect(res.status).toBe(200);
    const read = await call('/index.json');
    const text = await read.text();
    expect(text).toBe(withPackage);
    const served = JSON.parse(text) as { plugins: { versions: { package?: unknown }[] }[] };
    expect(served.plugins[0]?.versions[0]?.package).toEqual({ type: 'npm', integrity });
  });

  it('two accepted documents are both still there, and the second is current', async () => {
    const first = (await (await put('/index.json', INDEX_A)).json()) as { kept: string };
    const second = (await (await put('/index.json', INDEX_B)).json()) as { kept: string; changed: boolean; sha256: string };
    expect(second.changed).toBe(true);
    expect(second.kept).not.toBe(first.kept);
    expect(await keys()).toEqual([first.kept, second.kept, 'current/index.json'].sort());
    expect(await bindings.STORE.get('current/index.json')).toBe(second.kept);
    expect(await bindings.STORE.get(first.kept)).toBe(INDEX_A);
    expect(await bindings.STORE.get(second.kept)).toBe(INDEX_B);
    const read = await call('/index.json');
    expect(read.headers.get('etag')).toBe(`"${second.sha256}"`);
    expect(await read.text()).toBe(INDEX_B);
    // The first one again is a new acceptance: kept a second time, under a new time, and current.
    const again = (await (await put('/index.json', INDEX_A)).json()) as { kept: string; changed: boolean };
    expect(again.changed).toBe(true);
    expect((await keys()).filter((k) => k.startsWith('kept/index.json/'))).toHaveLength(3);
    expect(await (await call('/index.json')).text()).toBe(INDEX_A);
  });

  it('a document byte-equal to the current one writes nothing', async () => {
    const first = (await (await put('/index.json', INDEX_A)).json()) as { kept: string };
    const before = await keys();
    const res = await put('/index.json', INDEX_A);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true, document: 'index.json', changed: false, kept: first.kept, sha256: await sha256(INDEX_A), bytes: new TextEncoder().encode(INDEX_A).byteLength });
    expect(await keys()).toEqual(before);
  });
});

describe('PUT /sources.txt', () => {
  it('keeps the accepted list and serves it byte for byte; an empty list is a list', async () => {
    const res = await put('/sources.txt', SOURCES_A);
    expect(res.status).toBe(200);
    const answer = (await res.json()) as { kept: string; sha256: string };
    expect(answer).toMatchObject({ ok: true, document: 'sources.txt', changed: true, kept: expect.stringMatching(KEPT_SOURCES), sha256: await sha256(SOURCES_A) });
    const read = await call('/sources.txt');
    expect(read.status).toBe(200);
    expect(read.headers.get('content-type')).toBe('text/plain; charset=utf-8');
    expect(read.headers.get('cache-control')).toBe('no-store');
    expect(read.headers.get('etag')).toBe(`"${answer.sha256}"`);
    expect(await read.text()).toBe(SOURCES_A);

    const second = (await (await put('/sources.txt', SOURCES_B)).json()) as { kept: string };
    const emptied = (await (await put('/sources.txt', '')).json()) as { kept: string; sha256: string; bytes: number };
    expect(emptied).toMatchObject({ changed: true, bytes: 0, sha256: await sha256('') });
    const empty = await call('/sources.txt');
    expect(empty.headers.get('etag')).toBe(`"${emptied.sha256}"`);
    expect(await empty.text()).toBe('');
    expect(await keys()).toEqual([answer.kept, second.kept, emptied.kept, 'current/sources.txt'].sort());
    expect(await bindings.STORE.get(answer.kept)).toBe(SOURCES_A);
    expect(await bindings.STORE.get(second.kept)).toBe(SOURCES_B);
    // The index is another document: still not published.
    expect((await call('/index.json')).status).toBe(404);
  });
});

describe('refusals', () => {
  /** Publishes both documents, runs `refused`, and checks that storage and both reads are exactly as before. */
  async function changesNothing(refused: () => Promise<void>) {
    await put('/index.json', INDEX_A);
    await put('/sources.txt', SOURCES_A);
    const before = await keys();
    const pointers = [await bindings.STORE.get('current/index.json'), await bindings.STORE.get('current/sources.txt')];
    await refused();
    expect(await keys()).toEqual(before);
    expect([await bindings.STORE.get('current/index.json'), await bindings.STORE.get('current/sources.txt')]).toEqual(pointers);
    expect(await (await call('/index.json')).text()).toBe(INDEX_A);
    expect(await (await call('/sources.txt')).text()).toBe(SOURCES_A);
  }

  it('a missing or wrong bearer is unauthorized, the same answer every time', async () => {
    await changesNothing(async () => {
      for (const path of ['/index.json', '/sources.txt']) {
        const body = path === '/index.json' ? INDEX_B : SOURCES_B;
        const tries: (Record<string, string> | undefined)[] = [
          undefined,
          { authorization: '' },
          { authorization: 'Bearer' },
          { authorization: 'Bearer wrong-but-long-enough-to-look-like-a-secret' },
          { authorization: `Bearer ${SECRET}x` },
          { authorization: `Bearer ${SECRET.slice(0, -1)}` },
          { authorization: `Bearer ${SECRET} ${SECRET}` },
          { authorization: `Basic ${btoa(`publisher:${SECRET}`)}` },
          { authorization: SECRET },
          { 'x-authorization': `Bearer ${SECRET}` },
        ];
        for (const headers of tries) {
          const res = await call(path, { method: 'PUT', body, ...(headers ? { headers } : {}) });
          expect(res.headers.get('www-authenticate'), JSON.stringify(headers)).toBe('Bearer');
          await expectError(res, 401, { error: 'unauthorized' });
        }
      }
    });
  });

  it('a Worker without a usable secret refuses every write and still serves', async () => {
    await changesNothing(async () => {
      const short = 'x'.repeat(31);
      const without: Env = { STORE: bindings.STORE };
      for (const [on, token] of [[without, SECRET], [without, undefined], [{ ...bindings, STORE_PUBLISH_SECRET: short }, short], [{ ...bindings, STORE_PUBLISH_SECRET: '' }, '']] as const) {
        for (const path of ['/index.json', '/sources.txt']) await expectError(await put(path, path === '/index.json' ? INDEX_B : SOURCES_B, token, on), 503, { error: 'not_configured' });
        expect((await call('/index.json', {}, on)).status).toBe(200);
      }
    });
  });

  it('an index that is not a format-1 index is refused with the validator\'s words', async () => {
    const valid = JSON.parse(INDEX_A) as { plugins: Record<string, unknown>[] };
    const cases: [string | Uint8Array, string | RegExp][] = [
      ['', /^the document is not JSON: /],
      ['not json', /^the document is not JSON: /],
      [`\uFEFF${INDEX_A}`, /^the document is not JSON: /],
      [new Uint8Array([0x7b, 0xff, 0xfe, 0x7d]), 'the document is not UTF-8 text'],
      [JSON.stringify({ ...valid, format: 2 }), '$.format must be 1'],
      ['[]', '$ must be an object'],
      [JSON.stringify({ ...valid, plugins: [{ name: 'a', versions: [] }] }), '$.plugins[0].versions must be a non-empty array'],
      [INDEX_A.replace('9437b7ea94b0330167e37bca0ae2f855606e00cf', '9437B7EA94B0330167E37BCA0AE2F855606E00CF'), '$.plugins[0].versions[0].source.commit must be a lowercase 40-hex-digit commit SHA'],
      [INDEX_A.replace('"labels": [\n          "first-party"', '"labels": [\n          "undeclared"'), '$.plugins[0].metadata.labels[0] references undeclared id "undeclared"'],
      [JSON.stringify({ ...valid, plugins: [valid.plugins[0], valid.plugins[0]] }), '$.plugins[1].name duplicates agency-example-plugin'],
    ];
    await changesNothing(async () => {
      for (const [body, reason] of cases) {
        const res = await put('/index.json', body);
        expect(res.status, String(reason)).toBe(400);
        const answer = (await res.json()) as { error: string; reason: string };
        expect(answer.error).toBe('invalid_request');
        if (typeof reason === 'string') expect(answer.reason).toBe(reason);
        else expect(answer.reason).toMatch(reason);
      }
    });
  });

  it('a list with a line that is not a repository address is refused, naming the line', async () => {
    const cases: [string | Uint8Array, string | RegExp][] = [
      ['http://github.com/someone/a-plugin\n', /^line 1: not an npm package name or an https Git repository URL \(must use https:\): http:\/\/github\.com\/someone\/a-plugin$/],
      ['# one\nhttps://github.com/only-owner\n', /^line 2: not an npm package name or an https Git repository URL \(must name a repository with at least two path segments\): https:\/\/github\.com\/only-owner$/],
      ['https://someone:hidden@example.com/someone/a-plugin\n', /^line 1: .*must not contain credentials/],
      ['https://github.com/someone/a-plugin?ref=x\n', /^line 1: .*must not contain a query or fragment/],
      ['https://github.com/someone/a-plugin\n\n  some-package  \n', 'line 3: a package name, not a repository address: some-package'],
      ['https://github.com/someone/a-plugin\n  https://git.example.invalid/acme/a b  \n', 'line 2: a repository address has no space in it: https://git.example.invalid/acme/a b'],
      [new Uint8Array([0x68, 0x74, 0xc3, 0x28]), 'the document is not UTF-8 text'],
    ];
    await changesNothing(async () => {
      for (const [body, reason] of cases) {
        const res = await put('/sources.txt', body);
        expect(res.status, String(reason)).toBe(400);
        const answer = (await res.json()) as { error: string; reason: string };
        expect(answer.error).toBe('invalid_request');
        if (typeof reason === 'string') expect(answer.reason).toBe(reason);
        else expect(answer.reason).toMatch(reason);
      }
    });
  });

  it('a document over the bound is refused, declared or counted; one at the bound is kept', async () => {
    await changesNothing(async () => {
      for (const path of ['/index.json', '/sources.txt']) {
        const tooLarge = { error: 'payload_too_large', limit: 'bytes', max: MAX_DOCUMENT_BYTES };
        await expectError(await put(path, commentsOf(MAX_DOCUMENT_BYTES + 1)), 413, tooLarge);
        const streamed = await put(path, streamOf(MAX_DOCUMENT_BYTES + 1));
        await expectError(streamed, 413, tooLarge);
      }
    });
    const atBound = await put('/sources.txt', streamOf(MAX_DOCUMENT_BYTES));
    expect(atBound.status).toBe(200);
    expect(await atBound.json()).toMatchObject({ changed: true, bytes: MAX_DOCUMENT_BYTES });
    expect((await (await call('/sources.txt')).arrayBuffer()).byteLength).toBe(MAX_DOCUMENT_BYTES);
  });
});

describe('methods and paths', () => {
  it('another method on a route is not allowed, and says which are', async () => {
    for (const path of ['/index.json', '/sources.txt']) {
      for (const method of ['POST', 'DELETE', 'PATCH', 'OPTIONS']) {
        const res = await call(path, { method, ...(method === 'POST' || method === 'PATCH' ? { body: '{}', headers: { authorization: `Bearer ${SECRET}` } } : {}) });
        expect(res.headers.get('allow'), `${method} ${path}`).toBe('GET, HEAD, PUT');
        await expectError(res, 405, { error: 'method_not_allowed' });
      }
    }
    for (const method of ['PUT', 'POST', 'DELETE']) {
      const res = await call('/v1/health', { method, headers: { authorization: `Bearer ${SECRET}` }, ...(method === 'DELETE' ? {} : { body: '{}' }) });
      expect(res.headers.get('allow')).toBe('GET, HEAD');
      await expectError(res, 405, { error: 'method_not_allowed' });
    }
    expect(await keys()).toEqual([]);
  });

  it('there is no other route: kept copies and pointers are not reachable by path', async () => {
    const kept = ((await (await put('/index.json', INDEX_A)).json()) as { kept: string }).kept;
    for (const path of ['/', '/index.html', '/index.json/', '/v1/health/', '/v1/', '/INDEX.JSON', '/sources.txt.bak', '/current/index.json', `/${kept}`, '/kept/index.json/', '/icons/x.png', '/v1/index.json']) {
      for (const method of ['GET', 'PUT']) {
        const res = await call(path, { method, ...(method === 'PUT' ? { body: INDEX_B, headers: { authorization: `Bearer ${SECRET}` } } : {}) });
        await expectError(res, 404, { error: 'not_found' });
      }
    }
    expect(await (await call('/index.json')).text()).toBe(INDEX_A);
  });
});

describe('storage', () => {
  /** The test KV, except that `put` of a key `fails` names throws, and `get` throws when `reads` is set. */
  function failing(fails: (key: string) => boolean, reads = false): Env['STORE'] {
    const kv = bindings.STORE;
    return {
      get: (...args: Parameters<typeof kv.get>) => (reads ? Promise.reject(new Error('KV GET failed: 500 Internal Server Error')) : kv.get(...args)),
      put: (key: string, ...rest: unknown[]) => (fails(key) ? Promise.reject(new Error('KV PUT failed: 429 Too Many Requests')) : (kv.put as (...a: unknown[]) => Promise<void>)(key, ...rest)),
      list: kv.list.bind(kv),
    } as unknown as Env['STORE'];
  }

  it('a write that fails before the pointer moves leaves the current document current', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const first = ((await (await put('/index.json', INDEX_A)).json()) as { kept: string }).kept;
    await expectError(await put('/index.json', INDEX_B, SECRET, { ...bindings, STORE: failing((key) => key.startsWith('current/')) }), 503, { error: 'storage_unavailable' });
    expect(await bindings.STORE.get('current/index.json')).toBe(first);
    expect(await (await call('/index.json')).text()).toBe(INDEX_A);
    // The copy written before the pointer failed stays kept; nothing is deleted.
    expect((await keys()).filter((k) => k.startsWith('kept/index.json/'))).toHaveLength(2);
    await expectError(await put('/sources.txt', SOURCES_A, SECRET, { ...bindings, STORE: failing(() => true) }), 503, { error: 'storage_unavailable' });
    expect((await keys()).filter((k) => k.includes('sources.txt'))).toEqual([]);
  });

  it('a read that fails, or a pointer that names no kept copy, is unavailable rather than wrong', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    await put('/index.json', INDEX_A);
    await put('/sources.txt', SOURCES_A);
    const unreadable = { ...bindings, STORE: failing(() => false, true) };
    for (const path of ['/index.json', '/sources.txt']) {
      await expectError(await call(path, {}, unreadable), 503, { error: 'storage_unavailable' });
      await expectError(await put(path, path === '/index.json' ? INDEX_B : SOURCES_B, SECRET, unreadable), 503, { error: 'storage_unavailable' });
    }
    await bindings.STORE.put('current/index.json', `kept/index.json/2026-01-01T00:00:00.000Z/${'0'.repeat(64)}`);
    await expectError(await call('/index.json'), 503, { error: 'storage_unavailable' });
    await bindings.STORE.put('current/index.json', (await bindings.STORE.get('current/sources.txt')) ?? '');
    await expectError(await call('/index.json'), 503, { error: 'storage_unavailable' });
  });

  it('anything else that goes wrong is a JSON 500, not a page', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const broken = new ReadableStream({ pull: (controller) => controller.error(new Error('the connection was reset')) });
    await expectError(await put('/index.json', broken), 500, { error: 'internal' });
    expect(await keys()).toEqual([]);
  });
});

describe('the secret', () => {
  it('is in no answer and no log line, whatever is asked', async () => {
    const logged: string[] = [];
    for (const level of ['log', 'info', 'warn', 'error', 'debug', 'trace'] as const) vi.spyOn(console, level).mockImplementation((...args: unknown[]) => void logged.push(args.map(String).join(' ')));
    const short = `${SECRET.slice(0, 31)}`;
    const answers: Response[] = [];
    const ask = async (res: Promise<Response>) => answers.push(await res);
    for (const path of ['/index.json', '/sources.txt', '/v1/health', '/', '/kept/x']) {
      for (const method of ['GET', 'HEAD', 'PUT', 'POST', 'DELETE']) {
        for (const token of [SECRET, `${SECRET}x`, short, undefined]) {
          const body = method === 'GET' || method === 'HEAD' || method === 'DELETE' ? null : path === '/sources.txt' ? SOURCES_A : INDEX_A;
          await ask(call(path, { method, body, headers: token === undefined ? {} : { authorization: `Bearer ${token}` } }));
        }
      }
    }
    await ask(put('/index.json', 'not json'));
    await ask(put('/sources.txt', 'http://github.com/someone/a-plugin\nsome-package\n'));
    await ask(put('/index.json', INDEX_A, short, { ...bindings, STORE_PUBLISH_SECRET: short }));
    await ask(put('/index.json', commentsOf(MAX_DOCUMENT_BYTES + 1)));
    await ask(put('/index.json', new ReadableStream({ pull: (c) => c.error(new Error('reset')) })));
    const kv = bindings.STORE;
    const failingKv = { get: () => Promise.reject(new Error('KV failed')), put: () => Promise.reject(new Error('KV failed')), list: kv.list.bind(kv) } as unknown as Env['STORE'];
    await ask(put('/index.json', INDEX_B, SECRET, { ...bindings, STORE: failingKv }));
    await ask(call('/index.json', {}, { ...bindings, STORE: failingKv }));
    expect(answers.length).toBeGreaterThan(100);
    expect(new Set(answers.map((res) => res.status))).toEqual(new Set([200, 400, 401, 404, 405, 413, 500, 503]));
    for (const res of answers) {
      expect(res.body === null ? '' : await res.text()).not.toContain(SECRET.slice(0, 31));
      for (const [name, value] of res.headers) expect(`${name}: ${value}`).not.toContain(SECRET.slice(0, 31));
    }
    for (const line of logged) expect(line).not.toContain(SECRET.slice(0, 31));
  });
});
