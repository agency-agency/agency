// Derived from mecattaf/dsh-superagent-prototype@27e244b (MIT), tests/sources.spec.ts
// Changed: the helpers of the GitHub tests (`host`, `openPull`, `endedPull`, `agentsPull`, `github`, `refused`) on the floor fixture; the gh command is stubbed at `Commands.run`, so no process starts and nothing reaches the network.
/**
 * The GitHub Source on the floor fixture: a real Store and Engine, the kind registered, and `gh` stubbed at `Commands.run`.
 * The stub answers `gh api user` with the agent's login and every other call from a table of routes by path.
 */
import { rmSync } from 'node:fs'
import { vi } from 'vitest'
import type { Ticket } from '@factory-floor/core'
import { commandError } from '../../src/infra/commands.ts'
import { Github } from '../../src/infra/github.ts'
import type { Pull } from '../../src/sources/github-pull.ts'
import { Config, githubKind, type GithubConfig } from '../../src/sources/github.ts'
import { floorHost, newDirectory } from '../fixture.ts'

export const REPOSITORY = 'acme/widgets'
export const AGENT = 'agent-bot'

/** The GitHub Source on a fresh floor host; `config` overrides the plugin row's keys. */
export function githubHost(config: Partial<GithubConfig> = {}) {
  const directory = newDirectory()
  const h = floorHost(directory)
  const row = Config({ repository: REPOSITORY, ...config })
  const kind = githubKind(row, () => ctx)
  h.sources.register(kind)
  const ctx = h.context(kind)
  const github = new Github(ctx.commands, REPOSITORY)
  const stop = async () => { await h.stop(); rmSync(directory, { recursive: true, force: true }) }
  return { ...h, ctx, config: row, kind, github, stop }
}
export type GithubHost = ReturnType<typeof githubHost>

export const openTicket = (id: string): Ticket => ({ id, title: id, decisionId: `d-${id}`, mandate: { strength: 'explicit', policyVersion: '',
  basis: { via: 'listed' }, actor: { source: 'github', id: 'alice' }, scope: '' },
  channels: [], assignments: [], inputs: [], undelivered: [], createdAt: '', updatedAt: '', origin: { triggerId: `source-${id}`, triggerIds: [] } })
export const execution = (name: string) => ({ name, directory: `/w/${name}`, assignment: '' })
export const pulled = (number: number) => ({ follows: [{ thread: `github:${number}`, own: true }] })
export const openPull = (number: number): Pull => ({ number, title: 'Fix the margin', state: 'open',
  html_url: `https://github.com/${REPOSITORY}/pull/${number}`, user: { login: 'carol' },
  head: { sha: 'abc', ref: 'fix', repo: { full_name: REPOSITORY } } })
export const endedPull = (number: number, at: string, merged = true): Pull =>
  ({ ...openPull(number), state: 'closed', merged, ...merged ? { merged_at: at } : { closed_at: at } })
export const agentsPull = (number: number, ref: string, repo = REPOSITORY): Pull =>
  ({ ...openPull(number), user: { login: AGENT }, head: { sha: 'abc', ref, repo: { full_name: repo } } })
export const notification = (number: number, kind: 'issues' | 'pulls' = 'issues') => ({ id: `n${number}`, updated_at: '2026-09-09T00:00:00Z',
  reason: 'mention', repository: { full_name: REPOSITORY },
  subject: { url: `https://api.github.com/repos/${REPOSITORY}/${kind}/${number}`, type: kind === 'pulls' ? 'PullRequest' : 'Issue', title: '' } })
/** The error `gh` gives for an HTTP status. */
export const refused = (status: number, text: string) => commandError({ stderr: `gh: ${text} (HTTP ${status})`, code: 1 })

/** Stubs the `gh api` calls against `acme/widgets` and returns the requested paths in order (the `user` call is not listed). */
export function stubGh(h: Pick<GithubHost, 'ctx'>, routes: Record<string, unknown>): string[] {
  const reads: string[] = []
  vi.spyOn(h.ctx.commands, 'run').mockImplementation(async (_program, args) => {
    if (args[1] === 'user') return JSON.stringify({ login: AGENT })
    reads.push(args[1]!.replace(`repos/${REPOSITORY}/`, ''))
    const path = reads.at(-1)!.split('?')[0]!
    const list = /\/(comments|reviews|statuses)$/.test(path) ? [] : refused(404, 'Not Found')
    const route = routes[path] ?? (path.endsWith('/check-runs') ? { check_runs: [] } : list)
    const value: unknown = typeof route === 'function' ? (route as () => unknown)() : route
    if (value instanceof Error) throw value
    if (args.includes('--include')) return `HTTP/2.0 200 OK\r\nX-Poll-Interval: 60\r\n\r\n${JSON.stringify(value)}`
    return JSON.stringify(args.includes('--slurp') ? [value] : value)
  })
  return reads
}
export const bare = (reads: string[]) => reads.map(path => path.split('?')[0])
