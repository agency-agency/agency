// Donors: deepseek-ai/deepseek-harness@841f76d3 apps/plugin-market-generator/src/fetchers.ts (`gitEnv`, `git` and `gitRefs`, 120-184: the Git environment without GIT_ overrides, no prompts or LFS downloads, the safety settings, standard input closed, the peeled `^{}` line of an annotated tag); packages/boot/plugin-market/src/repository-cache.ts (478-492: `killDescendants` with `SIGKILL`, so a deadline ends Git with the remote helper and ssh it started; `core.askPass=` empty, `http.followRedirects=false`, `LC_ALL=C`, `GIT_ASKPASS` and `SSH_ASKPASS` empty, `SSH_ASKPASS_REQUIRE=never`, `GCM_INTERACTIVE=never`, `GIT_LITERAL_PATHSPECS=1`).
// Changed: a failed command is reported as RepoFactsError with the first line of Git's own message, with any user information of an address removed and its control and format characters written out (`printable`), with what a refused credential prompt means and, for a command stopped at its deadline, the deadline; Git is spawned in a process group of its own, which the deadline or a failure ends whole, since Node's `execFile` has no `killDescendants` and starts no group; `ls-remote` is asked for `--symref` and for the branches too, so the default branch is named; the transports default to https and ssh and the deadline to the generator's 60000 ms.
import { spawn } from 'node:child_process'
import { printable, RepoFactsError } from './error.ts'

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
/** DSH's `withGitObjects` output buffer, the bound on what one Git command may write. */
const MAX_OUTPUT_BYTES = 256 * 1024 * 1024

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
function reason(text: string): string {
  const line = printable((text.split('\n').find(candidate => candidate.trim() !== '') ?? 'no message').trim().replace(/(\b[a-z][a-z0-9+.-]*:\/\/)[^/\s@]*@/gi, '$1'))
  // Git asks for a user name when the host answers that it needs one: GitHub answers so for a repository that does not exist too.
  return /terminal prompts disabled/.test(line) ? `${line} (the repository does not exist, or it is private and Git has no credentials for it; agency never asks for them)` : line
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
  const timeout = options.timeoutMs ?? GIT_TIMEOUT_MS
  // Its own process group: Git's remote helper or ssh outlives a Git that is stopped alone, still connected to the host.
  const child = spawn('git', [...safety, ...args], { cwd, env: gitEnv(), detached: true, stdio: 'pipe' })
  const end = () => {
    try { if (child.pid !== undefined) process.kill(-child.pid, 'SIGKILL') } catch { /* the group has ended */ }
  }
  let problem: string | undefined
  const stop = (why: string) => {
    problem ??= why
    end()
    // Whatever still holds Git's output, it is not waited for.
    child.stdout.destroy()
    child.stderr.destroy()
  }
  const deadline = setTimeout(() => { stop(`it did not finish within ${String(timeout)} ms`) }, timeout)
  const collect = (stream: NodeJS.ReadableStream, chunks: Buffer[]) => {
    let size = 0
    stream.on('data', (chunk: Buffer) => {
      size += chunk.length
      if (size > MAX_OUTPUT_BYTES) stop(`it wrote more than ${String(MAX_OUTPUT_BYTES)} bytes`)
      else chunks.push(chunk)
    })
  }
  const stdout: Buffer[] = []
  const stderr: Buffer[] = []
  collect(child.stdout, stdout)
  collect(child.stderr, stderr)
  // Git may exit before it reads its input; the exit status reports that failure, so the broken pipe is not a second one.
  child.stdin.on('error', () => {})
  child.stdin.end(input ?? '')
  try {
    const status = await new Promise<number | null>((resolve, reject) => {
      child.on('error', reject)
      child.on('close', resolve)
    })
    if (problem === undefined && status === 0) return Buffer.concat(stdout)
    end()
    throw new RepoFactsError('git-failed', `git ${args[0] ?? ''} failed: ${problem ?? reason(Buffer.concat(stderr).toString('utf8'))}`)
  } catch (error) {
    if (error instanceof RepoFactsError) throw error
    end()
    throw new RepoFactsError('git-failed', `git ${args[0] ?? ''} failed: ${reason((error as Error).message)}`, { cause: error })
  } finally {
    clearTimeout(deadline)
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
