// Donors: deepseek-ai/deepseek-harness@841f76d3 apps/plugin-market-generator/src/fetchers.ts (`gitEnv`, `git` and `gitRefs`, 120-184: the Git environment without GIT_ overrides, no prompts or LFS downloads, the safety settings, standard input closed, the peeled `^{}` line of an annotated tag); packages/boot/plugin-market/src/repository-cache.ts (478-482: `core.askPass=` empty, `http.followRedirects=false`, `LC_ALL=C`, `GIT_ASKPASS` and `SSH_ASKPASS` empty, `SSH_ASKPASS_REQUIRE=never`, `GCM_INTERACTIVE=never`, `GIT_LITERAL_PATHSPECS=1`).
// Changed: a failed command is reported as RepoFactsError with the first line of Git's own message, with any user information of an address removed; `ls-remote` is asked for `--symref` and for the branches too, so the default branch is named; the transports default to https and ssh and the deadline to the generator's 60000 ms.
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { RepoFactsError } from './error.ts'

const run = promisify(execFile)

/** Git transport names, such as `https`, `ssh`, or `file`. */
export type GitTransports = readonly string[]

export interface GitOptions {
  /** The transports Git may use; every other is refused. Defaults to https and ssh. */
  readonly transports?: GitTransports
  /** Deadline of one Git command; defaults to DSH's 60000. */
  readonly timeoutMs?: number
}

const DEFAULT_TRANSPORTS: GitTransports = ['https', 'ssh']
const GIT_TIMEOUT_MS = 60000

/** The environment of every Git command: the caller's, without Git overrides, and without prompts or LFS downloads. */
function gitEnv(): NodeJS.ProcessEnv {
  const env = Object.fromEntries(Object.entries(process.env).filter(([name]) => !name.startsWith('GIT_') || name === 'GIT_SSH' || name === 'GIT_SSH_COMMAND'))
  // A user's own ssh program keeps precedence; the default only keeps ssh from waiting for a prompt.
  const ssh = env.GIT_SSH === undefined && env.GIT_SSH_COMMAND === undefined ? { GIT_SSH_COMMAND: 'ssh -o BatchMode=yes' } : {}
  return {
    ...env, ...ssh, LC_ALL: 'C', GIT_TERMINAL_PROMPT: '0', GIT_ASKPASS: '', SSH_ASKPASS: '', SSH_ASKPASS_REQUIRE: 'never',
    GCM_INTERACTIVE: 'never', GIT_LFS_SKIP_SMUDGE: '1', GIT_LITERAL_PATHSPECS: '1',
  }
}

/** The first line of what Git said, without the user information of an address. */
function reason(error: unknown): string {
  const text = String((error as { stderr?: unknown }).stderr ?? (error as Error).message ?? error)
  const line = text.split('\n').find(candidate => candidate.trim() !== '') ?? 'no message'
  return line.trim().replace(/(\b[a-z][a-z0-9+.-]*:\/\/)[^/\s@]*@/gi, '$1')
}

/**
 * Run Git with options that keep it from running repository-supplied programs, from following a redirect, from asking
 * for credentials and from using any transport but `options.transports`; `url.<base>.insteadOf` in the user's
 * configuration still applies.
 */
export async function git(args: readonly string[], options: GitOptions, cwd?: string, input?: string): Promise<Buffer> {
  const safety = [
    'core.askPass=', 'core.hooksPath=/dev/null', 'core.fsmonitor=false', 'submodule.recurse=false', 'gc.auto=0', 'maintenance.auto=false',
    'http.followRedirects=false', 'protocol.allow=never',
    ...(options.transports ?? DEFAULT_TRANSPORTS).map(transport => `protocol.${transport}.allow=always`),
  ].flatMap(setting => ['-c', setting])
  const command = run('git', [...safety, ...args], {
    cwd, env: gitEnv(), timeout: options.timeoutMs ?? GIT_TIMEOUT_MS, encoding: 'buffer', maxBuffer: 256 * 1024 * 1024,
  })
  // Git may exit before it reads its input; the exit status reports that failure, so the broken pipe is not a second one.
  command.child.stdin?.on('error', () => {})
  command.child.stdin?.end(input ?? '')
  try {
    return (await command).stdout
  } catch (error) {
    throw new RepoFactsError('git-failed', `git ${args[0] ?? ''} failed: ${reason(error)}`, { cause: error })
  }
}

/** The default branch commit, its name, the branches and the tags of a remote repository. */
export interface RemoteRefs {
  readonly head: string
  /** The default branch's name, when the remote says it. */
  readonly headBranch?: string
  readonly branches: ReadonlyMap<string, string>
  /** Commit of each tag by tag name; annotated tags are peeled. */
  readonly tags: ReadonlyMap<string, string>
}

/**
 * List the default branch commit, the branches and the tags of a repository.
 * @param url - the repository's Git address.
 * @param options - transports and deadline.
 * @returns the refs.
 */
export async function gitRefs(url: string, options: GitOptions): Promise<RemoteRefs> {
  const stdout = (await git(['ls-remote', '--symref', '--', url, 'HEAD', 'refs/heads/*', 'refs/tags/*'], options)).toString('utf8')
  let head: string | undefined
  const branches = new Map<string, string>()
  const tags = new Map<string, string>()
  const headBranch = /^ref: refs\/heads\/(\S+)\tHEAD$/mu.exec(stdout)?.[1]
  for (const [, commit, ref] of stdout.matchAll(/^([0-9a-f]{40})\t(\S+)$/gmu)) {
    if (ref === 'HEAD') head = commit
    const branch = /^refs\/heads\/(.+)$/u.exec(ref as string)
    if (branch !== null) branches.set(branch[1] as string, commit as string)
    const tag = /^refs\/tags\/(.+?)(\^\{\})?$/u.exec(ref as string)
    // A peeled `^{}` line follows its annotated tag and replaces the tag object with the commit.
    if (tag !== null) tags.set(tag[1] as string, commit as string)
  }
  if (head === undefined) throw new RepoFactsError('git-failed', 'the repository has no HEAD commit')
  return { head, ...headBranch === undefined ? {} : { headBranch }, branches, tags }
}
