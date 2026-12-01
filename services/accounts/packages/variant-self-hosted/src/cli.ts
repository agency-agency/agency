// `node src/cli.ts`: start the self-hosted service from the environment (see .env.example).
import { configFromEnv } from './config.ts';
import { startServer } from './server.ts';

const running = await startServer(configFromEnv(process.env));
process.stdout.write(`cordis-accounts (self-hosted) listening on ${running.url} [${running.service.db.kind}]\n`);
for (const sig of ['SIGINT', 'SIGTERM'] as const) {
  process.once(sig, () => {
    void running.close().then(() => process.exit(0));
  });
}
