// Derived from mecattaf/dsh-superagent-prototype@27e244b (MIT), src/kv.ts
// Changed: the schema key holds the floor-1 marker; dshd, Feishu and legacy-queue families dropped; the GitHub families kept; hc-binding: and
// worker-binding: added; value types owned by @factory-floor/floor come through the FloorTypes augmentation.
/**
 * Typed key-value store keys and key families grouped by the single component that owns and writes each family.
 * Readers and writers refer to a record by its entry here so each key is spelled once with its value type.
 */
import type { HcEndReason } from '@factory-floor/hc'
import type { SettingsVersion } from './store.ts'

/** Key of a KV record whose value has type `V`; a plain string represents an untyped key. */
export type Key<V> = string & { readonly __value?: V }
/** Family of KV records sharing a prefix: callable to build a key from its name parts, and exposing `prefix` for listing. */
export type Family<V, A extends unknown[]> = ((...name: A) => Key<V>) & { readonly prefix: string }
/** Define a single typed KV key; external Source plugins use `record` and `family` to type their own keys. */
export const record = <V>(key: string) => key as Key<V>
/** Define a KV key family whose keys join `prefix` and name parts with `:` (or a custom `format`). */
export function family<V, A extends unknown[] = [string]>(prefix: string, format = (...name: A) => name.join(':')): Family<V, A> {
  return Object.assign((...name: A) => `${prefix}${format(...name)}` as Key<V>, { prefix })
}

/**
 * Types that `@factory-floor/floor` owns and the store only persists. The floor fills this interface by module augmentation,
 * the way effect kinds extend `EffectPayloads`:
 *
 * ```ts
 * declare module '@factory-floor/store' {
 *   interface FloorTypes { settings: Settings; settingsOrigin: SettingsOrigin; settingsSave: SettingsSave
 *     promptVersion: PromptVersion; workflowRun: WorkflowRun; journalLine: JournalLine; nestedPin: NestedPin }
 * }
 * ```
 *
 * A name the floor has not filled resolves to the fallback given where it is used.
 */
export interface FloorTypes {}
/** The type the floor filled in for `name`, or `Fallback` while it has not. */
export type FloorType<Name extends string, Fallback> = FloorTypes extends { [K in Name]: infer V } ? V : Fallback

/** How the floor settled an hc terminal's end (the verdict table of the hc executor). */
export type HcVerdict = 'completed' | 'task-failed' | 'stopped' | 'killed' | 'cut' | 'lost' | 'launching' | 'never-ran' | 'superseded'
/** Tokens a worker's model calls used; `inputTokens` and `outputTokens` are always there, a harness reports the other buckets or not. */
export interface TokenUsage {
  inputTokens: number
  outputTokens: number
  totalTokens?: number
  cacheReadTokens?: number
  cacheWriteTokens?: number
  reasoningTokens?: number
}
/** What a recipe was when an Assignment launched: its argv, the names (never the values) of the env it set, model and effort. */
export interface RecipeSnapshot { argv: string[]; env: string[]; model?: string; effort?: string }
/** The hc terminal of one Assignment, written in state `launching` before `terminal.run` and kept after it ends. */
export interface HcBinding {
  executor: 'hc'
  /** The hc core's id from `hello`; a different id later means the core was replaced and the address means nothing. */
  core: string
  /** The hc `on` machine; unset means the floor's own host. */
  machine?: string
  /** The terminal address (`t7`), set once `terminal.run` answers. */
  address?: string
  /** The terminal name: 1–32 of `[a-z0-9-_.]`. */
  name: string
  /** The Ticket the Assignment belongs to (its `floor.ticket` label). */
  ticket?: string
  recipe: string
  harness?: string
  cwd?: string
  frozen: RecipeSnapshot
  state: 'launching' | 'running' | 'ended'
  launchedAt: string
  /** The Inputs the brief carried. */
  inputIds: string[]
  /** The harness thread, its transcript and config directory, as the `floor/worker-launch` waterfall set them. */
  sessionId?: string
  transcriptPath?: string
  configDir?: string
  lastTurn?: number
  lastStatus?: string
  /** What the terminal's `blocked` status asked, as hc reported it (`kind` permission, question or auth, and its `msg`); set only while it is blocked. */
  lastAsk?: { kind?: string; msg?: string }
  idleSince?: string
  nudges?: number
  usage?: TokenUsage
  ended?: { at: string; verdict: HcVerdict; exitCode?: number; signal?: number; reason?: HcEndReason }
  /** When the floor removed the ended terminal from hc. */
  removedAt?: string
  /** True when the ended terminal stays in hc to be read or attached. */
  kept?: boolean
  /** The sha256 (hex) of the worker's launch token; the control socket's `hello` checks a presented token against it. */
  tokenSha256?: string
  /** The promoted step a step recipe's worker ran, as it was at launch. */
  step?: StepRecord
}
/** A promoted step (`<protocol>/steps/<name>`) as one launch ran it: its path and the sha256 (hex) of its bytes. */
export interface StepRecord { program: string; sha256: string }
/**
 * The git checkout of one Ticket: written before it is made, so a floor that dies in between finds what may exist. It outlives its
 * removal as the record that the checkout is gone, and a launch after a person's message resumed the Ticket makes it again from
 * its branch; the branch and its commits stay in the repository either way.
 */
