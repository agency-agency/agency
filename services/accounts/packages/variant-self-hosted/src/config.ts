// Environment -> StartServerOptions. Names only appear in errors, never values.
import { liveProviders, mockProviders, parseSignInPolicy } from '@cordis-accounts/auth';
import type { DatabaseConfig } from './db.ts';
import type { BlobConfig } from './blobs.ts';
import type { StartServerOptions } from './server.ts';
import type { ServiceConfig } from '@cordis-accounts/domain';
import { jsonlEventSink } from './events.ts';

export type Env = Record<string, string | undefined>;

export class ConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ConfigError';
  }
}

export function databaseFromEnv(env: Env): DatabaseConfig {
  const kind = env.CA_DATABASE ?? (env.CA_DATABASE_URL ? 'postgres' : 'sqlite');
  if (kind === 'postgres') {
    if (!env.CA_DATABASE_URL) throw new ConfigError('CA_DATABASE=postgres needs CA_DATABASE_URL');
    return { kind: 'postgres', url: env.CA_DATABASE_URL };
  }
  if (kind === 'pglite') return env.CA_PGLITE_DIR ? { kind: 'pglite', dataDir: env.CA_PGLITE_DIR } : { kind: 'pglite' };
  if (kind === 'sqlite') return { kind: 'sqlite', path: env.CA_SQLITE_PATH ?? './data/accounts.sqlite' };
  throw new ConfigError('CA_DATABASE must be postgres, sqlite or pglite');
}

export function blobsFromEnv(env: Env): BlobConfig {
  const kind = env.CA_BLOBS ?? 'db';
  if (kind === 'db') return { kind: 'db' };
  if (kind === 'fs') return { kind: 'fs', dir: env.CA_BLOB_DIR ?? './data/blobs' };
  throw new ConfigError('CA_BLOBS must be db or fs');
}

export function servicesFromEnv(env: Env): ServiceConfig[] {
  if (env.CA_SERVICES) {
    try {
      const value: unknown = JSON.parse(env.CA_SERVICES);
      if (!Array.isArray(value) || value.some((s) => !s || typeof s !== 'object' || typeof s.name !== 'string' ||
        (s.deletionWebhookUrl !== undefined && typeof s.deletionWebhookUrl !== 'string'))) throw new Error();
      return value;
    } catch { throw new ConfigError('CA_SERVICES must be a JSON array of service configurations'); }
  }
  // Preserve the documented URL configuration; JWTs replace the duplicate HMAC webhook draft.
  return (env.CA_DELETION_WEBHOOK_URLS ?? '').split(',').map((s) => s.trim()).filter(Boolean).map((entry) => {
    const split = entry.indexOf('=');
    if (split < 1) throw new ConfigError('CA_DELETION_WEBHOOK_URLS must contain service=url entries');
    return { name: entry.slice(0, split).trim(), deletionWebhookUrl: entry.slice(split + 1).trim() };
  });
}

export function configFromEnv(env: Env): StartServerOptions {
  const secret = env.CA_AUTH_SECRET;
  if (!secret || secret.length < 32) throw new ConfigError('CA_AUTH_SECRET must be set (at least 32 characters)');
  const mode = env.CA_PROVIDERS ?? 'mock';
  let providers;
  if (mode === 'mock') {
    if (!env.CA_MOCK_GOOGLE_ISSUER || !env.CA_MOCK_GITHUB_URL) throw new ConfigError('CA_PROVIDERS=mock needs CA_MOCK_GOOGLE_ISSUER and CA_MOCK_GITHUB_URL');
    providers = mockProviders({ googleIssuer: env.CA_MOCK_GOOGLE_ISSUER, githubUrl: env.CA_MOCK_GITHUB_URL });
  } else if (mode === 'live') {
    providers = liveProviders(env);
  } else throw new ConfigError('CA_PROVIDERS must be mock or live');
  const port = env.CA_PORT === undefined ? 4800 : Number(env.CA_PORT);
  if (!Number.isInteger(port) || port < 0 || port > 65535) throw new ConfigError('CA_PORT must be a port number');
  return {
    database: databaseFromEnv(env),
    blobs: blobsFromEnv(env),
    secret,
    providers,
    policy: parseSignInPolicy(env, mode),
    host: env.CA_HOST ?? '127.0.0.1',
    port,
    ...(env.CA_SESSION_VERSION ? { sessionVersion: Number(env.CA_SESSION_VERSION) } : {}),
    ...(env.CA_MIN_SESSION_VERSION ? { minSessionVersion: Number(env.CA_MIN_SESSION_VERSION) } : {}),
    ...(env.CA_BASE_URL ? { baseURL: env.CA_BASE_URL } : {}),
    ...(env.CA_TRUSTED_ORIGINS ? { trustedOrigins: env.CA_TRUSTED_ORIGINS.split(',').map((s) => s.trim()).filter(Boolean) } : {}),
    services: servicesFromEnv(env),
    ...(env.CA_EVENTS_PATH ? { events: jsonlEventSink(env.CA_EVENTS_PATH) } : {}),
  };
}
