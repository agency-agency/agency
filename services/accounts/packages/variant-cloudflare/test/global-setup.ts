// Node side, once per run: the faithful local mock Google + GitHub from packages/mock-providers on
// 127.0.0.1 with OS-assigned ports. The Worker under test (in workerd) reaches them over loopback.
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import type { TestProject } from 'vitest/node';
import { SyntheticUsers } from '@cordis-accounts/contracts';
import { startMocks, type Mocks } from '@cordis-accounts/mock-providers';

declare module 'vitest' {
  export interface ProvidedContext {
    mockGoogleIssuer: string;
    mockGithubUrl: string;
  }
}

let mocks: Mocks | undefined;

export async function setup(project: TestProject): Promise<void> {
  // Vite's module runner has no import.meta.resolve, so hand the fixture people over explicitly.
  const users = SyntheticUsers.parse(JSON.parse(readFileSync(fileURLToPath(new URL('../../contracts/fixtures/users.json', import.meta.url)), 'utf8'))).users;
  // GitHub refuses /user/emails throughout, as it does for the live GitHub App, which has no permissions.
  mocks = await startMocks({ host: '127.0.0.1', users, fail: { github: 'emails_forbidden' } });
  project.provide('mockGoogleIssuer', mocks.google.issuer);
  project.provide('mockGithubUrl', mocks.github.url);
}

export async function teardown(): Promise<void> {
  await mocks?.stop();
}
