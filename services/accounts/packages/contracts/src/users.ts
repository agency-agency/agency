import { z } from 'zod';

/** Synthetic people for the mock providers (fixtures/users.json). `@example.invalid` only. */
export const SyntheticUser = z
  .object({
    key: z.string().regex(/^[a-z][a-z0-9-]*$/),
    name: z.string(),
    email: z.string().regex(/@example\.invalid$/),
    google: z.object({ sub: z.string().regex(/^\d{21}$/) }).strict().nullable(),
    github: z.object({ id: z.number().int().positive(), login: z.string() }).strict().nullable(),
    avatarUrl: z.string().optional(),
  })
  .strict();
export type SyntheticUser = z.infer<typeof SyntheticUser>;
export const SyntheticUsers = z.object({ users: z.array(SyntheticUser) }).strict();
