// Donor: cordis-accounts@8072e55 (origin/main) packages/core/test/guard.ts.
// Changed: the donor's vitest `setupFiles` entry, which a package cannot have under the root configuration, is imported first by each core spec instead; `SRC` is `src/core`.
// Runtime guard for every test file: core code may not read HOME/DSH_HOME, call os.homedir,
// open a socket, listen, or fetch. Violations are recorded (and thrown) only when the call
// stack passes through packages/agency/account/src/core, so the test runner's own plumbing is unaffected.
import dgram from 'node:dgram';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { afterAll, expect } from 'vitest';

const SRC = path.resolve(import.meta.dirname, '..', 'src', 'core') + path.sep;
const fromCore = () => (new Error().stack ?? '').includes(SRC);

export const violations: string[] = [];
(globalThis as Record<string, unknown>).__coreGuardViolations = violations;

function guard<T extends object>(obj: T, key: keyof T & string, label: string) {
  const orig = obj[key] as unknown as (...a: unknown[]) => unknown;
  (obj as Record<string, unknown>)[key] = function (this: unknown, ...args: unknown[]) {
    if (fromCore()) {
      violations.push(label);
      throw new Error(`core guard: ${label}`);
    }
    return orig.apply(this, args);
  };
}

guard(net.Socket.prototype, 'connect', 'net.Socket.connect');
guard(net.Server.prototype, 'listen', 'net.Server.listen');
guard(net, 'createConnection', 'net.createConnection');
guard(dgram, 'createSocket', 'dgram.createSocket');
guard(os, 'homedir', 'os.homedir');
guard(os, 'userInfo', 'os.userInfo');
if (typeof globalThis.fetch === 'function') guard(globalThis, 'fetch', 'fetch');

const realEnv = process.env;
process.env = new Proxy(realEnv, {
  get(t, k) {
    if ((k === 'HOME' || k === 'DSH_HOME' || k === 'USERPROFILE') && fromCore()) violations.push(`env.${String(k)}`);
    return Reflect.get(t, k);
  },
  has(t, k) {
    if ((k === 'HOME' || k === 'DSH_HOME') && fromCore()) violations.push(`env.${String(k)}`);
    return Reflect.has(t, k);
  },
});

afterAll(() => {
  expect(violations).toEqual([]);
});
