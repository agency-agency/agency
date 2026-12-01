// Donor: cordis-accounts@8072e55 (origin/main) packages/platform/src/capabilities.ts.
// Changed: the import of `@cordis-accounts/contracts` split over the contracts files beside this one; the comment of `declareCapabilities` says "for example" where the donor named its own test night; the rest is as written.
// Capability probes (docs/PLAN.md P09). Every input is explicit so tests are deterministic;
// `measureCapabilitiesFromProcess` is the thin wrapper that fills them from the running process.
import { type Capability, PLATFORM_CAPABILITIES, type Platform } from './contracts-capabilities.ts';
import { DeviceCapabilityReport } from './contracts-device.ts';

export type Env = Readonly<Record<string, string | undefined>>;
/** PATH lookup: returns the resolved path of an executable, or null. */
export type Which = (command: string) => string | null;

export interface MeasureInputs {
  env: Env;
  which: Which;
  /** The DSH version string of the host this report describes (the host knows it; we never spawn dsh here). */
  dshVersion: string;
  /** A Node `process.platform` value. Only linux and darwin are supported. */
  platform: string;
  /** A Node `process.arch` value (x64/arm64) or the contract form (x86_64/aarch64). */
  arch: string;
  nodeVersion: string;
  /** Configured Domicile socket path (host setting), checked when DOMICILE_SOCKET is absent. */
  domicileSocketPath?: string;
  /** Existence check for the configured path; required for `domicileSocketPath` to count. */
  exists?: (path: string) => boolean;
  now?: () => Date;
}

export interface DeclareInputs {
  arch?: string;
  dshVersion: string;
  nodeVersion: string;
  /** Linux only: declare a device with Domicile present. Ignored on darwin. */
  domicile?: boolean;
  now?: () => Date;
}

/** Capabilities that need the `pnpm` binary (DSH's plugin manager forwards to pnpm). */
export const NEEDS_PNPM: readonly Capability[] = ['plugins.install', 'profile.restore'];

export function toPlatform(p: string): Platform {
  if (p === 'linux' || p === 'darwin') return p;
  throw new Error(`unsupported platform: ${p}`);
}

export function toArch(a: string): DeviceCapabilityReport['arch'] {
  if (a === 'x64' || a === 'x86_64') return 'x86_64';
  if (a === 'arm64' || a === 'aarch64') return 'aarch64';
  throw new Error(`unsupported arch: ${a}`);
}

/** Domicile probe: `$DOMICILE_SOCKET` set and non-empty, or a configured socket path that exists. */
export function probeDomicile(env: Env, configuredPath?: string, exists?: (p: string) => boolean): boolean {
  if (env.DOMICILE_SOCKET && env.DOMICILE_SOCKET.trim() !== '') return true;
  return Boolean(configuredPath && exists && exists(configuredPath));
}

function build(
  platform: Platform,
  opts: { arch: string; dshVersion: string; nodeVersion: string; domicile: boolean; pnpm: boolean; now?: () => Date },
  provenance: 'measured' | 'declared',
): DeviceCapabilityReport {
  const set = PLATFORM_CAPABILITIES[platform];
  const capabilities = set.always.filter((c) => opts.pnpm || !NEEDS_PNPM.includes(c));
  if (opts.domicile) capabilities.push(...set.domicile);
  const report: DeviceCapabilityReport = {
    schema: 'device-capability/1',
    platform,
    arch: toArch(opts.arch),
    dshVersion: opts.dshVersion,
    nodeVersion: opts.nodeVersion,
    capabilities,
    requiresDomicile: opts.domicile ? [] : [...set.domicile],
    unavailableOnPlatform: [...set.never],
    reportedAt: (opts.now ?? (() => new Date()))().toISOString().replace(/\.\d{3}Z$/, 'Z'),
    provenance,
  };
  return DeviceCapabilityReport.parse(report);
}

/** Measured report for the device this code runs on (inputs injected). */
export function measureCapabilities(inputs: MeasureInputs): DeviceCapabilityReport {
  const platform = toPlatform(inputs.platform);
  return build(
    platform,
    {
      arch: inputs.arch,
      dshVersion: inputs.dshVersion,
      nodeVersion: inputs.nodeVersion,
      domicile: probeDomicile(inputs.env, inputs.domicileSocketPath, inputs.exists),
      pnpm: inputs.which('pnpm') !== null,
      now: inputs.now,
    },
    'measured',
  );
}

/** Declared report for a simulated device (for example a `darwin` second device). pnpm is assumed present. */
export function declareCapabilities(platform: Platform, inputs: DeclareInputs): DeviceCapabilityReport {
  return build(
    toPlatform(platform),
    {
      arch: inputs.arch ?? (platform === 'darwin' ? 'aarch64' : 'x86_64'),
      dshVersion: inputs.dshVersion,
      nodeVersion: inputs.nodeVersion,
      domicile: Boolean(inputs.domicile),
      pnpm: true,
      now: inputs.now,
    },
    'declared',
  );
}
