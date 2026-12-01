import { describe, expect, it, vi } from 'vitest';
import { opaqueId, type WebhookDeliveryRecord } from '@cordis-accounts/domain';
import { D1AccountStore } from '../../src/d1-store.ts';
import worker from '../../src/worker.ts';
import { freshDb, testEnv } from './helpers.ts';

describe('Worker cron webhook delivery', () => {
  it('drains due D1 deliveries after recomposition, retains the result, and leaves future rows pending', async () => {
    await freshDb();
    const store = new D1AccountStore(testEnv.DB as never);
    const now = new Date().toISOString();
    const due: WebhookDeliveryRecord = { id: opaqueId('whk'), service: 'sync', url: 'http://127.0.0.1:4999/deleted', event: 'account.deleted', eventId: opaqueId('evt'), accountId: opaqueId('acct'), createdAt: now, state: 'pending', attempts: [], nextAttemptAt: now };
    const future: WebhookDeliveryRecord = { ...due, id: opaqueId('whk'), nextAttemptAt: '2099-01-01T00:00:00.000Z' };
    await store.putDelivery(due);
    await store.putDelivery(future);
    const originalFetch = globalThis.fetch.bind(globalThis);
    const received: Request[] = [];
    const outbound = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const request = new Request(input, init);
      if (request.url !== due.url) return originalFetch(input, init); // faithful loopback provider discovery
      received.push(request);
      return new Response(null, { status: 204 });
    });
    try {
      await worker.scheduled({ cron: '* * * * *' } as never, testEnv as never, {} as never);
      expect(received).toHaveLength(1);
      expect(received[0].headers.get('webhook-id')).toBe(due.id);
      expect(received[0].headers.get('authorization')).toMatch(/^Bearer /);
      const fresh = new D1AccountStore(testEnv.DB as never);
      expect(await fresh.getDelivery(due.id)).toMatchObject({ state: 'delivered', nextAttemptAt: null, attempts: [{ status: 204 }] });
      expect(await fresh.getDelivery(future.id)).toMatchObject({ state: 'pending', attempts: [] });
    } finally {
      outbound.mockRestore();
    }
  });
});
