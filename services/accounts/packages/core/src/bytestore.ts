// Byte store with conditional put (the 412 primitive behind `If-Match` on snapshot heads).
import fs from 'node:fs';
import path from 'node:path';
import { randomBytes } from 'node:crypto';
import { hostname } from 'node:os';
import { sha256Hex } from './tree.ts';

export interface StoredObject {
  bytes: Uint8Array;
  etag: string;
}

/**
 * `ifMatch: null` means "only if absent"; a string means "only if the current etag equals it".
 * `ifMatch: undefined` (omitted) is an unconditional put.
 */
export interface PutOptions {
  ifMatch?: string | null;
}

export type PutResult = { ok: true; etag: string } | { ok: false; conflict: true; currentEtag: string | null };

export interface ByteStore {
  get(key: string): Promise<StoredObject | null>;
  /** Current etag or null when absent. */
  head(key: string): Promise<string | null>;
  put(key: string, bytes: Uint8Array, opts?: PutOptions): Promise<PutResult>;
  /** Conditional delete; same `ifMatch` rules as put. Returns false on conflict or absence. */
  delete(key: string, opts?: PutOptions): Promise<boolean>;
  list(prefix?: string): Promise<string[]>;
}

const KEY = /^[A-Za-z0-9][A-Za-z0-9._-]*(\/[A-Za-z0-9][A-Za-z0-9._-]*)*$/;
export function assertKey(key: string): void {
  if (!KEY.test(key) || key.length > 300 || /\.lock(\/|$)|\.tmp-/.test(key)) throw new TypeError('invalid byte-store key');
}

/** Etags change on every successful write, even when the bytes are identical. */
function nextEtag(prev: string | null, bytes: Uint8Array): string {
  const n = prev ? Number(prev.split('-')[0].slice(1)) + 1 : 1;
  return `v${n}-${sha256Hex(bytes).slice(0, 16)}`;
}

function matches(current: string | null, opts?: PutOptions): boolean {
  if (!opts || opts.ifMatch === undefined) return true;
  return opts.ifMatch === current;
}

