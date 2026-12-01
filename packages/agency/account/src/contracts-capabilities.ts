// Donor: cordis-accounts@8072e55 (origin/main) packages/contracts/src/capabilities.ts.
// Changed: ACCOUNT_STATE_CAPABILITIES, AccountStateCapability and toAccountStateCapabilities left out (they belong to the account-state/v1 browser-extension document, which is cut); `chat`, `web-gui` and the four `desktop.*` capabilities and `DESKTOP_CAPABILITIES` left out (agency has nothing for them: `CAPABILITIES` and `BASE` are the four it has, and `domicile` and `never` are empty for both platforms); the rest is as written.
import { z } from 'zod';

export const Platform = z.enum(['linux', 'darwin']);
export type Platform = z.infer<typeof Platform>;

export const CAPABILITIES = ['plugins.install', 'profile.restore', 'profile.capture', 'device-code.signin'] as const;
export const Capability = z.enum(CAPABILITIES);
export type Capability = z.infer<typeof Capability>;

const BASE: Capability[] = ['plugins.install', 'profile.restore', 'profile.capture', 'device-code.signin'];

/** Platform capability sets: the same four on both platforms; agency has no desktop control to add or to withhold. */
export const PLATFORM_CAPABILITIES: Record<Platform, { always: Capability[]; domicile: Capability[]; never: Capability[] }> = {
  linux: { always: [...BASE], domicile: [], never: [] },
  darwin: { always: [...BASE], domicile: [], never: [] },
};

