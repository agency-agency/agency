// Donor: cordis-accounts@8072e55 (origin/main) packages/contracts/src/restore-events.ts.
// Changed: the import of `./ids.ts` is `./contracts-ids.ts`; the rest is as written.
import { z } from 'zod';
import { GenerationId, IsoDateTime, SnapshotId } from './contracts-ids.ts';

const at = IsoDateTime;
// Snapshot ids in events may be service ids (snap_…) — fixtures and tests use the same pattern.
const snap = SnapshotId;

export const RestoreFailureStage = z.enum(['checking', 'staging', 'ready', 'committing', 'install', 'boot']);

/** Rule: a `failed` event names a rule and a relative path, never a value or a line. */
export const RestoreEvent = z.discriminatedUnion('type', [
  z.object({ type: z.literal('checking'), snapshotId: snap, at }).strict(),
  z.object({ type: z.literal('staging'), snapshotId: snap, generationId: GenerationId, at }).strict(),
  z
    .object({
      type: z.literal('ready'),
      snapshotId: snap,
      generationId: GenerationId,
      diff: z
        .object({
          changed: z.array(z.string()),
          plugins: z.object({ added: z.array(z.string()), removed: z.array(z.string()), changed: z.array(z.string()) }).strict(),
        })
        .strict(),
      at,
    })
    .strict(),
  z.object({ type: z.literal('committing'), generationId: GenerationId, at }).strict(),
  z.object({ type: z.literal('applied'), generationId: GenerationId, previousGenerationId: GenerationId.nullable(), at }).strict(),
  z.object({ type: z.literal('restored'), generationId: GenerationId, at }).strict(),
  z
    .object({
      type: z.literal('failed'),
      stage: RestoreFailureStage,
      rule: z.string().regex(/^[a-z0-9][a-z0-9._-]*$/).optional(),
      path: z.string().optional(),
      rolledBack: z.boolean(),
      at,
    })
    .strict(),
]);
export type RestoreEvent = z.infer<typeof RestoreEvent>;