export interface HcWorktree {
  /** The repository's own checkout, where `git worktree add` and `remove` run. */
  repo: string
  /** The repository's common git directory: the identity a relaunch checks the checkout against. */
  key: string
  path: string
  branch: string
  createdAt: string
  /** When the checkout was removed. */
  removedAt?: string
  /** Why the checkout was left: uncommitted or untracked files, a detached HEAD, another branch, or its repository is gone. Not tried again unless the Ticket resumes and ends again. */
  kept?: string
}
/** The infrastructure failures (spawn, lost, cut) of one Ticket's workers since its last worker that ran to a verdict of its own. */
export interface HcInfra { count: number; last: string; at: string }
/** A standing worker (a named helper) that `agency up` or `agency worker adopt` bound, by worker name. */
export interface WorkerBinding {
  worker: string
  core: string
  address: string
  recipe: string
  harness?: string
  cwd?: string
  role: 'worker'
  /** The sha256 of the token its control `hello` presents (`issueToken`); never the token itself. */
  tokenSha256?: string
  /** How its harness thread came back the last time the floor bound it. */
  restore: 'resumed' | 'rebuilt' | 'fresh'
  /** The program's pid when the floor bound it: a live terminal at the address with another pid is not this worker. */
  pid?: number
  /** True when a person adopted a terminal the floor did not start (`agency adopt`): `down` releases it, never kills it. */
  adopted?: boolean
  /** The harness thread id, for `--resume`, with its transcript and config directory. */
  sessionId?: string
  transcriptPath?: string
  configDir?: string
  boundAt: string
}

/** A notified Issue or PR whose read failed, retried until it reads or its failures pass 24 hours. */
export interface GithubRetry { since: string; pr: boolean; failedAt?: string; attempts?: number }

type PromptVersion = FloorType<'promptVersion', { revision: number }>

/**
 * The GitHub Source's keys of one instance: an unnamed instance's are the plain names, and a named one's carry `@<name>` before
 * any `:`, so one instance's keys (and a prefix scan of them) never match another's.
 */
export function githubKeys(name = '') {
  const at = name ? `@${name}` : ''
  return { since: record<string>(`github-since${at}`), retries: record<Record<string, GithubRetry>>(`github-retry${at}`),
    cursor: family<string, [number: number]>(`github-cursor${at}:`),
    stream: family<{ since: string; started: Record<string, string>; etag?: string }, [stream: string]>(`github-stream${at}:`),
    branchCi: record<{ branch?: string; failures?: string[]; revision: number }>(`github-branch-ci${at}`),
    ci: family<{ fingerprint: string; revision: number }, [number: number]>(`github-ci${at}:`) }
}

export const KV = {
  /** Store: the schema marker, `floor-1`. */
  store: { schema: record<string>('schema') },
  /** Settings: current revision, per-block revision, and saved settings snapshots (including the current one). */
  settings: { revision: record<number>('settings-revision'),
    block: family<number, [block: FloorType<'settingsSave', string>]>('settings-block-revision:'),
    version: family<SettingsVersion, [revision: number]>('settings-version:') },
  /** Prompts: current revision and saved prompt versions. */
  prompts: { revision: record<number>('prompt-revision'), version: family<PromptVersion, [revision: number]>('prompt-version:'),
    /** The built-in text of a prompt part an override was edited from, by its `base`, which shows what an upgrade changed. */
    builtIn: family<string, [base: string]>('prompt-built-in:') },
  /** Runtime: the floor's master ID. */
  runtime: { masterId: record<string>('master-id') },
  /** Sessions: the prompt revisions each worker's session has worked under, oldest first; the last entry (`.at(-1)`) is its active revision. */
  sessions: { prompts: family<number[], [session: string]>('session-prompts:') },
  /** Per-Source resolved display names mapping a named ID to its display name. */
  sources: { labels: family<Record<string, string>, [source: string]>('source-labels:') },
  /**
   * GitHub Source: notification cursor and pending retries; per-Issue/PR read cursor shared by notification and polled reads;
   * per-stream cursor, start times by kind, and ETag; default-branch CI state; and per-PR CI fingerprint and revision (`revision`
   * counts reported CI changes so each produces a distinct Trigger ID).
   */
  github: githubKeys(),
  /** hc executor: the terminal binding of each Assignment it launched, by Assignment ID. */
  hc: { binding: family<HcBinding, [assignment: string]>('hc-binding:'),
    /** The infrastructure-failure budget each Ticket has spent, by Ticket ID (rule R3: it never spends the agent budget). */
    infra: family<HcInfra, [ticket: string]>('hc-infra:'),
    /** The recipe a person moved a Ticket to (`ticket.retry --recipe`, `ticket.handoff`), by Ticket ID: its next Assignments run under it. */
    recipe: family<string, [ticket: string]>('hc-recipe:'),
    /** The git checkout a Ticket's workers run in when its recipe asks for one (`worktree: true`), by Ticket ID. */
    worktree: family<HcWorktree, [ticket: string]>('hc-worktree:') },
  /** Standing workers: the binding of each worker the floor keeps up, by worker name. */
  workers: { binding: family<WorkerBinding, [worker: string]>('worker-binding:') },
  /**
   * Workflow Source: each run, its journal lines by run and zero-padded line number, the scripts runs were started with by
   * their SHA-256, the `workflow()` children a run resolved, by run and a key of the reference and the calling script, and
   * the Ticket accepted from each node Trigger, by Trigger ID, once the Source found it.
   */
  workflow: { run: family<FloorType<'workflowRun', unknown>, [run: string]>('workflow-run:'),
    journal: family<FloorType<'journalLine', unknown>, [run: string, seq: string]>('workflow-journal:'),
    script: family<string, [sha256: string]>('workflow-script:'),
    nested: family<FloorType<'nestedPin', unknown>, [run: string, reference: string]>('workflow-nested:'),
    ticket: family<string, [trigger: string]>('workflow-ticket:') },
}