/** In-process store; writes are serialised per instance. */
export class MemoryByteStore implements ByteStore {
  #objects = new Map<string, StoredObject>();
  async get(key: string) {
    assertKey(key);
    const o = this.#objects.get(key);
    return o ? { bytes: new Uint8Array(o.bytes), etag: o.etag } : null;
  }
  async head(key: string) {
    assertKey(key);
    return this.#objects.get(key)?.etag ?? null;
  }
  async put(key: string, bytes: Uint8Array, opts?: PutOptions): Promise<PutResult> {
    assertKey(key);
    const current = this.#objects.get(key)?.etag ?? null;
    if (!matches(current, opts)) return { ok: false, conflict: true, currentEtag: current };
    const etag = nextEtag(current, bytes);
    this.#objects.set(key, { bytes: new Uint8Array(bytes), etag });
    return { ok: true, etag };
  }
  async delete(key: string, opts?: PutOptions) {
    assertKey(key);
    const current = this.#objects.get(key)?.etag ?? null;
    if (current === null || !matches(current, opts)) return false;
    this.#objects.delete(key);
    return true;
  }
  async list(prefix = '') {
    return [...this.#objects.keys()].filter((k) => k.startsWith(prefix)).sort();
  }
}

const HEADER_END = 0x0a;

interface LockOwner {
  pid: number;
  host: string;
  machineId?: string;
  bootId?: string;
  pidNamespace?: string;
  processStart?: string;
}

/** Linux start time distinguishes an exited owner from a later process that reused its PID. */
async function processStart(pid: number): Promise<string> {
  const stat = await fs.promises.readFile(`/proc/${pid}/stat`, 'utf8');
  return startTime(stat);
}

function startTime(stat: string): string {
  // comm (field 2) can itself contain spaces and parentheses; the fields after its final ')' start
  // at state (field 3). starttime is field 22, hence index 19 in the remaining fields.
  return stat.slice(stat.lastIndexOf(')') + 2).trim().split(/\s+/)[19];
}

let ownerIdentity: Promise<LockOwner> | undefined;
function lockOwner(): Promise<LockOwner> {
  return ownerIdentity ??= (async () => {
    const owner: LockOwner = { pid: process.pid, host: hostname() };
    if (process.platform === 'linux') {
      // Without a complete scope, ownership is still exclusive, but recovery fails closed. A
      // namespace-local PID is not evidence that an owner in a different namespace has exited.
      try {
        const [machineId, bootId, pidNamespace, selfStat] = await Promise.all([
          fs.promises.readFile('/etc/machine-id', 'utf8'),
          fs.promises.readFile('/proc/sys/kernel/random/boot_id', 'utf8'),
          fs.promises.readlink('/proc/self/ns/pid'), fs.promises.readFile('/proc/self/stat', 'utf8'),
        ]);
        // A process may enter a PID namespace while retaining an ancestor's /proc mount. Numeric
        // /proc/<pid> entries then name unrelated processes. Do not use that view for recovery.
        if (Number(selfStat.slice(0, selfStat.indexOf(' '))) !== process.pid) return owner;
        Object.assign(owner, { machineId: machineId.trim(), bootId: bootId.trim(), pidNamespace, processStart: startTime(selfStat) });
      } catch { /* No proc/machine identity: do not infer another owner's death from its PID. */ }
    }
    return owner;
  })();
}

async function ownerExited(owner: LockOwner, self: LockOwner): Promise<boolean> {
  if (owner.host !== self.host || !Number.isSafeInteger(owner.pid) || owner.pid <= 0) return false;
  if (process.platform === 'linux') {
    if (!owner.machineId || !self.machineId || owner.machineId !== self.machineId || !owner.bootId || !self.bootId) return false;
    if (owner.bootId !== self.bootId) return true; // same machine, previous boot
    if (!owner.pidNamespace || owner.pidNamespace !== self.pidNamespace || !owner.processStart) return false;
    try { if (await processStart(owner.pid) !== owner.processStart) return true; }
    catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') return false; }
  }
  try { process.kill(owner.pid, 0); return false; }
  catch (error) { return (error as NodeJS.ErrnoException).code === 'ESRCH'; }
}

/**
 * File-backed store under an explicit `root`. Each object is one file `<root>/objects/<key>`
 * holding a one-line JSON header (`{"etag":…}`) and the bytes, replaced by an atomic rename.
 * A compare-and-swap publishes a populated lock directory per key, so separate instances and
 * separate processes on the same root see one winner.
 */
export class FsByteStore implements ByteStore {
  readonly root: string;
  readonly lockWaitMs: number;
  constructor(root: string, opts: { lockWaitMs?: number } = {}) {
    this.root = root;
    this.lockWaitMs = opts.lockWaitMs ?? 5000;
  }
  #file(key: string) {
    assertKey(key);
    return path.join(this.root, 'objects', ...key.split('/'));
  }
  async #read(file: string): Promise<StoredObject | null> {
    let buf: Buffer;
    try {
      buf = await fs.promises.readFile(file);
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === 'ENOENT') return null;
      throw e;
    }
    const nl = buf.indexOf(HEADER_END);
    if (nl < 0) throw new Error('corrupt byte-store object');
    const header = JSON.parse(buf.subarray(0, nl).toString('utf8')) as { etag: string };
    return { etag: header.etag, bytes: new Uint8Array(buf.subarray(nl + 1)) };
  }
  async #withLock<T>(file: string, fn: () => Promise<T>): Promise<T> {
    const lock = `${file}.lock`;
    await fs.promises.mkdir(path.dirname(file), { recursive: true });
    const token = randomBytes(12).toString('hex');
    const candidate = `${file}.tmp-${token}.lock`;
    const ownerFile = `owner-${token}.json`;
    const owner = await lockOwner();
    // Publish a populated directory atomically: contenders can never replace a live, nonempty lock.
    // A stale reaper removes only the dead owner's unique file, then rmdir (never recursive rm).
    // If a successor has acquired the path, its different owner file makes that rmdir fail safely.
    await fs.promises.mkdir(candidate);
    await fs.promises.writeFile(path.join(candidate, ownerFile), JSON.stringify(owner), { flag: 'wx', mode: 0o600 });
    const deadline = Date.now() + this.lockWaitMs;
    let acquired = false;
    try {
      for (;;) {
        try {
          await fs.promises.rename(candidate, lock);
          acquired = true;
          break;
        } catch (e) {
          if (!['EEXIST', 'ENOTEMPTY'].includes((e as NodeJS.ErrnoException).code ?? '')) throw e;
          const entries = await fs.promises.readdir(lock).catch((error: NodeJS.ErrnoException) => {
            if (error.code === 'ENOENT') return [];
            throw error;
          });
          for (const entry of entries) {
            if (!/^owner-[a-f0-9]+\.json$/.test(entry)) continue;
            let heldBy: LockOwner;
            try { heldBy = JSON.parse(await fs.promises.readFile(path.join(lock, entry), 'utf8')); }
            catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') continue; throw error; }
            if (await ownerExited(heldBy, owner)) {
              await fs.promises.unlink(path.join(lock, entry)).catch((err: NodeJS.ErrnoException) => { if (err.code !== 'ENOENT') throw err; });
              await fs.promises.rmdir(lock).catch((err: NodeJS.ErrnoException) => { if (!['ENOENT', 'ENOTEMPTY'].includes(err.code ?? '')) throw err; });
            }
          }
          if (Date.now() > deadline) throw new Error('byte-store lock timeout');
          await new Promise((r) => setTimeout(r, 5 + Math.floor(Math.random() * 10)));
        }
      }
      return await fn();
    } finally {
      // Detach the still-populated directory atomically while we own it. A successor may publish
      // immediately, and all our cleanup then addresses only our private path. No shared pathname
      // is removed after ownership is relinquished, and unexpected cleanup errors remain visible.
      if (acquired) await fs.promises.rename(lock, candidate);
      await fs.promises.unlink(path.join(candidate, ownerFile));
      await fs.promises.rmdir(candidate);
    }
  }
  async get(key: string) {
    return this.#read(this.#file(key));
  }
  async head(key: string) {
    return (await this.#read(this.#file(key)))?.etag ?? null;
  }
  async put(key: string, bytes: Uint8Array, opts?: PutOptions): Promise<PutResult> {
    const file = this.#file(key);
    return this.#withLock(file, async () => {
      const current = (await this.#read(file))?.etag ?? null;
      if (!matches(current, opts)) return { ok: false, conflict: true, currentEtag: current } as const;
      const etag = nextEtag(current, bytes);
      const tmp = `${file}.tmp-${randomBytes(6).toString('hex')}`;
      const fh = await fs.promises.open(tmp, 'wx');
      try {
        await fh.writeFile(Buffer.concat([Buffer.from(JSON.stringify({ etag }) + '\n'), Buffer.from(bytes)]));
        await fh.sync();
      } finally {
        await fh.close();
      }
      await fs.promises.rename(tmp, file);
      return { ok: true, etag } as const;
    });
  }
  async delete(key: string, opts?: PutOptions) {
    const file = this.#file(key);
    return this.#withLock(file, async () => {
      const current = (await this.#read(file))?.etag ?? null;
      if (current === null || !matches(current, opts)) return false;
      await fs.promises.unlink(file);
      return true;
    });
  }
  async list(prefix = '') {
    const base = path.join(this.root, 'objects');
    const out: string[] = [];
    async function walk(dir: string, rel: string) {
      let entries: fs.Dirent[];
      try {
        entries = await fs.promises.readdir(dir, { withFileTypes: true });
      } catch {
        return;
      }
      for (const e of entries) {
        const r = rel ? `${rel}/${e.name}` : e.name;
        if (e.isDirectory() && !e.name.endsWith('.lock')) await walk(path.join(dir, e.name), r);
        else if (e.isFile() && !/\.tmp-[0-9a-f]+$/.test(e.name)) out.push(r);
      }
    }
    await walk(base, '');
    return out.filter((k) => k.startsWith(prefix)).sort();
  }
}
