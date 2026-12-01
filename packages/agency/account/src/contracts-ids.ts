// Donor: cordis-accounts@8072e55 (origin/main) packages/contracts/src/ids.ts.
// Changed: LinkId and its prefix `link` left out (links belong to the web page, which is cut); `gen` and GenerationId are back with restore; the rest is as written.
// Opaque identifiers. Never derived from an email, a provider subject, a hostname or an OS user.
import { z } from 'zod';

export const ID_PREFIXES = ['acct', 'dev', 'snap', 'gen'] as const;
export type IdPrefix = (typeof ID_PREFIXES)[number];

const BASE32 = 'abcdefghijklmnopqrstuvwxyz234567';
export const ID_BODY_LENGTH = 22;

/** `<prefix>_<22 lowercase base32>` from the platform CSPRNG. */
export function newId(prefix: IdPrefix): string {
  const bytes = new Uint8Array(ID_BODY_LENGTH);
  globalThis.crypto.getRandomValues(bytes);
  let body = '';
  for (const b of bytes) body += BASE32[b & 31];
  return `${prefix}_${body}`;
}

/** Matches the account-state/v1 patterns (`^acct_[A-Za-z0-9]{16,40}$`), which our ids satisfy. */
export const idPattern = (prefix: IdPrefix) => new RegExp(`^${prefix}_[A-Za-z0-9]{16,40}$`);

export const AccountId = z.string().regex(idPattern('acct'));
export const DeviceId = z.string().regex(idPattern('dev'));
export const SnapshotId = z.string().regex(idPattern('snap'));
export const GenerationId = z.string().regex(idPattern('gen'));

export const IsoDateTime = z.iso.datetime({ offset: true });
