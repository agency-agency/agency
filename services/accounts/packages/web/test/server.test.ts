import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { HtmlValidate } from 'html-validate';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  BROWSER_CONTRACT_VALUES,
  CONTENT_SECURITY_POLICY,
  PAGE_ALIASES,
  PAGE_ROUTES,
  browserModuleNames,
  compileBrowserModule,
  contractsModuleSource,
  publicDir,
  webHandler,
} from '../src/index.ts';
import { webHandler as workerWebHandler } from '../src/worker.ts';
import { buildWebAssets } from '../src/server.ts';
import { WEB_ASSETS } from '../src/generated-assets.ts';
import * as contracts from '@cordis-accounts/contracts';

const req = (path: string, method = 'GET') => new Request(`http://127.0.0.1:4800${path}`, { method });

describe('webHandler', () => {
  it('serves every page as HTML with CSP default-src self', async () => {
    for (const [path, file] of Object.entries(PAGE_ROUTES)) {
      const res = await webHandler(req(path));
      expect(res, path).not.toBeNull();
      expect(res!.status).toBe(200);
      expect(res!.headers.get('content-type')).toBe('text/html; charset=utf-8');
      expect(res!.headers.get('content-security-policy')).toBe(CONTENT_SECURITY_POLICY);
      expect(CONTENT_SECURITY_POLICY.split(';')[0]).toBe("default-src 'self'");
      expect(res!.headers.get('x-content-type-options')).toBe('nosniff');
      expect(await res!.text()).toBe(readFileSync(join(publicDir, file), 'utf8'));
    }
  });

  it('redirects the /devices, /links, /delete aliases to account-page sections', async () => {
    for (const [path, to] of Object.entries(PAGE_ALIASES)) {
      const res = await webHandler(req(path));
      expect(res!.status).toBe(302);
      expect(res!.headers.get('location')).toBe(to);
    }
  });

  it('leaves /v1/*, /api/auth/*, unknown paths and non-GET methods to the service', async () => {
    for (const p of ['/v1/health', '/api/auth/get-session', '/nope', '/account-state/v1']) expect(await webHandler(req(p))).toBeNull();
    expect(await webHandler(req('/signin', 'POST'))).toBeNull();
    expect(await webHandler(req('/api/auth/device/approve', 'POST'))).toBeNull();
  });

  it('HEAD answers headers without a body', async () => {
    const res = await webHandler(req('/signin', 'HEAD'));
    expect(res!.status).toBe(200);
    expect(await res!.text()).toBe('');
  });

  it('serves styles and compiled modules; 404s unknown or traversal asset names', async () => {
    const css = await webHandler(req('/assets/styles.css'));
    expect(css!.headers.get('content-type')).toBe('text/css; charset=utf-8');
    for (const name of [...browserModuleNames(), 'contracts']) {
      const res = await webHandler(req(`/assets/${name}.js`));
      expect(res!.status, name).toBe(200);
      expect(res!.headers.get('content-type')).toBe('text/javascript; charset=utf-8');
      expect(res!.headers.get('content-security-policy')).toBe(CONTENT_SECURITY_POLICY);
    }
    for (const p of ['/assets/missing.js', '/assets/..%2Fserver.js', '/assets/main.ts', '/assets/Main.js']) {
      expect((await webHandler(req(p)))!.status, p).toBe(404);
    }
  });
});

