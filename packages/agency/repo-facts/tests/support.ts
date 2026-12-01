// Donors: deepseek-ai/deepseek-harness@841f76d3 apps/plugin-market-generator/tests/support.ts (per-test scratch folders and cleanups) and tests/git.spec.ts (`repository` and `gitHome`: a Git repository built in a scratch folder without the caller's Git environment, and an https address routed to it through `url.<file URL>.insteadOf` in a private home); packages/agency/store-verbs/tests/stand-in.ts (a node:http server on 127.0.0.1 port 0).
// Changed: the fixture can tag, branch and amend, and several addresses are routed in one home.
import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import http from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { afterEach, vi } from 'vitest'

const cleanups: (() => void | Promise<void>)[] = []

afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup()
})

export function onCleanup(cleanup: () => void | Promise<void>): void {
  cleanups.push(cleanup)
}

/** @returns a new temporary directory deleted after the current test. */
export function scratch(): string {
  const dir = mkdtempSync(join(tmpdir(), 'repo-facts-test-'))
  onCleanup(() => { rmSync(dir, { recursive: true, force: true }) })
  return dir
}

export interface Fixture {
  readonly dir: string
  git(args: string[], time?: number): string
  write(files: Record<string, string>): void
  /** Commit everything and return the commit. */
  commit(time?: number): string
}

/** A Git repository in a scratch folder, built without the caller's Git environment or configuration. */
export function repository(): Fixture {
  const dir = scratch()
  const home = scratch()
  const env = {
    ...Object.fromEntries(Object.entries(process.env).filter(([name]) => !name.startsWith('GIT_'))),
    HOME: home, XDG_CONFIG_HOME: home, GIT_CONFIG_NOSYSTEM: '1',
  }
  const git = (args: string[], time = 0) => execFileSync('git', ['-c', 'user.name=Test', '-c', 'user.email=test@example.com', '-c', 'commit.gpgsign=false', '-c', 'tag.gpgsign=false', ...args], {
    cwd: dir, env: { ...env, GIT_AUTHOR_DATE: `${String(1_700_000_000 + time)} +0000`, GIT_COMMITTER_DATE: `${String(1_700_000_000 + time)} +0000` }, encoding: 'utf8',
  }).trim()
  git(['init', '--quiet', '--initial-branch=main'])
  let tick = 1
  return {
    dir, git,
    write(files) {
      for (const [path, contents] of Object.entries(files)) {
        mkdirSync(join(dir, path, '..'), { recursive: true })
        writeFileSync(join(dir, path), contents)
      }
    },
    commit(time = tick++) {
      git(['add', '--all'])
      git(['commit', '--quiet', '--message', `at ${String(time)}`], time)
      return git(['rev-parse', 'HEAD'])
    },
  }
}

/**
 * Give the test a private home whose Git configuration sends each address to a fixture.
 * @param routes - an address (without or with `.git`) to the fixture it is served from.
 * @param extra - more configuration text, such as `[protocol]` settings.
 */
export function routeAddresses(routes: Record<string, Fixture>, extra = ''): void {
  const home = scratch()
  const config = Object.entries(routes).map(([address, fixture]) =>
    `[url "${pathToFileURL(fixture.dir).href}"]\n\tinsteadOf = ${address}\n\tinsteadOf = ${address}.git\n`).join('')
  writeFileSync(join(home, '.gitconfig'), config + extra)
  vi.stubEnv('HOME', home)
  vi.stubEnv('XDG_CONFIG_HOME', home)
  onCleanup(() => { vi.unstubAllEnvs() })
}

export const FILE = { transports: ['file'], timeoutMs: 30000 } as const

export interface Served {
  url: string
  requests: string[]
  close(): Promise<void>
}

/** Serve `handler` on loopback until the test ends. */
export async function serve(handler: (request: http.IncomingMessage, response: http.ServerResponse) => void): Promise<Served> {
  const requests: string[] = []
  const server = http.createServer((request, response) => {
    requests.push(request.url ?? '/')
    handler(request, response)
  })
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
  const served = {
    url: `http://127.0.0.1:${String((server.address() as AddressInfo).port)}`,
    requests,
    close: () => new Promise<void>((resolve) => {
      server.close(() => { resolve() })
      server.closeAllConnections()
    }),
  }
  onCleanup(served.close)
  return served
}
