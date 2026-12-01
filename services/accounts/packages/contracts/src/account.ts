import { z } from 'zod';
import { AccountId, IsoDateTime, LinkId } from './ids.ts';

export const Provider = z.enum(['google', 'github']);

/**
 * How recent a browser sign-in must be, in seconds, to delete the account, link or unlink a sign-in, or remove a
 * server. An older browser session is answered `session_not_fresh`, and the page asks for a fresh sign-in.
 */
export const FRESH_SIGNIN_SECONDS = 600;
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

/**
 * `GET /v1/me/takeover`: a sign-in this account proved while linking, which another account holds. The link may take
 * that other account over (delete it, then attach the sign-in here) only when it holds nothing: no plugin entries and
 * no devices. `refusal` is null when it may, and otherwise says why not.
 */
export const TakeoverOffer = z
  .object({
    /** The sign-in being linked, as the other account holds it. */
    identity: ProviderLink,
    /** The other account, with every sign-in it has and what it holds. */
    account: z
      .object({
        id: AccountId,
        createdAt: IsoDateTime,
        displayName: z.string().min(1).max(80),
        links: z.array(ProviderLink),
        plugins: z.number().int().min(0),
        devices: z.number().int().min(0),
      })
      .strict(),
    refusal: z.enum(['account_not_empty', 'provider_already_linked']).nullable(),
    expiresAt: IsoDateTime,
  })
  .strict();
export type TakeoverOffer = z.infer<typeof TakeoverOffer>;
