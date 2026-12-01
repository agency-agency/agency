import path from 'node:path';
import fs from 'node:fs';
import { fork } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { mkdir, writeFile, readFile, readlink, readdir } from 'node:fs/promises';
import { hostname } from 'node:os';
import { describe, expect, it, vi } from 'vitest';
import { FsByteStore, MemoryByteStore } from '../src/index.ts';
import type { ByteStore } from '../src/index.ts';
import { tmp } from './helpers.ts';

const enc = (s: string) => new TextEncoder().encode(s);
const dec = (b: Uint8Array) => new TextDecoder().decode(b);

async function owner(pid = process.pid) {
  const identity: Record<string, string | number> = { pid, host: hostname() };
  if (process.platform === 'linux') {
    identity.machineId = (await readFile('/etc/machine-id', 'utf8')).trim();
    identity.bootId = (await readFile('/proc/sys/kernel/random/boot_id', 'utf8')).trim();
    identity.pidNamespace = await readlink('/proc/self/ns/pid');
    const stat = await readFile('/proc/self/stat', 'utf8');
    identity.processStart = stat.slice(stat.lastIndexOf(')') + 2).trim().split(/\s+/)[19];
  }
  return identity;
}

function gate() {
  let release!: () => void;
  const promise = new Promise<void>((resolve) => { release = resolve; });
  return { promise, release };
}

async function reached(promise: Promise<void>) {
  let timer: ReturnType<typeof setTimeout>;
  try { await Promise.race([promise, new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error('lock handoff was not reached')), 2000); })]); }
  finally { clearTimeout(timer!); }
}


function startWriter(mode: 'hold' | 'write' | 'hold-foreign-proc', root: string, etag: string) {
  const fixture = fileURLToPath(new URL('./fixtures/lock-writer.mjs', import.meta.url));
  const child = fork(fixture, [mode, root, etag], { execPath: process.execPath, execArgv: [], stdio: ['ignore', 'ignore', 'pipe', 'ipc'] });
  let stderr = '';
  child.stderr!.on('data', (data) => { stderr += String(data); });
  const exit = new Promise<void>((resolve, reject) => child.once('exit', (code, signal) => {
    if (code === 0 || signal === 'SIGKILL') resolve(); else reject(new Error(`lock child failed (${code}): ${stderr}`));
  }));
  const message = new Promise<{ held?: true; ok?: boolean }>((resolve, reject) => {
    child.once('message', resolve as (message: unknown) => void);
    child.once('error', reject);
    child.once('exit', () => reject(new Error(`lock child exited before result: ${stderr}`)));
  });
  return { child, exit, message };
}

const stores: Array<[string, () => Promise<[ByteStore, ByteStore]>]> = [
  ['MemoryByteStore', async () => {
    const s = new MemoryByteStore();
    return [s, s];
  }],
  ['FsByteStore (two instances, one root)', async () => {
    const root = path.join(await tmp('bytes'), 'store');
    return [new FsByteStore(root), new FsByteStore(root)];
  }],
];

for (const [name, make] of stores) {
  describe(name, () => {
    it('create-only put: ifMatch null succeeds once', async () => {
      const [a] = await make();
      const first = await a.put('heads/acct_x', enc('snap_1'), { ifMatch: null });
      expect(first.ok).toBe(true);
      const again = await a.put('heads/acct_x', enc('snap_1'), { ifMatch: null });
      expect(again).toEqual({ ok: false, conflict: true, currentEtag: first.ok ? first.etag : null });
    });

    it('two writers with the same expected parent: exactly one wins, one gets a 412-equivalent', async () => {
      const [a, b] = await make();
      const base = await a.put('heads/acct_y', enc('snap_1'));
      if (!base.ok) throw new Error('base');
      const results = await Promise.all([
        a.put('heads/acct_y', enc('snap_2a'), { ifMatch: base.etag }),
        b.put('heads/acct_y', enc('snap_2b'), { ifMatch: base.etag }),
      ]);
      const wins = results.filter((r) => r.ok);
      const conflicts = results.filter((r) => !r.ok);
      expect(wins).toHaveLength(1);
      expect(conflicts).toHaveLength(1);
      const got = await b.get('heads/acct_y');
      expect(got?.etag).toBe(wins[0].ok ? wins[0].etag : '');
      expect(['snap_2a', 'snap_2b']).toContain(dec(got!.bytes));
      expect(conflicts[0]).toEqual({ ok: false, conflict: true, currentEtag: got!.etag });
    });

    it('etag changes on every write, even with identical bytes', async () => {
      const [a] = await make();
      const r1 = await a.put('k', enc('same'));
      const r2 = await a.put('k', enc('same'));
      expect(r1.ok && r2.ok && r1.etag !== r2.etag).toBe(true);
      const stale = await a.put('k', enc('x'), { ifMatch: r1.ok ? r1.etag : '' });
      expect(stale.ok).toBe(false);
      expect(await a.head('k')).toBe(r2.ok ? r2.etag : null);
    });

    it('conditional delete, list and key validation', async () => {
      const [a] = await make();
      const r = await a.put('snapshots/acct_z/snap_1', enc('{}'));
      await a.put('snapshots/acct_z/snap_2', enc('{}'));
      expect(await a.list('snapshots/acct_z/')).toEqual(['snapshots/acct_z/snap_1', 'snapshots/acct_z/snap_2']);
      expect(await a.delete('snapshots/acct_z/snap_1', { ifMatch: 'v9-nope' })).toBe(false);
      expect(await a.delete('snapshots/acct_z/snap_1', { ifMatch: r.ok ? r.etag : '' })).toBe(true);
      expect(await a.get('snapshots/acct_z/snap_1')).toBeNull();
      await expect(a.put('../escape', enc('x'))).rejects.toThrow(TypeError);
      await expect(a.put('/abs', enc('x'))).rejects.toThrow(TypeError);
    });
  });
}

