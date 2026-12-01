// Donors: Orca src/cli/specs/plugin-install.ts:13-14 and skill-guides/orca-cli/references/plugins.md:158-180 ("fails with approval_required before anything is written; it lists ... the publisher and repository, and the exact command to re-run with --approve <fingerprint>"; a fingerprint that no longer matches is `approval_stale` "with the new grants and a new fingerprint"; the fingerprint is the first 32 hex characters of the SHA-256 of a JSON array that starts with a versioned literal, written `ap1-<hex>`; "The same data is in the JSON error.data ... so a program need not parse prose"; the message lines `Source: <repo> (<ref>) at commit <c>.` and `Publisher: <owner>.`); deepseek-ai/deepseek-harness@841f76d3 packages/client/ui-plugin-market/src/client/locales.ts:192 (`installTrust`, printed verbatim) and src/client/DiscoverSection.tsx `ConfirmDialog` (the facts shown before an install: title, version, author, source facts, the trust notice); packages/boot/plugin-manager/src/build-approval.ts (agency's own two steps for build scripts: `pendingBuilds`, then the same install with `approvedBuilds`, and `stale-approval` for a name no longer pending).
// Changed: the fingerprint binds the source (the repository, or the registry, or the tarball), the commit, the name and the version, which is what a person approves here; nothing is stored, so the same facts give the same token on any run. The error codes are the plugin manager's style: `approval-required`, and its own `stale-approval`.
import { createHash } from 'node:crypto'
import { pinnedGitOrigin } from '@agency-agency/plugin-manager'
import type { Facts } from './facts.ts'

/** DSH's `installTrust`, verbatim. */
export const INSTALL_TRUST = 'Plugins run on this machine with your permissions. Make sure you trust where this one comes from.'

/** What reading agency's index gave: its address, and why it could not be read when it could not. */
export interface IndexRead {
  readonly url: string
  readonly error?: string
}

/**
 * The token a third-party install is approved with: the same facts always give the same token.
 * @param facts - what was read of the package.
 * @returns `ap1-` and 32 hex characters.
 */
export function approvalToken(facts: Facts): string {
  const source = facts.kind === 'git' ? pinnedGitOrigin(facts.spec) ?? facts.spec : facts.kind === 'registry' ? facts.registry ?? '' : facts.spec.trim()
  const identity = ['agency-plugin-approval-v1', facts.kind, source, facts.commit ?? '', facts.name ?? facts.file ?? '', facts.version ?? '']
  return `ap1-${createHash('sha256').update(JSON.stringify(identity)).digest('hex').slice(0, 32)}`
}

/** One word as a POSIX shell reads it back unchanged. */
export function shellWord(word: string): string {
  return /^[\w@%+=:,./#^-]+$/.test(word) && !word.startsWith('#') ? word : `'${word.replaceAll("'", `'\\''`)}'`
}

/** The approval an answer carries: the facts, the trust sentence, how agency's index was read, the token and the exact second command. */
export interface Approval extends Facts {
  readonly standing: 'third-party'
  readonly trust: string
  readonly index?: IndexRead
  readonly token: string
  /** The second command, as the words after `agency`. */
  readonly next: string[]
  /** The second command as one line to type. */
  readonly command: string
}

function listing(values: Readonly<Record<string, string>> | undefined): string {
  const entries = Object.entries(values ?? {})
  return entries.length === 0 ? 'none' : entries.map(([name, value]) => `${name} ${value}`).join(', ')
}

/** What the commit was read from, in words: a tag, a branch, the default branch, or the commit as given. */
function refWords(facts: Facts): string {
  if (facts.refKind === 'commit') return 'commit'
  return `${facts.refKind === 'head' ? 'default branch' : facts.refKind ?? 'ref'} ${facts.ref ?? ''}`
}

/** The lines a person reads: what the package is, where it comes from, what it adds, the trust sentence and the command. */
function lines(facts: Facts, index: IndexRead | undefined, command: string): string[] {
  const named = facts.name === undefined ? facts.file ?? facts.spec : `${facts.name}${facts.version === undefined ? '' : `@${facts.version}`}`
  const where = facts.kind === 'git'
    ? `Source: ${facts.repository ?? facts.spec} (${refWords(facts)}) at commit ${facts.commit ?? ''}.`
    : facts.kind === 'registry' ? `Source: the registry ${facts.registry ?? 'that pnpm\'s configuration names'}.` : `Source: the tarball ${facts.spec.trim()}.`
  const rows = facts.rows ?? []
  const scripts = Object.entries(facts.scripts ?? {})
  return [
    ...facts.description === undefined ? [] : [`${named}: ${facts.description}`],
    where,
    ...facts.publisher === undefined ? [] : [`Publisher: ${facts.publisher}.`],
    ...facts.kind === 'registry' && facts.repository !== undefined ? [`Repository, as the package declares it: ${facts.repository}.`] : [],
    ...facts.license === undefined ? [] : [`License: ${facts.license}.`],
    facts.bundle === null ? 'Whether it declares agency.bundle is read when pnpm installs it.' : `Declares agency.bundle: ${facts.bundle ? 'yes' : 'no'}.`,
    ...facts.kind === 'git' ? [`Rows its patch adds: ${rows.length === 0 ? 'none' : rows.map(row => row.id === undefined ? row.name : `${row.id} (${row.name})`).join(', ')}.`] : [],
    ...(facts.overrides ?? []).length === 0 ? [] : [`Rows its patch changes: ${(facts.overrides ?? []).join(', ')}.`],
    ...facts.kind === 'tarball' ? [] : [`Engines: ${listing(facts.engines)}. Peers: ${listing(facts.peers)}.`],
    ...facts.kind === 'tarball' ? [] : [`Scripts pnpm could ask to run: ${scripts.length === 0 ? 'none' : scripts.map(([name, text]) => `${name}: ${text}`).join('; ')}.`],
    ...index?.error === undefined ? [] : [`agency's index could not be read (${index.error}), so this is treated as third-party.`],
    INSTALL_TRUST,
    `To go ahead, run: ${command}`,
  ]
}

/**
 * The approval of a third-party install or update.
 * @param facts - what was read of the package.
 * @param index - how agency's index was read, for a Git package.
 * @param next - the second command without its `--approve`, as the words after `agency`.
 * @returns the approval, with the token and the full second command.
 */
export function approvalOf(facts: Facts, index: IndexRead | undefined, next: readonly string[]): Approval {
  const token = approvalToken(facts)
  const words = [...next, '--approve', token]
  return {
    standing: 'third-party', ...facts, trust: INSTALL_TRUST, ...index === undefined ? {} : { index }, token,
    next: words, command: ['agency', ...words].map(shellWord).join(' '),
  }
}

/**
 * The error a third-party install or update answers with: `approval-required` when no token was given, `stale-approval`
 * when the token given does not match what was read now. Its `approval` holds the facts and the new second command.
 */
export function approvalError(approval: Approval, given: string | undefined): { code: 'approval-required' | 'stale-approval'; diagnostic: string; approval: Approval } {
  const named = approval.name === undefined ? approval.file ?? approval.spec : `${approval.name}${approval.version === undefined ? '' : `@${approval.version}`}`
  const head = given === undefined
    ? `${named} is third-party: agency's index does not list it, so it is installed only once you approve it. Nothing was written.`
    : `The approval ${given} is stale: it is not the one for ${named} as it reads now. Nothing was written.`
  return {
    code: given === undefined ? 'approval-required' : 'stale-approval',
    diagnostic: [head, ...lines(approval, approval.index, approval.command)].join('\n'),
    approval,
  }
}
