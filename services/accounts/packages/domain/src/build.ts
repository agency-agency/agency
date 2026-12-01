// Builds a valid ProfileSnapshotUpload from plain files (manifest inventory with Web Crypto digests).
// Used by tests, the conformance suite and hosts that capture a profile.
import { DSH_REPO, TREE_FORMAT, type ProfileSnapshotUpload } from '@cordis-accounts/contracts';
import { sha256Hex } from './validator.ts';

function toBase64(bytes: Uint8Array): string {
  let bin = '';
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin);
}

export interface BuildSnapshotInput {
  accountId: string;
  deviceId: string;
  parentId: string | null;
  /** relative path -> text or bytes */
  files: Record<string, string | Uint8Array>;
  profile?: string;
  dsh?: { commit: string; version: string };
  createdAt?: string;
}

export async function buildSnapshotUpload(input: BuildSnapshotInput): Promise<ProfileSnapshotUpload> {
  const enc = new TextEncoder();
  const paths = Object.keys(input.files).sort();
  const inventory = [];
  const files: Record<string, string> = {};
  for (const path of paths) {
    const v = input.files[path];
    const bytes = typeof v === 'string' ? enc.encode(v) : v;
    inventory.push({ path, sha256: await sha256Hex(bytes), bytes: bytes.byteLength });
    files[path] = toBase64(bytes);
  }
  return {
    parentId: input.parentId,
    manifest: {
      format: TREE_FORMAT,
      accountId: input.accountId,
      dsh: { repo: DSH_REPO, commit: input.dsh?.commit ?? '0000000000000000000000000000000000000000', version: input.dsh?.version ?? '0.2.2-alpha.3' },
      profiles: [{ name: input.profile ?? 'default', files: paths }],
      inventory,
      auth: { signature: null, keyList: null, migration: null },
      createdAt: input.createdAt ?? new Date().toISOString(),
    },
    files,
    createdByDeviceId: input.deviceId,
  };
}
