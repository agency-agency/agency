// Donor: cordis-accounts@8072e55 (origin/main) packages/contracts/src/snapshot.ts (a wire document of the account service as a zod schema in the contracts, beside the client that sends it).
// Changed: new file, in the place of the profile snapshot. The plugin list of an account, as `GET /v1/plugins` answers it and `PUT /v1/plugins` sends it: the revision the service counts up with each write (0 while the account has no list) and the entries. An entry is a plugin's package name, its spec (for a registry plugin the version range or version, for a Git plugin the pinned commit), where it came from (`registry` or `git`), its address (the registry URL, null for the default registry; the repository for Git) and whether it is on. No other fields; names are unique.
import { z } from 'zod';

export const PluginEntry = z
  .object({
    name: z.string().min(1),
    spec: z.string().min(1),
    source: z.enum(['registry', 'git']),
    location: z.string().min(1).nullable(),
    enabled: z.boolean(),
  })
  .strict();
export type PluginEntry = z.infer<typeof PluginEntry>;

export const PluginList = z
  .object({
    revision: z.number().int().nonnegative(),
    plugins: z.array(PluginEntry),
  })
  .loose();
export type PluginList = z.infer<typeof PluginList>;
