import { z } from 'zod';
import { Account, ProviderLink } from './account.ts';
import { ACCOUNT_STATE_V1_JSON_SCHEMA } from './account-state.ts';
import { Device, DeviceCapabilityReport, Session } from './device.ts';
import { RestoreEvent } from './restore-events.ts';
import { ProfileSnapshot, ProfileSnapshotUpload, SnapshotSummary, TreeManifest } from './snapshot.ts';
import { SyntheticUsers } from './users.ts';

export const SCHEMA_ID_BASE = 'https://schemas.cordis-accounts.invalid/';

/** Schemas emitted from zod into schema/<name>.schema.json. account-state.v1 is the seam's verbatim. */
export const ZOD_SCHEMAS = {
  account: Account,
  'provider-link': ProviderLink,
  'device-capability': DeviceCapabilityReport,
  device: Device,
  session: Session,
  'tree-manifest': TreeManifest,
  'profile-snapshot': ProfileSnapshot,
  'profile-snapshot-upload': ProfileSnapshotUpload,
  'snapshot-summary': SnapshotSummary,
  'restore-event': RestoreEvent,
  'synthetic-users': SyntheticUsers,
} as const;

export function emitJsonSchemas(): Record<string, object> {
  const out: Record<string, object> = {};
  for (const [name, schema] of Object.entries(ZOD_SCHEMAS)) {
    const json = z.toJSONSchema(schema as z.ZodType, { target: 'draft-2020-12', io: 'input' }) as Record<string, unknown>;
    out[name] = { $id: SCHEMA_ID_BASE + name, ...json };
  }
  out['account-state.v1'] = ACCOUNT_STATE_V1_JSON_SCHEMA;
  return out;
}