describe('FsByteStore under contention', () => {
  it('releases its own directory while a successor holds the lock path', async () => {
    const root = path.join(await tmp('bytes-release'), 'store');
    const store = new FsByteStore(root);
    const initial = await store.put('head', enc('before'));
    if (!initial.ok) throw new Error('initial write');
    const lock = path.join(root, 'objects/head.lock');
    const originalRename = fs.promises.rename.bind(fs.promises);
    const originalUnlink = fs.promises.unlink.bind(fs.promises);
    let acquired!: () => void;
    const successorAcquired = new Promise<void>((resolve) => { acquired = resolve; });
    let resume!: () => void;
    const resumeSuccessor = new Promise<void>((resolve) => { resume = resolve; });
    let successor: ReturnType<FsByteStore['put']> | undefined;
    let holdAcquisition = false;

    // Pause the successor immediately after it atomically acquires the lock path.
    // It stays nonempty while the previous owner completes directory cleanup.
    const rename = vi.spyOn(fs.promises, 'rename').mockImplementation(async (source, destination) => {
      await originalRename(source, destination);
      if (String(destination) === lock && holdAcquisition) {
        holdAcquisition = false;
        acquired();
        await resumeSuccessor;
      }
    });
    const unlink = vi.spyOn(fs.promises, 'unlink').mockImplementation(async (file) => {
      await originalUnlink(file);
      if (!successor && /^owner-[a-f0-9]+\.json$/.test(path.basename(String(file)))) {
        holdAcquisition = true;
        successor = new FsByteStore(root).put('head', enc('successor'), { ifMatch: initial.etag });
        await successorAcquired;
      }
    });

    try {
      const first = await store.put('head', enc('first'), { ifMatch: initial.etag });
      expect(first.ok).toBe(true);
      expect(successor).toBeDefined();
      resume();
      expect(await successor).toEqual({ ok: false, conflict: true, currentEtag: first.ok ? first.etag : null });
      expect(dec((await store.get('head'))!.bytes)).toBe('first');
    } finally {
      resume();
      try { await successor; }
      finally {
        unlink.mockRestore();
        rename.mockRestore();
      }
    }
  });

  it('recovers a lock whose process died; two reapers still preserve compare-and-swap', async () => {
    const root = path.join(await tmp('bytes-stale'), 'store');
    const store = new FsByteStore(root);
    const initial = await store.put('head', enc('before'));
    if (!initial.ok) throw new Error('initial write');
    const lock = path.join(root, 'objects/head.lock');
    await mkdir(lock);
    await writeFile(path.join(lock, 'owner-deadbeef.json'), JSON.stringify(await owner(2147483647)));
    const results = await Promise.all(Array.from({ length: 10 }, (_, i) =>
      new FsByteStore(root).put('head', enc(String(i)), { ifMatch: initial.etag })));
    expect(results.filter((r) => r.ok)).toHaveLength(1);
    expect((await store.list()).filter((k) => k.includes('owner'))).toEqual([]);
  });

  it('never steals a live process lock because its age is large', async () => {
    const root = path.join(await tmp('bytes-live'), 'store');
    const lock = path.join(root, 'objects/head.lock');
    await mkdir(lock, { recursive: true });
    await writeFile(path.join(lock, 'owner-aabb.json'), JSON.stringify(await owner()));
    await expect(new FsByteStore(root, { lockWaitMs: 20 }).put('head', enc('no'))).rejects.toThrow('lock timeout');
  });
  it('ten concurrent writers from one parent: one winner', async () => {
    const root = path.join(await tmp('bytes10'), 'store');
    const stores = Array.from({ length: 10 }, () => new FsByteStore(root));
    const base = await stores[0].put('head', enc('p'));
    if (!base.ok) throw new Error('base');
    const rs = await Promise.all(stores.map((s, i) => s.put('head', enc(`w${i}`), { ifMatch: base.etag })));
    expect(rs.filter((r) => r.ok)).toHaveLength(1);
  });

  it('a releaser finishes cleanup after a successor acquires, without touching its ownership', async () => {
    const root = path.join(await tmp('bytes-handoff'), 'store');
    const lock = path.join(root, 'objects/head.lock');
    const store = new FsByteStore(root);
    const initial = await store.put('head', enc('base'));
    if (!initial.ok) throw new Error('initial write');
    const released = gate(), clean = gate(), successorAcquired = gate(), resumeSuccessor = gate();
    const unlink = fs.promises.unlink.bind(fs.promises);
    const rename = fs.promises.rename.bind(fs.promises);
    let firstCleanup = true;
    let handoff = false;
    const unlinkSpy = vi.spyOn(fs.promises, 'unlink').mockImplementation(async (file) => {
      await unlink(file);
      if (firstCleanup && path.basename(String(file)).startsWith('owner-')) {
        firstCleanup = false;
        released.release();
        await clean.promise;
      }
    });
    const renameSpy = vi.spyOn(fs.promises, 'rename').mockImplementation(async (from, to) => {
      await rename(from, to);
      if (handoff && String(to) === lock) {
        handoff = false;
        successorAcquired.release();
        await resumeSuccessor.promise;
      }
    });
    const a = store.put('head', enc('first'), { ifMatch: initial.etag });
    void a.catch(() => undefined);
    let b: ReturnType<FsByteStore['put']> | undefined;
    try {
      await reached(released.promise);
      handoff = true;
      b = new FsByteStore(root).put('head', enc('second'), { ifMatch: initial.etag });
      void b.catch(() => undefined);
      await reached(successorAcquired.promise);
      clean.release();
      const result = await a;
      expect(result.ok).toBe(true);
      expect(await readdir(lock)).toHaveLength(1); // successor still owns its populated directory
      resumeSuccessor.release();
      expect(await b).toMatchObject({ ok: false, conflict: true });
      expect(dec((await store.get('head'))!.bytes)).toBe('first');
    } finally {
      clean.release(); resumeSuccessor.release();
      await Promise.allSettled([a, ...(b ? [b] : [])]);
      unlinkSpy.mockRestore(); renameSpy.mockRestore();
    }
  });

  it('a delayed stale reaper cannot remove a newly acquired lock', async () => {
    const root = path.join(await tmp('bytes-reaper-handoff'), 'store');
    const lock = path.join(root, 'objects/head.lock');
    const store = new FsByteStore(root);
    const initial = await store.put('head', enc('base'));
    if (!initial.ok) throw new Error('initial write');
    await mkdir(lock);
    await writeFile(path.join(lock, 'owner-deadbeef.json'), JSON.stringify(await owner(2147483647)));
    const reaping = gate(), clean = gate(), acquired = gate(), resumeSuccessor = gate(), retryBlocked = gate();
    const rmdir = fs.promises.rmdir.bind(fs.promises);
    const rename = fs.promises.rename.bind(fs.promises);
    let pauseReaper = true, handoff = false, successorHeld = false;
    const rmdirSpy = vi.spyOn(fs.promises, 'rmdir').mockImplementation(async (directory) => {
      if (pauseReaper && String(directory) === lock) {
        pauseReaper = false; reaping.release(); await clean.promise;
      }
      await rmdir(directory);
    });
    const renameSpy = vi.spyOn(fs.promises, 'rename').mockImplementation(async (from, to) => {
      try { await rename(from, to); }
      catch (error) { if (successorHeld && String(to) === lock) retryBlocked.release(); throw error; }
      if (handoff && String(to) === lock) {
        handoff = false; successorHeld = true; acquired.release(); await resumeSuccessor.promise; successorHeld = false;
      }
    });
    const reaper = store.put('head', enc('reaper'), { ifMatch: initial.etag });
    void reaper.catch(() => undefined);
    let successor: ReturnType<FsByteStore['put']> | undefined;
    try {
      await reached(reaping.promise);
      handoff = true;
      successor = new FsByteStore(root).put('head', enc('successor'), { ifMatch: initial.etag });
      void successor.catch(() => undefined);
      await reached(acquired.promise);
      clean.release();
      await reached(retryBlocked.promise);
      expect(await readdir(lock)).toHaveLength(1);
      resumeSuccessor.release();
      expect(await successor).toMatchObject({ ok: true });
      expect(await reaper).toMatchObject({ ok: false, conflict: true });
      expect(dec((await store.get('head'))!.bytes)).toBe('successor');
    } finally {
      clean.release(); resumeSuccessor.release();
      await Promise.allSettled([reaper, ...(successor ? [successor] : [])]);
      rmdirSpy.mockRestore(); renameSpy.mockRestore();
    }
  });

  it.skipIf(process.platform !== 'linux')('does not reap an owner whose PID belongs to another namespace', async () => {
    const root = path.join(await tmp('bytes-namespace'), 'store');
    const lock = path.join(root, 'objects/head.lock');
    await mkdir(lock, { recursive: true });
    await writeFile(path.join(lock, 'owner-aabb.json'), JSON.stringify({ ...await owner(2147483647), pidNamespace: 'pid:[different-namespace]' }));
    await expect(new FsByteStore(root, { lockWaitMs: 20 }).put('head', enc('no'))).rejects.toThrow('lock timeout');
    expect(await readdir(lock)).toEqual(['owner-aabb.json']);
  });

  it.skipIf(process.platform !== 'linux')('recovers when an unrelated live process reused the dead owner PID', async () => {
    const root = path.join(await tmp('bytes-pid-reuse'), 'store');
    const lock = path.join(root, 'objects/head.lock');
    await mkdir(lock, { recursive: true });
    await writeFile(path.join(lock, 'owner-aabb.json'), JSON.stringify({ ...await owner(), processStart: '0' }));
    expect(await new FsByteStore(root).put('head', enc('recovered'))).toMatchObject({ ok: true });
  });

  it.skipIf(process.platform !== 'linux')('fails closed when /proc belongs to an ancestor PID namespace', async () => {
    const root = path.join(await tmp('bytes-proc-scope'), 'store');
    const store = new FsByteStore(root);
    const initial = await store.put('head', enc('base'));
    if (!initial.ok) throw new Error('initial write');
    const holder = startWriter('hold-foreign-proc', root, initial.etag);
    try {
      expect(await holder.message).toEqual({ held: true });
      const [entry] = await readdir(path.join(root, 'objects/head.lock'));
      const recorded = JSON.parse(await readFile(path.join(root, 'objects/head.lock', entry), 'utf8'));
      expect(recorded.pid).toBe(holder.child.pid);
      expect(recorded.machineId).toBeUndefined();
      await expect(new FsByteStore(root, { lockWaitMs: 20 }).put('head', enc('no'))).rejects.toThrow('lock timeout');
      expect(dec((await store.get('head'))!.bytes)).toBe('base');
    } finally { holder.child.kill('SIGKILL'); await holder.exit; }
  });

  it('recovers an actually killed process and arbitrates independent process writers repeatedly', async () => {
    const root = path.join(await tmp('bytes-processes'), 'store');
    const store = new FsByteStore(root);
    await store.put('head', enc('base'));
    for (let round = 0; round < 5; round++) {
      const etag = (await store.head('head'))!;
      const owner = startWriter('hold', root, etag);
      try { expect(await owner.message).toEqual({ held: true }); }
      finally { owner.child.kill('SIGKILL'); await owner.exit; }
      const writers = Array.from({ length: 12 }, () => startWriter('write', root, etag));
      try {
        const results = await Promise.all(writers.map((writer) => writer.message));
        await Promise.all(writers.map((writer) => writer.exit));
        expect(results.filter((result) => result.ok)).toHaveLength(1);
        expect(await store.head('head')).not.toBe(etag);
        expect((await store.list()).filter((key) => key.includes('owner'))).toEqual([]);
      } finally {
        for (const writer of writers) writer.child.kill('SIGKILL');
        await Promise.allSettled(writers.map((writer) => writer.exit));
      }
    }
  }, 30_000);
});
