// Environment -> StartServerOptions. Names only appear in errors, never values.
import { liveProviders, mockProviders } from '@cordis-accounts/auth';
import type { DatabaseConfig } from './db.ts';
import type { StartServerOptions } from './server.ts';
import { jsonlEventSink } from './events.ts';

export type Env = Record<string, string | undefined>;

export class ConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ConfigError';
  }
}

export function databaseFromEnv(env: Env): DatabaseConfig {
  return { path: env.CA_SQLITE_PATH ?? './data/accounts.sqlite' };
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
    secret,
    providers,
    host: env.CA_HOST ?? '127.0.0.1',
    port,
    ...(env.CA_BASE_URL ? { baseURL: env.CA_BASE_URL } : {}),
    ...(env.CA_TRUSTED_ORIGINS ? { trustedOrigins: env.CA_TRUSTED_ORIGINS.split(',').map((s) => s.trim()).filter(Boolean) } : {}),
    ...(env.CA_EVENTS_PATH ? { events: jsonlEventSink(env.CA_EVENTS_PATH) } : {}),
  };
}
