import cp from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { newId } from '@cordis-accounts/contracts';
import type { RestoreEvent } from '@cordis-accounts/contracts';
import { main } from '../src/cli.ts';
import {
  applyGeneration,
  checkTree,
  createSnapshot,
  fixtureSnapshot,
  fixtureTree,
  lintTree,
  makeCanary,
  readTreeDir,
  stage,
  validateTree,
} from '../src/index.ts';
import { hashDir, tmp } from './helpers.ts';

const acct = newId('acct');

afterEach(() => {
  vi.restoreAllMocks();
  delete (globalThis as Record<string, unknown>).__cordisPwned;
});

describe('planted canary', () => {
  it('never appears in stdout, stderr, events, issues or the receipt', async () => {
    const canary = makeCanary(); // held in memory only
    const root = await tmp('canary');
    const home = path.join(root, 'home');
    const stageRoot = path.join(root, 'stage');
    await fs.promises.mkdir(home);

    const stdout: string[] = [];
    const stderr: string[] = [];
    const outSpy = vi.spyOn(process.stdout, 'write').mockImplementation((c: string | Uint8Array) => (stdout.push(String(c)), true));
    const errSpy = vi.spyOn(process.stderr, 'write').mockImplementation((c: string | Uint8Array) => (stderr.push(String(c)), true));
    const logSpies = (['log', 'info', 'warn', 'error', 'debug'] as const).map((m) =>
      vi.spyOn(console, m).mockImplementation((...a: unknown[]) => void stderr.push(a.map(String).join(' '))),
    );

    const events: RestoreEvent[] = [];
    // Library path: lint, validate, stage (with a live home), apply refused.
    const tree = fixtureTree('canary', { accountId: acct, canary });
    const lint = lintTree(tree);
    expect(lint.ok).toBe(false);
    const check = checkTree(tree, { expectedAccountId: acct });
    const snap = fixtureSnapshot('canary', { accountId: acct, canary });
    const before = await hashDir(root);
    const staged = await stage(snap, stageRoot, { home, expectedAccountId: acct, onEvent: (e) => events.push(e) });
    expect(staged.ok).toBe(false);
    expect(await hashDir(root)).toBe(before);
    const applied = await applyGeneration(home, path.join(stageRoot, 'gen_aaaaaaaaaaaaaaaaaaaaaa'), { onEvent: (e) => events.push(e) });

    // CLI path: the poisoned snapshot as a file the CLI reads.
    const snapFile = path.join(root, 'poison.json');
    await fs.promises.writeFile(snapFile, JSON.stringify(snap));
    const io = { out: (l: string) => void stdout.push(l), err: (l: string) => void stderr.push(l) };
    expect(await main(['lint', snapFile], io)).toBe(1);
    expect(await main(['validate', snapFile, '--account', acct], io)).toBe(0); // structure is valid; lint is what refuses
    expect(await main(['stage', snapFile, '--stage-root', stageRoot, '--home', home], io)).toBe(1);
    const dir = path.join(root, 'tree');
    await fs.promises.mkdir(dir);
    await fs.promises.writeFile(path.join(dir, 'manifest.json'), JSON.stringify(tree.manifest));
    for (const [p, b] of tree.files) {
      await fs.promises.mkdir(path.dirname(path.join(dir, p)), { recursive: true });
      await fs.promises.writeFile(path.join(dir, p), b);
    }
    expect(await main(['lint', dir], io)).toBe(1);
    expect(await main(['diff', '-', dir], io)).toBe(0); // diff names paths and plugins only

    // Capture refuses too.
    const capRoot = path.join(root, 'capture');
    await fs.promises.mkdir(path.join(capRoot, 'profiles/web'), { recursive: true });
    await fs.promises.writeFile(path.join(capRoot, 'profiles/web/cordis.patch.yml'), `- id: x\n  config:\n    token: ${canary}\n`);
    await fs.promises.writeFile(path.join(capRoot, 'profiles/web/package.json'), '{"name":"p","private":true}\n');
    const cap = await createSnapshot(capRoot, { accountId: acct, createdByDeviceId: newId('dev'), dsh: { commit: 'c', version: 'v' } });
    expect(cap.ok).toBe(false);

    outSpy.mockRestore();
    errSpy.mockRestore();
    logSpies.forEach((s) => s.mockRestore());

    const everything = JSON.stringify({ stdout, stderr, events, lint, check, staged, applied, receipt: applied.receipt, cap });
    expect(everything).not.toContain(canary);
    expect(everything).not.toContain(canary.slice(3, 20));
    expect(everything).toContain('leak.sk-key');
    expect(events.find((e) => e.type === 'failed')).toMatchObject({ stage: 'checking', rule: 'leak.sk-key', path: 'profiles/web/cordis.patch.yml' });
  });

  it('a secret-shaped file name is reported positionally', () => {
    const canary = makeCanary();
    const tree = fixtureTree('clean', { accountId: acct });
    tree.files.set(`profiles/web/${canary}`, new Uint8Array([1]));
    const r = validateTree(tree);
    expect(r.ok).toBe(false);
    expect(JSON.stringify(r)).not.toContain(canary);
  });
});

