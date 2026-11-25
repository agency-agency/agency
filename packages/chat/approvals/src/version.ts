// Derived from devswha/ovis@741a7f1d (MIT), shared/agent-catalog.ts
// Changed: only parseVersion and meetsMinVersion are taken; readVersion (run `<agent> --version` once, with a time
// limit, read-only) and its cache are factory-floor's own.
import { execFile } from "node:child_process";

const VERSION = /\d+\.\d+(?:\.\d+)?/;

/** The first dotted version in what a version flag printed ("codex-cli 0.163.0", "2.1.311 (Claude Code)"). */
export function parseVersion(output: string): string | null {
  return VERSION.exec(output)?.[0] ?? null;
}

export function meetsMinVersion(version: string, min: string): boolean {
  const have = version.split(".").map(Number);
  const need = min.split(".").map(Number);
  for (let index = 0; index < Math.max(have.length, need.length); index++) {
    const left = have[index] ?? 0;
    const right = need[index] ?? 0;
    if (left !== right) return left > right;
  }
  return true;
}

/**
 * The version `command --version` prints, or null when it cannot be run, prints none, or takes longer than
 * `timeoutMs`. `env` is the launch's own (its PATH finds the command). It never throws.
 */
export function readVersion(command: string, env: Record<string, string | undefined> = process.env, timeoutMs = 5_000): Promise<string | null> {
  return new Promise((resolve) => {
    try {
      execFile(command, ["--version"], { env, timeout: timeoutMs, maxBuffer: 64 * 1024, encoding: "utf8" }, (error, stdout) => {
        resolve(error ? null : parseVersion(stdout));
      });
    } catch {
      resolve(null);
    }
  });
}

/**
 * A readVersion that asks each command (with the PATH it is looked up on) once per `ttlMs`; a failed read is kept for
 * as long, so a launch storm runs the agent's version flag once.
 */
export function cachedVersionReader(ttlMs = 600_000, now: () => number = Date.now, read = readVersion) {
  const cache = new Map<string, { at: number; version: Promise<string | null> }>();
  return (command: string, env: Record<string, string | undefined> = process.env): Promise<string | null> => {
    const key = JSON.stringify([command, env["PATH"] ?? ""]);
    const hit = cache.get(key);
    if (hit !== undefined && now() - hit.at < ttlMs) return hit.version;
    const version = read(command, env);
    cache.set(key, { at: now(), version });
    return version;
  };
}
