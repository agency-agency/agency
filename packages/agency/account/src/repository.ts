// Donors: packages/agency/repo-facts (`readAt` and `manifestFacts`, which read a package.json at a commit with no code run; `fetchAgencyIndex` and `standingOf`, agency's index and where a plugin stands); q-sync's own scoping of its D8 (a Git entry whose commit declares another package name replaces that package, and the sync then removes it).
// Changed: new file. What the plugin list sync needs to know of a repository, behind one seam so a test hands it a stand-in: the name and version the commit's package.json declares (said as a value, never thrown: a repository that cannot be read is one more answer), and agency's index, fetched once for the standing of the plugins `status` shows.
import { type GitTransports, fetchAgencyIndex, manifestFacts, readAt, type AgencyIndex } from '@agency-agency/repo-facts';

/** What the package.json at a commit declares, or why it could not be read. */
export type ManifestRead = { ok: true; name?: string; version?: string } | { ok: false; why: string };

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

/** Options of the reader a core builds. */
export interface RepoReaderOptions {
  /** The address of agency's index; default: the one agency ships. */
  indexUrl?: string;
  /** The Git transports the reader may use; default: https and ssh. */
  transports?: GitTransports;
}

/** The reader a core uses. */
export function repoReader(options: RepoReaderOptions = {}): RepoReader {
  return {
    async manifestAt(location, commit) {
      try {
        const files = await readAt(location, commit, ['package.json'], options.transports === undefined ? {} : { transports: options.transports });
        const bytes = files.get('package.json');
        if (bytes === undefined) return { ok: false, why: 'the commit has no package.json' };
        const facts = manifestFacts(bytes);
        return { ok: true, ...(facts.name === undefined ? {} : { name: facts.name }), ...(facts.version === undefined ? {} : { version: facts.version }) };
      } catch (error) {
        return { ok: false, why: error instanceof Error ? error.message : String(error) };
      }
    },
    index: () => fetchAgencyIndex(options.indexUrl),
  };
}
