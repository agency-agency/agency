import { z } from 'zod';
import { Capability, Platform } from './capabilities.ts';
import { AccountId, DeviceId, IsoDateTime } from './ids.ts';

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

/** The longest host name a device-code request may carry (a DNS name's limit); a longer one is not kept. */
export const DEVICE_HOSTNAME_MAX = 253;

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
  .strict();
export type Device = z.infer<typeof Device>;

/**
 * What the service recorded when a server asked for a device code, shown to the person who opened that code's
 * approval link: the host name the server sent, the address the request came from, the provider's rough location
 * of that address (Cloudflare's, when the service runs there) and when it was asked. Null where nothing was known.
 */
export const DeviceRequest = z
  .object({
    hostname: z.string().min(1).max(DEVICE_HOSTNAME_MAX).nullable(),
    ip: z.string().min(1).max(64).nullable(),
    location: z
      .object({ city: z.string().min(1).max(100).optional(), region: z.string().min(1).max(100).optional(), country: z.string().min(1).max(100).optional() })
      .strict()
      .nullable(),
    requestedAt: IsoDateTime,
  })
  .strict();
export type DeviceRequest = z.infer<typeof DeviceRequest>;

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
