import { describe, expect, it } from 'vitest';
import { AccountDomain, MemoryBlobStore, MemoryStore, ServiceFeatures, fanoutSink } from '../src/index.ts';
import { runServiceConformance } from '../src/service-conformance.ts';

runServiceConformance('MemoryStore', async () => ({ store: new MemoryStore(), blobs: new MemoryBlobStore() }));

describe('ServiceFeatures configuration', () => {
  const domain = () => new AccountDomain({ store: new MemoryStore(), blobs: new MemoryBlobStore() });
  it('refuses bad service names, duplicates and non-http(s) or credentialed webhook URLs', async () => {
    const d = domain();
    const mk = (services: { name: string; deletionWebhookUrl?: string }[]) =>
      ServiceFeatures.create({ domain: d, services, issuer: 'http://127.0.0.1:1', attachSink: false });
    await expect(mk([{ name: 'Sync' }])).rejects.toThrow(/invalid service name/);
    await expect(mk([{ name: 'sync' }, { name: 'sync' }])).rejects.toThrow(/duplicate/);
    await expect(mk([{ name: 'sync', deletionWebhookUrl: 'file:///tmp/x' }])).rejects.toThrow(/webhook URL/);
    await expect(mk([{ name: 'sync', deletionWebhookUrl: 'http://u:p@127.0.0.1/x' }])).rejects.toThrow(/webhook URL/);
    const ok = await mk([{ name: 'sync', deletionWebhookUrl: 'http://127.0.0.1:9/x' }, { name: 'premium' }]);
    expect(ok.listServices()).toEqual([
      { name: 'sync', deletionWebhook: true },
      { name: 'premium', deletionWebhook: false },
    ]);
    expect(ok.jwks().keys[0]).toMatchObject({ kty: 'EC', crv: 'P-256', alg: 'ES256', use: 'sig' });
    expect(ok.jwks().keys[0]).not.toHaveProperty('d'); // public half only
  });

  it('must share the domain store, and that store must implement ServiceStore', async () => {
    const d = domain();
    await expect(ServiceFeatures.create({ domain: d, store: new MemoryStore(), services: [], issuer: 'http://127.0.0.1:1' })).rejects.toThrow(/share/);
    const bare = new AccountDomain({ store: {} as never, blobs: new MemoryBlobStore() });
    await expect(ServiceFeatures.create({ domain: bare, services: [], issuer: 'http://127.0.0.1:1' })).rejects.toThrow(/ServiceStore/);
  });

  it('fanoutSink delivers to every sink in order', async () => {
    const seen: string[] = [];
    const s = fanoutSink({ emit: async () => void seen.push('a') }, undefined, { emit: async () => void seen.push('b') });
    await s.emit({ id: 'evt_x', type: 'account.created', accountId: 'acct_x', at: '2026-11-04T23:00:00.000Z', data: {} });
    expect(seen).toEqual(['a', 'b']);
  });
});
