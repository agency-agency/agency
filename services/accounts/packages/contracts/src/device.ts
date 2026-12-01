import { z } from 'zod';
import { Capability, Platform } from './capabilities.ts';
import { AccountId, DeviceId, IsoDateTime, SnapshotId } from './ids.ts';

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
    lastSnapshotApplied: SnapshotId.optional(),
    revokedAt: IsoDateTime.optional(),
  })
  .strict();
export type Device = z.infer<typeof Device>;

export const Session = z
  .object({
    id: z.string().min(1),
    accountId: AccountId,
    kind: z.enum(['browser', 'device']),
    deviceId: DeviceId.optional(),
    createdAt: IsoDateTime,
    expiresAt: IsoDateTime,
    userAgent: z.string().optional(),
    current: z.boolean(),
  })
  .strict();
export type Session = z.infer<typeof Session>;
