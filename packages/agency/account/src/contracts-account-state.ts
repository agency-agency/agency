// Donor: cordis-accounts@8072e55 (origin/main) packages/contracts/src/account-state.ts (lines 10-14).
// Changed: only the two enums the host state uses, the state names and the error codes; the account-state/v1 document, its schema, its paths and the section list are the browser-extension seam and are cut.
import { z } from 'zod';

export const AccountStateName = z.enum(['signed-out', 'signing-in', 'signed-in', 'device-registered', 'error']);
export type AccountStateName = z.infer<typeof AccountStateName>;

export const AccountStateErrorCode = z.enum(['service-unreachable', 'revoked', 'code-expired', 'denied', 'host-misconfigured', 'unknown']);
export type AccountStateErrorCode = z.infer<typeof AccountStateErrorCode>;
