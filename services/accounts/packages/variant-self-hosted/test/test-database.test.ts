import { afterEach, expect, it } from 'vitest';
import { postgresDatabase } from '../src/test-database.ts';

const original = process.env.CA_TEST_POSTGRES_URL;
afterEach(() => {
  if (original === undefined) delete process.env.CA_TEST_POSTGRES_URL;
  else process.env.CA_TEST_POSTGRES_URL = original;
});

it.each([
  'postgresql://database.example.invalid/postgres',
  'postgresql://ca_test@127.0.0.1/postgres?host=database.example.invalid',
  'postgresql://ca_test@127.0.0.1/postgres#override',
  'https://ca_test@127.0.0.1/postgres',
])('refuses a non-loopback or overriding PostgreSQL address before connecting: %s', async address => {
  process.env.CA_TEST_POSTGRES_URL = address;
  await expect(postgresDatabase('invalid-address')).rejects.toThrow('disposable loopback cluster');
});
