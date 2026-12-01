// Donor: cordis-accounts@8072e55 (origin/main) packages/contracts/src/snapshot.ts.
// Changed: the import of `./ids.ts` is `./contracts-ids.ts`; the rest is as written.
import { z } from 'zod';
import { AccountId, DeviceId, IsoDateTime, SnapshotId } from './contracts-ids.ts';

export const DSH_REPO = 'https://github.com/deepseek-ai/deepseek-harness' as const;
export const TREE_FORMAT = 'accounts-tree/0' as const;

const RelPath = z
  .string()
  .min(1)
  .refine((p) => !p.startsWith('/') && !p.split('/').includes('..') && !p.includes('\\'), 'relative path inside the tree');

export const TreeManifest = z
  .object({
    format: z.literal(TREE_FORMAT),
    accountId: AccountId,
    dsh: z.object({ repo: z.literal(DSH_REPO), commit: z.string(), version: z.string() }).strict(),
    profiles: z.array(z.object({ name: z.string().regex(/^[a-z0-9][a-z0-9-]*$/), files: z.array(RelPath) }).strict()),
    inventory: z.array(z.object({ path: RelPath, sha256: z.string().regex(/^[0-9a-f]{64}$/), bytes: z.number().int().nonnegative() }).strict()),
    auth: z
      .object({
        signature: z.null().or(z.object({ scheme: z.string(), file: z.string() }).strict()),
        keyList: z.null(),
        migration: z.null(),
      })
      .strict(),
    createdAt: IsoDateTime,
  })
  .strict();
export type TreeManifest = z.infer<typeof TreeManifest>;

export const ProfileSnapshot = z
  .object({
    id: SnapshotId,
    accountId: AccountId,
    parentId: SnapshotId.nullable(),
    manifest: TreeManifest,
    files: z.record(z.string(), z.string()),
    createdByDeviceId: DeviceId,
    createdAt: IsoDateTime,
    bytes: z.number().int().nonnegative(),
  })
  .strict();
export type ProfileSnapshot = z.infer<typeof ProfileSnapshot>;

/** Upload body for `PUT /v1/profile/snapshots` (the service assigns id, createdAt, bytes). */
export const ProfileSnapshotUpload = ProfileSnapshot.omit({ id: true, createdAt: true, bytes: true, accountId: true });
export type ProfileSnapshotUpload = z.infer<typeof ProfileSnapshotUpload>;

export const SnapshotSummary = ProfileSnapshot.pick({ id: true, parentId: true, createdAt: true, bytes: true, createdByDeviceId: true });
export type SnapshotSummary = z.infer<typeof SnapshotSummary>;

/** Files of a profile that follow the person (relative to `profiles/<name>/`). */
export const FOLLOWING_FILES = ['package.json', 'pnpm-lock.yaml', 'cordis.patch.yml', 'compatibility.json'] as const;

export const FOLLOWS = [
  'profiles/<name>/package.json (plugins and bundle order)',
  'profiles/<name>/pnpm-lock.yaml',
  'profiles/<name>/cordis.patch.yml (profile preferences)',
  'profiles/<name>/compatibility.json',
] as const;

export const STAYS_LOCAL = [
  '.credentials.yaml and every token',
  'sessions, chats, history',
  '$DSH_HOME/cordis.patch.yml (machine preferences)',
  'fonts and theme files',
  '.env',
  'node_modules',
  'anything not on the manifest inventory',
] as const;

export const STORAGE_NOTICE =
  'Snapshots are stored unencrypted. The operator of this service can read them. Lint keeps secrets out; end-to-end encryption is reserved and not built.';