describe('compiled browser modules', () => {
  it('have no TypeScript-only syntax left, no .ts imports and no bare imports', async () => {
    for (const name of browserModuleNames()) {
      const js = (await compileBrowserModule(name))!;
      expect(js).not.toMatch(/from\s*['"][^'"]+\.ts['"]/);
      expect(js).not.toMatch(/from\s*['"](?![./])/); // every import is relative
      expect(js).not.toMatch(/import type|: PageEnv|as const/);
    }
  });

  it('keep the source file header, so Brave-derived modules are served with their MPL-2.0 notice', async () => {
    const mpl = 'This Source Code Form is subject to the terms of the Mozilla Public';
    const derived = ['signin', 'details', 'deletion-dialog'];
    for (const name of browserModuleNames()) {
      const js = (await compileBrowserModule(name))!;
      expect(js.slice(0, 200).includes(mpl), name).toBe(derived.includes(name));
      if (derived.includes(name)) expect(js).toContain('84e90897bda2c9ef179c108ebe735ff066d93cf6');
    }
    for (const f of ['signin.html', 'index.html']) expect(readFileSync(join(publicDir, f), 'utf8')).toContain(mpl);
    const notices = readFileSync(new URL('../../../NOTICES.md', import.meta.url), 'utf8');
    for (const p of ['public/signin.html', 'public/index.html', 'src/browser/signin.ts', 'src/browser/details.ts', 'src/browser/deletion-dialog.ts']) {
      expect(notices).toContain(`packages/web/${p}`);
    }
    expect(readFileSync(new URL('../../../LICENSES/MPL-2.0.txt', import.meta.url), 'utf8')).toMatch(/^Mozilla Public License Version 2\.0/);
  });

  it('import from ./contracts.js only names the generated module exports', async () => {
    for (const name of browserModuleNames()) {
      const js = (await compileBrowserModule(name))!;
      for (const m of js.matchAll(/import\s*\{([^}]*)\}\s*from\s*['"]\.\/contracts\.js['"]/g)) {
        for (const n of m[1].split(',').map((s) => s.trim()).filter(Boolean)) {
          expect(Object.keys(BROWSER_CONTRACT_VALUES), `${name} imports ${n}`).toContain(n);
        }
      }
    }
  });

  it('the generated contracts module carries the real constant values', () => {
    const src = contractsModuleSource();
    expect(src).toContain(JSON.stringify(contracts.STORAGE_NOTICE));
    for (const [k, v] of Object.entries(BROWSER_CONTRACT_VALUES)) expect(v).toEqual((contracts as Record<string, unknown>)[k]);
  });

  it('the whole module graph links and evaluates in Node (written out as .mjs-equivalent files)', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'ca-web-assets-'));
    try {
      writeFileSync(join(dir, 'package.json'), '{"type":"module"}');
      for (const name of [...browserModuleNames(), 'contracts']) writeFileSync(join(dir, `${name}.js`), (await compileBrowserModule(name))!);
      const main = await import(pathToFileURL(join(dir, 'main.js')).href);
      expect(Object.keys(main.PAGES).sort()).toEqual(['account', 'deleted', 'device', 'profile', 'signin']);
      const c = await import(pathToFileURL(join(dir, 'contracts.js')).href);
      expect(c.STORAGE_NOTICE).toBe(contracts.STORAGE_NOTICE);
      expect(c.PLATFORM_CAPABILITIES).toEqual(contracts.PLATFORM_CAPABILITIES);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('pages validate as HTML and fit the CSP', () => {
  const htmlvalidate = new HtmlValidate({ extends: ['html-validate:recommended'], rules: { 'no-trailing-whitespace': 'off' } });
  const files = readdirSync(publicDir).filter((f) => f.endsWith('.html'));

  it('covers every routed page', () => {
    expect(files.sort()).toEqual(Object.values(PAGE_ROUTES).sort());
  });

  for (const f of files) {
    it(`${f} passes html-validate:recommended`, async () => {
      const report = await htmlvalidate.validateString(readFileSync(join(publicDir, f), 'utf8'), f);
      const messages = report.results.flatMap((r) => r.messages.map((m) => `${m.ruleId}: ${m.message} (line ${m.line})`));
      expect(messages).toEqual([]);
      expect(report.valid).toBe(true);
    });
    it(`${f} has no inline script, inline style or event-handler attribute`, () => {
      const html = readFileSync(join(publicDir, f), 'utf8');
      expect(html).not.toMatch(/<script(?![^>]*\bsrc=)[^>]*>/);
      expect(html).not.toMatch(/<style\b|\sstyle=|\son[a-z]+=/i);
      expect(html).toMatch(/<script type="module" src="\/assets\/main\.js"><\/script>/);
      expect(html).not.toContain('@');
    });
  }
});

describe('over HTTP on 127.0.0.1 (port 0)', () => {
  let base = '';
  const server = createServer(async (r, w) => {
    const res = await webHandler(new Request(`http://127.0.0.1${r.url}`, { method: r.method }));
    if (!res) {
      w.writeHead(404).end();
      return;
    }
    w.writeHead(res.status, Object.fromEntries(res.headers));
    w.end(Buffer.from(await res.arrayBuffer()));
  });
  beforeAll(async () => {
    await new Promise<void>((ok) => server.listen(0, '127.0.0.1', ok));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });
  afterAll(() => new Promise<void>((ok) => server.close(() => ok())));

  it('a page and the assets it references load', async () => {
    const page = await fetch(`${base}/device?user_code=ABCD1234`);
    expect(page.status).toBe(200);
    const html = await page.text();
    for (const m of html.matchAll(/(?:src|href)="(\/assets\/[^"]+)"/g)) {
      const a = await fetch(base + m[1]);
      expect(a.status, m[1]).toBe(200);
    }
    const main = await (await fetch(`${base}/assets/main.js`)).text();
    for (const m of main.matchAll(/from\s*['"]\.\/([a-z-]+\.js)['"]/g)) expect((await fetch(`${base}/assets/${m[1]}`)).status).toBe(200);
  });
});


describe('portable Worker assets', () => {
  it('committed assets match every current page, stylesheet, and browser module', async () => {
    expect(WEB_ASSETS).toEqual(await buildWebAssets());
  });
  it('Node and Worker handlers answer the same page and asset bytes with the same headers', async () => {
    for (const path of [...Object.keys(PAGE_ROUTES), ...Object.keys(PAGE_ALIASES), ...Object.keys(WEB_ASSETS).filter((p) => p.startsWith('/assets/')), '/assets/missing.js']) {
      for (const method of ['GET', 'HEAD']) {
        const node = (await webHandler(req(path, method)))!;
        const worker = (await workerWebHandler(req(path, method)))!;
        expect(worker.status, path).toBe(node.status);
        expect(Object.fromEntries(worker.headers), path).toEqual(Object.fromEntries(node.headers));
        expect(await worker.text(), path).toBe(await node.text());
      }
    }
  });
});
