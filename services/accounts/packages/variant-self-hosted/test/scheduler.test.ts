import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { randomBytes } from 'node:crypto';
import { expect, it } from 'vitest';
import { mockProviders } from '@cordis-accounts/auth';
import { startMocks } from '@cordis-accounts/mock-providers';
import { ADA_GOOGLE } from '@cordis-accounts/domain/conformance';
import { createSelfHostedService } from '../src/service.ts';

it('the Node timer retries a durable deletion delivery after a failed first attempt', async () => {
  let hits = 0;
  const receiver = createServer((req, res) => { req.resume(); res.writeHead(++hits === 1 ? 503 : 204).end(); });
  await new Promise<void>((resolve) => receiver.listen(0, '127.0.0.1', resolve));
  const mocks = await startMocks();
  const service = await createSelfHostedService({
    baseURL: 'http://127.0.0.1:4800', database: { kind: 'sqlite', path: ':memory:' }, blobs: { kind: 'db' },
    secret: randomBytes(40).toString('base64url'),
    providers: mockProviders({ googleIssuer: mocks.google.issuer, githubUrl: mocks.github.url }),
    services: [{ name: 'sync', deletionWebhookUrl: `http://127.0.0.1:${(receiver.address() as AddressInfo).port}/deleted` }],
    webhooks: { baseDelayMs: 10 }, webhookRetryIntervalMs: 20,
  });
  try {
    const { account } = await service.domain.signIn(ADA_GOOGLE);
    await service.domain.deleteAccount(account.id);
    await expect.poll(async () => (await service.services.listDeliveries())[0]?.state, { timeout: 2000 }).toBe('delivered');
    const [delivery] = await service.services.listDeliveries();
    expect(delivery.attempts.map((a) => a.status)).toEqual([503, 204]);
    expect(hits).toBe(2);
  } finally {
    await service.close();
    await mocks.stop();
    await new Promise<void>((resolve) => receiver.close(() => resolve()));
  }
});
