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

/**
 * account-state/v1 capability names (docs/EXTENSION-SEAM.md §2.2): `account.manage`, `profile.restore`, `desktop.wlroots`.
 * Derived from a device's current capabilities. A darwin host never reports a desktop.* name.
 */
export const ACCOUNT_STATE_CAPABILITIES = ['account.manage', 'profile.restore', 'desktop.wlroots'] as const;
export type AccountStateCapability = (typeof ACCOUNT_STATE_CAPABILITIES)[number];

export function toAccountStateCapabilities(platform: Platform, caps: readonly Capability[]): AccountStateCapability[] {
  const out: AccountStateCapability[] = ['account.manage'];
  if (caps.includes('profile.restore')) out.push('profile.restore');
  if (platform === 'linux' && caps.includes('desktop.window-manager')) out.push('desktop.wlroots');
  return out;
}
