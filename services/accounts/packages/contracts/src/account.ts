import { z } from 'zod';
import { AccountId, IsoDateTime, LinkId } from './ids.ts';

export const Provider = z.enum(['google', 'github']);
export type Provider = z.infer<typeof Provider>;

/**
 * A provider login bound to an account. `subject` is google `sub` or String(github numeric id). Never an email.
 * The GitHub login, the display name and the avatar are the identity's own, refreshed at each sign-in.
 */
export const ProviderLink = z
  .object({
    id: LinkId,
    accountId: AccountId,
    provider: Provider,
    subject: z.string().min(1).regex(/^[^@]+$/, 'subject must never be an email'),
    providerLogin: z.string().optional(),
    displayName: z.string().min(1).max(80).optional(),
    avatarUrl: z.string().optional(),
    linkedAt: IsoDateTime,
    lastSeenAt: IsoDateTime,
  })
  .strict();
export type ProviderLink = z.infer<typeof ProviderLink>;

export const Account = z
  .object({
    id: AccountId,
    createdAt: IsoDateTime,
    displayName: z.string().min(1).max(80),
    avatarUrl: z.string().optional(),
    links: z.array(ProviderLink),
  })
  .strict();
export type Account = z.infer<typeof Account>;
