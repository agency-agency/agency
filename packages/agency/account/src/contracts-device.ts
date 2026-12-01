// Donor: cordis-accounts@8072e55 (origin/main) packages/contracts/src/device.ts.
// Changed: the `Session` schema left out (it describes the web page's list of sessions); imports renamed to the files beside this one; `Device` loses `lastSnapshotApplied` (the profile snapshots are gone) and is `.loose()` where the donor has `.strict()`, so a field the service adds to its answer (it is changing with the plugin list) does not refuse the registration: the plugin reads only `id`, `accountId` and `alias`; the rest is as written.
import { z } from 'zod';
import { Capability, Platform } from './contracts-capabilities.ts';
import { AccountId, DeviceId, IsoDateTime } from './contracts-ids.ts';

export const DeviceCapabilityReport = z
  .object({
    schema: z.literal('device-capability/1'),
    platform: Platform,
    arch: z.enum(['x86_64', 'aarch64']),
    dshVersion: z.string(),
    nodeVersion: z.string(),
    capabilities: z.array(Capability),
    requiresDomicile: z.array(Capability),
    unavailableOnPlatform: z.array(Capability),
    reportedAt: IsoDateTime,
    provenance: z.enum(['measured', 'declared']),
  })
  .strict();
export type DeviceCapabilityReport = z.infer<typeof DeviceCapabilityReport>;

/** Generated alias such as `quiet-otter-41`; never a hostname. */
export const DeviceAlias = z.string().regex(/^[a-z]+-[a-z]+-\d{1,3}$/);

export const Device = z
  .object({
    id: DeviceId,
    accountId: AccountId,
    alias: DeviceAlias,
    sessionId: z.string().min(1),
    report: DeviceCapabilityReport,
    registeredAt: IsoDateTime,
    lastContactAt: IsoDateTime,
    revokedAt: IsoDateTime.optional(),
  })
  .loose();
export type Device = z.infer<typeof Device>;

