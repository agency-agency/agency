import { z } from 'zod';
import { Account, ProviderLink, TakeoverOffer } from './account.ts';
import { Device, DeviceCapabilityReport, DeviceRequest, Session } from './device.ts';
import { PluginEntry, PluginList, PluginListPut } from './plugins.ts';
import { SyntheticUsers } from './users.ts';

export const SCHEMA_ID_BASE = 'https://schemas.cordis-accounts.invalid/';

/** Schemas emitted from zod into schema/<name>.schema.json. */
export const ZOD_SCHEMAS = {
  account: Account,
  'provider-link': ProviderLink,
  'device-capability': DeviceCapabilityReport,
  device: Device,
  session: Session,
  'device-request': DeviceRequest,
  'takeover-offer': TakeoverOffer,
  'plugin-entry': PluginEntry,
  'plugin-list': PluginList,
  'plugin-list-put': PluginListPut,
  'synthetic-users': SyntheticUsers,
} as const;

export function emitJsonSchemas(): Record<string, object> {
  const out: Record<string, object> = {};
  for (const [name, schema] of Object.entries(ZOD_SCHEMAS)) {
    const json = z.toJSONSchema(schema as z.ZodType, { target: 'draft-2020-12', io: 'input' }) as Record<string, unknown>;
    out[name] = { $id: SCHEMA_ID_BASE + name, ...json };
  }
  return out;
}
