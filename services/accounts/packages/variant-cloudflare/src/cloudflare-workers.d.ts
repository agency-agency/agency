// The runtime module `cloudflare:workers`, typed from the module form of @cloudflare/workers-types
// (the global form clashes with the DOM lib the shared packages typecheck against).
declare module 'cloudflare:workers' {
  import type { CloudflareWorkersModule } from '@cloudflare/workers-types';
  export const DurableObject: typeof CloudflareWorkersModule.DurableObject;
  export type DurableObject<Env = unknown, Props = {}> = CloudflareWorkersModule.DurableObject<Env, Props>;
}
