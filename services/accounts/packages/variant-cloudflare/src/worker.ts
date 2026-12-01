// Worker entry (wrangler.toml `main`).
//
// The service is composed per request, on purpose: Better Auth starts async initialisation when it is
// constructed, and workerd refuses to let one request await a promise that belongs to another request's
// I/O context (a cached instance hangs from the second request on). Composition is cheap: no I/O
// happens until a route needs it.
import type { ExecutionContext, ScheduledController } from '@cloudflare/workers-types';
import { webHandler } from '@cordis-accounts/web/worker';
import { createService, type Env } from './service.ts';

export { DevicePollLimiter } from './poll-limiter.ts';

export default {
  async fetch(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
    return (await webHandler(request)) ?? createService(env).router.fetch(request, env, ctx);
  },
  // The daily cron (wrangler.live.toml `[triggers]`): expired device codes and old revoked-token rows.
  async scheduled(_controller: ScheduledController, env: Env, ctx: ExecutionContext): Promise<void> {
    ctx.waitUntil(createService(env).cleanup());
  },
};
