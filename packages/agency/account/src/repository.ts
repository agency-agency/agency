// Donors: packages/agency/repo-facts (`readAt` and `manifestFacts`, which read a package.json at a commit with no code run; `fetchAgencyIndex` and `standingOf`, agency's index and where a plugin stands); q-sync's own scoping of its D8 (a Git entry whose commit declares another package name replaces that package, and the sync then removes it).
// Changed: new file. A read is given up after `READ_LIMIT_MS` (and each Git command of it), and a location in a form the account service takes and the reader's parser does not (`gitlab:`, `bitbucket:`, `git@host:path`) is read as the https or ssh address it stands for. What the plugin list sync needs to know of a repository, behind one seam so a test hands it a stand-in: the name and version the commit's package.json declares (said as a value, never thrown: a repository that cannot be read is one more answer), and agency's index, fetched once for the standing of the plugins `status` shows.
import { type GitTransports, agencyIndexUrl, fetchAgencyIndex, manifestFacts, readAt, type AgencyIndex } from '@agency-agency/repo-facts';

/** What the package.json at a commit declares (`dsh`: it declares `dsh.bundle` and no `agency.bundle`), or why it could not be read. */
export type ManifestRead = { ok: true; name?: string; version?: string; dsh?: true } | { ok: false; why: string };

/** What the plugin list sync asks of repositories. */
export interface RepoReader {
  /**
   * Read the package.json of a Git entry at its commit, without running any code of the repository.
   * @param location - the entry's `location`: the repository address before the `#`.
   * @param commit - the entry's `spec`.
   */
  manifestAt(location: string, commit: string): Promise<ManifestRead>;
  /** Agency's own index, to decide where a plugin stands; a failure is a value. */
  index(): Promise<AgencyIndex>;
}

/** How long one read of a repository may take before it is given up: the sync's queue waits for it. */
export const READ_LIMIT_MS = 60_000;

/** Options of the reader a core builds. */
export interface RepoReaderOptions {
  /** The limit of one read in milliseconds; default: `READ_LIMIT_MS`. */
  readLimitMs?: number;
  /** The address of agency's index; default: repo-facts' `agencyIndexUrl()` when the reader is made. */
  indexUrl?: string;
  /** The Git transports the reader may use; default: https and ssh. */
  transports?: GitTransports;
}

/** pnpm's host shorthands, as the account service accepts them for a Git entry, and where they read from. */
const SHORTHAND_HOSTS: Record<string, string> = { gitlab: 'gitlab.com', bitbucket: 'bitbucket.org' };

/**
 * The address the reader is given for a Git entry's `location`. The account service accepts, beside `github:`, https and ssh
 * addresses, the shorthands `gitlab:` and `bitbucket:` and the scp-like `git@host:path`; the reader takes none of them as
 * written, and an entry in one of them would be skipped as unreadable.
 */
export function readableAddress(location: string): string {
  const shorthand = /^(gitlab|bitbucket):([^\s#?:]+)$/i.exec(location);
  if (shorthand !== null) {
    const kind = (shorthand[1] as string).toLowerCase();
    return `https://${SHORTHAND_HOSTS[kind] as string}/${shorthand[2] as string}${/\.git$/i.test(shorthand[2] as string) ? '' : '.git'}`;
  }
  const scp = /^git@([^\s/:@]+):([^\s#?]+)$/i.exec(location);
  return scp === null ? location : `ssh://git@${scp[1] as string}/${(scp[2] as string).replace(/^\/+/, '')}`;
}

/**
 * Text that came from a repository or a host, as one line fit to print on a terminal: control characters (escape sequences among
 * them) become `?`, and a long text ends in `...`.
 */
export function printable(text: string, limit = 160): string {
  const line = text.replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]/g, '?');
  return line.length > limit ? `${line.slice(0, limit)}...` : line;
}

/** What `fetch` and `JSON.parse` say when the index does not answer in time or is not JSON, as one plain line. */
export function plainly(error: string): string {
  if (/aborted due to timeout/i.test(error)) return 'the index did not answer within 15 s';
  if (/in JSON at position|Unexpected end of JSON|is not valid JSON/i.test(error)) return 'the index is not valid JSON';
  return error;
}

/** The reader a core uses. */
export function repoReader(options: RepoReaderOptions = {}): RepoReader {
  const limit = options.readLimitMs ?? READ_LIMIT_MS;
  const indexUrl = options.indexUrl ?? agencyIndexUrl();
  return {
    async manifestAt(location, commit) {
      let timer: ReturnType<typeof setTimeout> | undefined;
      try {
        const asked = readAt(readableAddress(location), commit, ['package.json'], { timeoutMs: limit, ...options.transports === undefined ? {} : { transports: options.transports } });
        // A host that takes the connection and never answers costs one limit, not one limit for each Git command of the read.
        const late = new Promise<never>((_resolve, reject) => { timer = setTimeout(() => reject(new Error(`the repository did not answer within ${String(Math.round(limit / 1000))} s`)), limit); });
        asked.catch(() => undefined);
        const files = await Promise.race([asked, late]);
        const bytes = files.get('package.json');
        if (bytes === undefined) return { ok: false, why: 'the commit has no package.json' };
        const facts = manifestFacts(bytes);
        return { ok: true, ...(facts.name === undefined ? {} : { name: facts.name }), ...(facts.version === undefined ? {} : { version: facts.version }), ...(facts.dshBundle && !facts.agencyBundle ? { dsh: true as const } : {}) };
      } catch (error) {
        return { ok: false, why: printable(error instanceof Error ? error.message : String(error)) };
      } finally {
        clearTimeout(timer);
      }
    },
    async index() {
      const read = await fetchAgencyIndex(indexUrl);
      return read.ok ? read : { ...read, error: plainly(read.error) };
    },
  };
}
