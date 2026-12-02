import { z } from 'zod';

export const Platform = z.enum(['linux', 'darwin']);
export type Platform = z.infer<typeof Platform>;

export const CAPABILITIES = ['plugins.install', 'device-code.signin'] as const;
export const Capability = z.enum(CAPABILITIES);
export type Capability = z.infer<typeof Capability>;
