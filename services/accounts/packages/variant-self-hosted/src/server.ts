// Node HTTP server for the self-hosted service. Binds 127.0.0.1 by default; port 0 picks a free one.
// The listener opens first so that, with port 0, the Better Auth baseURL is the real address.
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { getRequestListener } from '@hono/node-server';
import { createSelfHostedService, type SelfHostedConfig, type SelfHostedService } from './service.ts';

export interface StartServerOptions extends Omit<SelfHostedConfig, 'baseURL'> {
  host?: string;
  port?: number;
  /** Public origin; default `http://<host>:<port>` of the bound listener. */
  baseURL?: string;
}

export const CLEANUP_INTERVAL_MS = 24 * 60 * 60 * 1000;

export interface RunningServer {
  url: string;
  port: number;
  service: SelfHostedService;
  close(): Promise<void>;
}

export async function startServer(opts: StartServerOptions): Promise<RunningServer> {
  const host = opts.host ?? '127.0.0.1';
  let listener: ((req: IncomingMessage, res: ServerResponse) => void) | null = null;
  const server = createServer((req, res) => {
    if (listener) return listener(req, res);
    res.writeHead(503, { 'content-type': 'application/json' }).end('{"error":"starting"}');
  });
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(opts.port ?? 0, host, () => resolve());
  });
  const { port } = server.address() as AddressInfo;
  const hostForUrl = host.includes(':') ? `[${host}]` : host;
  const url = opts.baseURL ?? `http://${hostForUrl}:${port}`;
  let service: SelfHostedService;
  try {
    service = await createSelfHostedService({ ...opts, baseURL: url });
  } catch (e) {
    await new Promise((r) => server.close(r));
    throw e;
  }
  listener = getRequestListener(service.app.fetch);
  // The daily clean-up (the Cloudflare variant runs it from a cron): expired device codes, old revoked-token rows.
  const cleanup = setInterval(() => void service.cleanup().catch(() => {}), CLEANUP_INTERVAL_MS);
  cleanup.unref();
  return {
    url,
    port,
    service,
    async close() {
      clearInterval(cleanup);
      server.closeAllConnections?.();
      await new Promise<void>((r) => server.close(() => r()));
      await service.close();
    },
  };
}
