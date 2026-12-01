// D1WaitlistStore against local D1 in workerd, with the committed migrations applied.
import { beforeEach, describe, expect, it } from 'vitest';
import { D1WaitlistStore } from '../../src/d1-waitlist.ts';
import { freshDb, testEnv } from './helpers.ts';

beforeEach(freshDb);

describe('D1WaitlistStore', () => {
  it('migration 0004 creates ca_waitlist(email primary key, created_at)', async () => {
    const cols = await testEnv.DB.prepare("SELECT name, pk FROM pragma_table_info('ca_waitlist') ORDER BY cid").all<{ name: string; pk: number }>();
    expect(cols.results).toEqual([
      { name: 'email', pk: 1 },
      { name: 'created_at', pk: 0 },
    ]);
  });

  it('adds an address once, keeps the first time, then reports exists', async () => {
    const store = new D1WaitlistStore(testEnv.DB);
    expect(await store.add({ email: 'shared-person@example.invalid', createdAt: '2026-11-16T08:00:00.000Z' })).toBe('added');
    expect(await store.add({ email: 'shared-person@example.invalid', createdAt: '2026-11-17T08:00:00.000Z' })).toBe('exists');
    const rows = await testEnv.DB.prepare('SELECT email, created_at FROM ca_waitlist').all();
    expect(rows.results).toEqual([{ email: 'shared-person@example.invalid', created_at: '2026-11-16T08:00:00.000Z' }]);
  });

  it('concurrent joins of one address report added exactly once', async () => {
    const store = new D1WaitlistStore(testEnv.DB);
    const results = await Promise.all(Array.from({ length: 5 }, () => store.add({ email: 'other-person@example.invalid', createdAt: new Date().toISOString() })));
    expect(results.filter((r) => r === 'added')).toHaveLength(1);
    expect(results.filter((r) => r === 'exists')).toHaveLength(4);
  });
});
