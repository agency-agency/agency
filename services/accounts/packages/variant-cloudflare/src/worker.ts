// Worker entry (wrangler.live.toml `main`): the live Worker, which signs in with the live GitHub and Google only. The
// local entry (dev-worker.ts, wrangler.toml `main`) is this Worker with the mock providers as well, and is never deployed.
//
// The service is composed per request, on purpose: Better Auth starts async initialisation when it is
// constructed, and workerd refuses to let one request await a promise that belongs to another request's
// I/O context (a cached instance hangs from the second request on). Composition is cheap: no I/O
// happens until a route needs it.
import type { ExecutionContext, ScheduledController } from '@cloudflare/workers-types';
import { LIVE_ENV_KEYS, liveProviders, type AuthProviders } from '@cordis-accounts/auth';
import { webHandler } from '@cordis-accounts/web/worker';
import { createService, type Env, type ProvidersOf } from './service.ts';

export { DevicePollLimiter } from './poll-limiter.ts';

/** The secrets the live Worker reads (deploy/secrets.names). */
export const LIVE_SECRETS = ['CA_AUTH_SECRET', ...LIVE_ENV_KEYS] as const;

/**
 * The live providers, from a Worker configured for them: CA_PROVIDERS is live and every secret is set. Otherwise it throws,
 * naming the setting or the missing secrets, never a value.
 */
export function liveProvidersOf(env: Env): AuthProviders {
  if (env.CA_PROVIDERS !== 'live') throw new Error('this Worker signs in with the live providers only: CA_PROVIDERS must be live');
  const missing = LIVE_SECRETS.filter((name) => {
    const value = (env as unknown as Record<string, unknown>)[name];
    return typeof value !== 'string' || value.trim() === '';
  });
  if (missing.length) throw new Error(`the live Worker needs the secret${missing.length > 1 ? 's' : ''} ${missing.join(', ')}`);
  if (env.CA_AUTH_SECRET.length < 32) throw new Error('the live Worker needs CA_AUTH_SECRET of at least 32 characters');
  return liveProviders(env as unknown as Record<string, unknown>);
}

/** The Worker's handlers over the providers `providersOf` reads. A Worker whose configuration it refuses answers nothing, pages included. */
export function workerOf(providersOf: ProvidersOf) {
  return {
    async fetch(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
      const providers = providersOf(env);
      return (await webHandler(request)) ?? createService(env, providers).router.fetch(request, env, ctx);
    },
    // The daily cron (wrangler.live.toml `[triggers]`): expired device codes and old revoked-token rows.
    async scheduled(_controller: ScheduledController, env: Env, ctx: ExecutionContext): Promise<void> {
      ctx.waitUntil(createService(env, providersOf(env)).cleanup());
    },
  };
}

export default workerOf(liveProvidersOf);
