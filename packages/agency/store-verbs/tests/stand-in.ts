// Donors: deepseek-ai/deepseek-harness@841f76d3 apps/plugin-market-generator/README.md (the index document: format 1, plugins with versions, each version's `source`, as the generator writes it and packages/util/plugin-market-index/src/index.ts parses it) and packages/boot/plugin-manager/tests/manager.spec.ts:320-345 (a Git repository in a scratch folder with a package and its patch, committed there, reached through `url.<file URL>.insteadOf` in GIT_CONFIG_GLOBAL); cordis-accounts@8072e55 packages/host-plugin/test/helpers.ts `fakeService` (a node:http server on 127.0.0.1 port 0, here without the account endpoints).
// Changed: no donor serves an index. This is the smallest server that does: a path to a JSON document, anything else a 404, every request path recorded. The index entries point at Git sources only, so installing from them needs no network: the repository is in a scratch folder and `insteadOf` sends the entry's https address to it. A listing of a name and version that the source does not deliver is how the refusal is shown. No npm registry: the donor stand-in for one (cordis-accounts packages/mock-providers/src/registry.ts) is not brought.
import { execFileSync } from 'node:child_process'
import { cpSync, mkdirSync } from 'node:fs'
import http, { type IncomingHttpHeaders } from 'node:http'
import type { AddressInfo } from 'node:net'
import { pathToFileURL } from 'node:url'

export interface IndexServer {
  /** `http://127.0.0.1:<port>`, no trailing slash. */
  url: string
  /** The path of every request made, in order. */
  requests: string[]
  /** The headers of each of them, in the same order. */
  headers: IncomingHttpHeaders[]
  close(): Promise<void>
}

/**
 * Serve JSON documents on loopback.
 * @param documents - a map from a request path (`/index.json`) to the value served there as JSON.
 * @returns the server; `close` ends it and its open connections.
 */
export async function serveIndex(documents: Record<string, unknown>): Promise<IndexServer> {
  const requests: string[] = []
  const headers: IncomingHttpHeaders[] = []
  const server = http.createServer((request, response) => {
    const path = new URL(request.url ?? '/', 'http://127.0.0.1').pathname
    requests.push(path)
    headers.push(request.headers)
    if (!(path in documents)) {
      response.writeHead(404).end()
      return
    }
    response.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(documents[path]))
  })
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
  const { port } = server.address() as AddressInfo
  return {
    url: `http://127.0.0.1:${String(port)}`,
    requests,
    headers,
    close: () => new Promise<void>((resolve) => {
      server.close(() => { resolve() })
      server.closeAllConnections()
    }),
  }
}

/**
 * A format 1 index document.
 * @param plugins - the entries, as `listing` builds them.
 */
export function indexDocument(plugins: unknown[], title = 'Stand-in index'): unknown {
  return { format: 1, title, description: 'An index served on loopback for tests.', plugins }
}

/**
 * One plugin entry with one version whose source is a Git repository.
 * @param name - the name the index lists.
 * @param version - the version the index lists.
 * @param origin - the repository's canonical https address, with an owner and a project.
 * @param commit - the full commit the version is pinned to.
 */
export function listing(name: string, version: string, origin: string, commit: string): unknown {
  return {
    name, title: name, description: `${name} from the stand-in`,
    versions: [{ version, publishTimestamp: 1, source: { type: 'git', url: origin, commit } }],
  }
}

/**
 * A Git repository in `directory` holding a copy of `fixture`, with one commit.
 * @param directory - an absolute folder that does not exist yet.
 * @param fixture - the folder to copy into it.
 * @param env - the environment of the git calls.
 * @returns the commit.
 */
export function commitFixture(directory: string, fixture: string, env: NodeJS.ProcessEnv): string {
  mkdirSync(directory, { recursive: true })
  cpSync(fixture, directory, { recursive: true })
  const git = (...args: string[]): string => execFileSync('git', args, { cwd: directory, env, encoding: 'utf8' }).trim()
  git('init', '--initial-branch=main')
  git('add', '.')
  git('-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', '-c', 'commit.gpgsign=false', 'commit', '-m', 'the fixture')
  return git('rev-parse', 'HEAD')
}

/**
 * The text of a git configuration that sends `origin` (and its `.git` form, which the install spec uses) to `repository`.
 * @param repository - the folder of the repository.
 * @param origin - the canonical https address an index entry names.
 */
export function insteadOf(repository: string, origin: string): string {
  return `[url "${pathToFileURL(repository).href}"]\n insteadOf = ${origin}\n insteadOf = ${origin}.git\n`
}