describe('!!js rows', () => {
  it('pass lint and staging as bytes and are never evaluated', async () => {
    const spies = (['exec', 'execSync', 'execFile', 'execFileSync', 'spawn', 'spawnSync', 'fork'] as const).map((m) => vi.spyOn(cp, m));
    const evalSpy = vi.spyOn(globalThis, 'eval');
    const FunctionSpy = vi.spyOn(globalThis, 'Function');
    const root = await tmp('jstag');
    const home = path.join(root, 'home');
    await fs.promises.mkdir(home);
    const tree = fixtureTree('js-tag', { accountId: acct });
    const original = tree.files.get('profiles/web/cordis.patch.yml')!;
    expect(Buffer.from(original).toString()).toContain('!!js/function');
    expect(lintTree(tree).ok).toBe(true);
    expect(validateTree(tree, { expectedAccountId: acct }).ok).toBe(true);
    const s = await stage(fixtureSnapshot('js-tag', { accountId: acct }), path.join(root, 'stage'), { home, expectedAccountId: acct });
    expect(s.ok).toBe(true);
    if (!s.ok) return;
    const a = await applyGeneration(home, s.stageDir);
    expect(a.ok).toBe(true);
    const stored = await fs.promises.readFile(path.join(home, 'active/tree/profiles/web/cordis.patch.yml'));
    expect(Buffer.compare(stored, Buffer.from(original))).toBe(0);
    const read = await readTreeDir(path.join(home, 'active/tree'));
    expect(read.ok && lintTree(read.tree).ok).toBe(true);
    for (const sp of [...spies, evalSpy]) expect(sp).not.toHaveBeenCalled();
    // zod compiles its own validators with Function; none may carry profile content.
    for (const args of FunctionSpy.mock.calls) {
      const src = args.map(String).join('\n');
      expect(src).not.toMatch(/cordisPwned|child_process|execSync|!!js/);
    }
    expect((globalThis as Record<string, unknown>).__cordisPwned).toBeUndefined();
  });
});

describe('source isolation', () => {
  it('core source never imports networking, child processes or dynamic code, and never reads HOME/DSH_HOME', async () => {
    const srcDir = path.join(import.meta.dirname, '..', 'src');
    const files = (await fs.promises.readdir(srcDir)).filter((f) => f.endsWith('.ts'));
    expect(files.length).toBeGreaterThan(8);
    const forbidden = [
      /process\.env/,
      /homedir/,
      /userInfo/,
      /['"]node:(net|http|https|http2|dgram|tls|dns|child_process|vm|worker_threads|cluster)['"]/,
      /\bfrom\s+['"](net|http|https|child_process|vm)['"]/,
      /\bfetch\s*\(/,
      /\bimport\s*\(/,
      /\brequire\s*\(/,
      /\beval\s*\(/,
      /new\s+Function\b/,
      /\bWebSocket\b/,
      /\bDSH_HOME\b/,
    ];
    for (const f of files) {
      const code = (await fs.promises.readFile(path.join(srcDir, f), 'utf8'))
        // strip comments and string literals: fixtures quote hostile YAML as data
        .replace(/\/\*[\s\S]*?\*\//g, '')
        .replace(/(^|[^:])\/\/.*$/gm, '$1')
        .replace(/'(?:\\.|[^'\\\n])*'|"(?:\\.|[^"\\\n])*"|`(?:\\.|[^`\\])*`/g, "''");
      for (const re of forbidden) expect({ f, hit: re.test(code) }).toEqual({ f, hit: false });
    }
  });
});
