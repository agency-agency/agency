// Donor: cordis-accounts@8072e55 (origin/main) packages/contracts/src/capabilities.ts.
// Changed: ACCOUNT_STATE_CAPABILITIES, AccountStateCapability and toAccountStateCapabilities left out (they belong to the account-state/v1 browser-extension document, which is cut); the rest is as written.
import { z } from 'zod';

export const Platform = z.enum(['linux', 'darwin']);
export type Platform = z.infer<typeof Platform>;

export const CAPABILITIES = [
  'chat',
  'web-gui',
  'plugins.install',
  'profile.restore',
  'profile.capture',
  'device-code.signin',
  'desktop.window-manager',
  'desktop.app-window',
  'desktop.global-shortcuts',
  'desktop.screen-capture',
] as const;
export const Capability = z.enum(CAPABILITIES);
export type Capability = z.infer<typeof Capability>;

export const DESKTOP_CAPABILITIES = [
  'desktop.window-manager',
  'desktop.app-window',
  'desktop.global-shortcuts',
  'desktop.screen-capture',
] as const satisfies readonly Capability[];

const BASE: Capability[] = ['chat', 'web-gui', 'plugins.install', 'profile.restore', 'profile.capture', 'device-code.signin'];

/** Platform capability sets. Linux adds desktop control only when Domicile is present; macOS never has it. */
export const PLATFORM_CAPABILITIES: Record<Platform, { always: Capability[]; domicile: Capability[]; never: Capability[] }> = {
  linux: { always: [...BASE], domicile: [...DESKTOP_CAPABILITIES], never: [] },
  darwin: { always: [...BASE], domicile: [], never: [...DESKTOP_CAPABILITIES] },
};

