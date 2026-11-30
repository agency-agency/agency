// Donor: cordis-accounts@8072e55 (origin/main) packages/platform/src/process.ts.
// Changed: the import of `@cordis-accounts/contracts` and of `./capabilities.ts` renamed to the files beside this one; the rest is as written.
// Thin default wrapper: fills MeasureInputs from the running process. Reads only PATH and
// DOMICILE_SOCKET from the env it is given; never reads HOME or DSH_HOME, never spawns anything.
import { accessSync, constants, statSync } from 'node:fs';
import { delimiter, join } from 'node:path';
import type { DeviceCapabilityReport } from './contracts-device.ts';
import { type Env, type Which, measureCapabilities } from './platform-capabilities.ts';

/** PATH lookup over `env.PATH` (and PATHEXT-free: linux/darwin only). */
export function whichOnPath(env: Env): Which {
  const dirs = (env.PATH ?? '').split(delimiter).filter(Boolean);
  return (command) => {
    for (const d of dirs) {
      const p = join(d, command);
      try {
        if (!statSync(p).isFile()) continue;
        accessSync(p, constants.X_OK);
        return p;
      } catch {
        /* not here */
      }
    }
    return null;
  };
}

export function pathExists(p: string): boolean {
  try {
    statSync(p);
    return true;
  } catch {
    return false;
  }
}

export interface ProcessMeasureOptions {
  env?: Env;
  dshVersion?: string;
  domicileSocketPath?: string;
  which?: Which;
  now?: () => Date;
}

/** Measured report for this process: `process.platform`, `process.arch`, `process.version`. */
export function measureCapabilitiesFromProcess(opts: ProcessMeasureOptions = {}): DeviceCapabilityReport {
  const env = opts.env ?? process.env;
  return measureCapabilities({
    env,
    which: opts.which ?? whichOnPath(env),
    dshVersion: opts.dshVersion ?? 'unknown',
    platform: process.platform,
    arch: process.arch,
    nodeVersion: process.version,
    domicileSocketPath: opts.domicileSocketPath,
    exists: pathExists,
    now: opts.now,
  });
}
