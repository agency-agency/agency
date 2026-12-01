// Donor: agency-agency/agency packages/agency/store-verbs/src/index.ts (the command layer's own error words); deepseek-ai/deepseek-harness@841f76d3 apps/plugin-market-generator/src/fetchers.ts (the `${url}: ...` message form).
/** Why a read of a repository or of agency's index failed, in a code a caller can branch on. */
export type RepoFactsErrorCode =
  | 'invalid-address'
  | 'short-commit'
  | 'ref-not-found'
  | 'git-failed'
  | 'invalid-manifest'

export class RepoFactsError extends Error {
  constructor(readonly code: RepoFactsErrorCode, message: string, options?: ErrorOptions) {
    super(message, options)
    this.name = 'RepoFactsError'
  }
}
