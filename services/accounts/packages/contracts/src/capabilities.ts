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
