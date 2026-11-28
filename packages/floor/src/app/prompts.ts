// Derived from mecattaf/dsh-superagent-prototype@27e244b (MIT), src/app/prompts.ts
// Changed: no bundled Source skills or setup wait; nobody is notified of a save; only the worker's prompt (no brain: no orchestrator role, dispatch, admission or Policy section), which the brief carries; imports re-pointed.
/** Manages the versioned worker prompt, its behavioral policies, and operational skills independently of access settings. */
import { z } from 'zod'
import { UserError, key } from '@factory-floor/core'
import type { SettingsOrigin } from '../policy.ts'
import { workerPrompt, sharedPrompt, guides, handoffPolicy, teamDefaults } from './context.ts'
import { fillTemplate } from './skill-files.ts'
import { environmentLines, type Variable } from './execution-environment.ts'
import type { Store } from '@factory-floor/store'
import { Versions } from '@factory-floor/store'
import { KV } from '@factory-floor/store'

/** Prompt sections the team writes; the built-in parts follow the floor's text until the team overrides them. */
export const TEAM_SECTIONS = ['communication', 'scope', 'delivery'] as const
export type TeamSection = typeof TEAM_SECTIONS[number]
/** Markdown headings for each team section; fixed prompt sections refer to them by these exact names. */
const TEAM_HEADINGS: Record<TeamSection, string> = { communication: 'Communication', scope: 'Ticket scope', delivery: 'Delivery requirements' }
export const SKILL_NAME = /^[a-z][a-z0-9-]*$/
/** Prefix prepended to a team skill's name where a worker's harness registers it. */
export const SKILL_PREFIX = 'agency-'
const SkillNameSchema = z.string().regex(SKILL_NAME)
/**
 * The built-in parts a team may override, by key: the worker prompt's parts and the environment template. The handoff keeps
 * the key it had when a brain had one of its own, so a saved override of it still applies.
 */
const PART_KEYS = ['runtime/shared', 'runtime/worker', 'runtime/subscriptions', 'runtime/replies', 'runtime/work', 'runtime/handoff/worker',
  'runtime/environment'] as const
export type PartKey = typeof PART_KEYS[number]
/** A team's text for a built-in part, and `base`, the key of the built-in text it was edited from. */
const OverrideSchema = z.object({ text: z.string(),
  base: z.string().optional().describe('Key of the built-in text it was edited from; copy as read, or omit.') }).strict()
/**
 * A configuration, whose overrides may name a part a later version no longer has, which `Prompts.validate` drops when the
 * saved version holds it and refuses otherwise.
 */
export const PromptConfigSchema = z.object({ communication: z.string(), scope: z.string(), delivery: z.string(),
  skills: z.record(SkillNameSchema, z.string()), overrides: z.record(z.string(), OverrideSchema).optional()
    .describe('Text in place of a built-in part, by its key in prompts/defaults; a part not named follows its built-in text.') }).strict()
export type PromptConfig = z.infer<typeof PromptConfigSchema>
export interface PromptVersion { revision: number; previousRevision: number | null; savedAt: string; source: string; config: PromptConfig;
  /** Original unmigrated config preserved when differences cannot be compared across schema versions. */
  legacy?: { config: unknown } }
export const defaultPrompts = (): PromptConfig => ({ ...teamDefaults, skills: {} })

const ENVIRONMENT_HEADING = 'Execution environment (from this installation\'s settings; it takes precedence over any repository or account named elsewhere in these instructions; an empty value means that part is not configured here). The prepare command of a ticket directory reads the same variables:'
/** A built-in part a team may override: its text, and the placeholders a template's override keeps. */
interface BuiltInPart { text: string; placeholders?: readonly string[] }
let parts: Readonly<Record<PartKey, BuiltInPart>> | undefined
/**
 * The built-in parts of the worker prompt and the template of its generated part, whose data the system fills in, by the key
 * an override names them by. Built on first use, as the texts it reads are imported in a cycle.
 */
export const builtInParts = (): Readonly<Record<PartKey, BuiltInPart>> => parts ??= {
  'runtime/shared': { text: sharedPrompt }, 'runtime/worker': { text: workerPrompt },
  'runtime/subscriptions': { text: `## subscriptions\n${guides.subscriptions}` },
  'runtime/replies': { text: `## replies\n${guides.replies}` },
  'runtime/work': { text: `## work\n${guides.work}` },
  // Headed as the other sections are, since the report tool's description points at it by name.
  'runtime/handoff/worker': { text: `## handoff\n${handoffPolicy}` },
  'runtime/environment': { text: `${ENVIRONMENT_HEADING}\n{variables}`, placeholders: ['{variables}'] },
}
/** The key of a built-in text, which an override's `base` records. */
export const builtInBase = (text: string): string => key('prompt-built-in', text)
/** The built-in part a key names, if any; a name an object's prototype has names none. */
export const builtInPart = (part: string): BuiltInPart | undefined =>
  Object.hasOwn(builtInParts(), part) ? builtInParts()[part as PartKey] : undefined
/** The text of a built-in part: the team's override, else the built-in one. */
const builtIn = (config: PromptConfig, part: PartKey): string =>
  (config.overrides && Object.hasOwn(config.overrides, part) ? config.overrides[part]!.text : undefined) ?? builtInParts()[part].text
/** The execution environment part: its template with the variables. */
export function environmentSection(config: PromptConfig, variables: Variable[]): string {
  return fillTemplate(builtIn(config, 'runtime/environment'), { variables: environmentLines(variables) })
}
/**
 * Assemble the worker prompt's sections in order from fixed templates, the team sections and, last, the generated execution
 * environment.
 */
export function promptParts(config: PromptConfig, environment?: string) {
  // A built-in part names the key its text is overridden by, which for the handoff is the worker's.
  const fixed = (name: string, part = name) => ({ name, kind: 'fixed' as const, key: part, text: builtIn(config, part as PartKey) })
  const team = (name: TeamSection) => ({ name, kind: 'team' as const, heading: `## ${TEAM_HEADINGS[name]}`,
    text: config[name] ? `## ${TEAM_HEADINGS[name]}\n${config[name]}` : '' })
  return [
    fixed('runtime/shared'), fixed('runtime/worker'),
    ...TEAM_SECTIONS.map(team),
    ...['subscriptions', 'replies', 'work'].map(name => fixed(`runtime/${name}`)),
    fixed('runtime/handoff', 'runtime/handoff/worker'),
    ...environment ? [{ name: 'runtime/environment', kind: 'generated' as const, key: 'runtime/environment', text: environment }] : [],
  ].filter(part => part.text)
}
export function composePrompt(config: PromptConfig, environment?: string): string {
  return promptParts(config, environment).map(part => part.text).join('\n\n')
}
export function composeSkill(config: PromptConfig, name: string): string {
  return config.skills[name] ?? ''
}

/** An override whose built-in text changed since its `base`, with that text when kept, or whose part this version no longer has. */
export interface DefaultChange { part: string; base?: string; previous?: string; removed?: true }
/**
 * Indicates an optimistic concurrency conflict when saving a prompt configuration against a stale base revision.
 * Thrown by `Prompts.save` and translated into an HTTP 409 response by the management routes.
 */
export class PromptConflict extends Error {}
/**
 * Stores numbered prompt configurations in `Store` via `Versions` and composes the worker prompt and skills with the execution
 * environment. A worker's brief carries the composed prompt of the current revision (`FloorComposition.workerInstructions`).
 */
export class Prompts {
  private readonly versions: Versions<PromptVersion>
  constructor(private readonly store: Store, private readonly maxChars: () => number, private readonly environment: () => Variable[]) {
    this.versions = new Versions(store, KV.prompts.revision, KV.prompts.version)
  }
  /** The worker prompt of `config`, with the execution environment `variables` (the floor's outside any Ticket). */
  compose(config: PromptConfig, variables = this.environment()): string {
    return composePrompt(config, environmentSection(config, variables))
  }
  /** Returns the team skills, by name, with their text. */
  skills(config: PromptConfig): [string, string][] {
    return Object.keys(config.skills).map(name => [name, composeSkill(config, name)])
  }
  current(): PromptVersion {
    const revision = this.versions.revision()
    return revision ? this.version(revision) : { revision: 0, previousRevision: null, savedAt: '', source: 'defaults', config: defaultPrompts() }
  }
  /** Reads a revision by number; revision 0 resolves to built-in defaults before the first save persists it. */
  version(revision: number): PromptVersion {
    const version = this.versions.get(revision) ?? (revision === 0 && this.versions.revision() === 0 ? this.current() : undefined)
    if (!version) throw new UserError('unknownPromptRevision', { revision: String(revision) })
    return version
  }
  /**
   * Parse a configuration: an override names a built-in part, holds text and keeps its template's placeholders, and records the
   * built-in text it was edited from: the saved override's unless it names one, else the current one. It goes once its text is
   * the built-in text again, and so does one of a part this version no longer has, which the saved version holds.
   */
  validate(value: unknown): PromptConfig {
    const { overrides, ...config } = PromptConfigSchema.parse(value)
    const saved = this.current().config.overrides ?? {}
    const kept = Object.entries(overrides ?? {}).flatMap(([name, override]) => {
      const part = builtInPart(name)
      if (!part && Object.hasOwn(saved, name)) return []
      if (!part) throw new UserError('unknownPromptPart', { part: name })
      if (!override.text.trim()) throw new UserError('promptPartEmpty', { part: name })
      const missing = (part.placeholders ?? []).filter(placeholder => !override.text.includes(placeholder))
      if (missing.length) throw new UserError('promptPlaceholders', { part: name, placeholders: missing.join(', ') })
      const base = override.base ?? (Object.hasOwn(saved, name) ? saved[name]!.base : undefined) ?? builtInBase(part.text)
      return override.text === part.text ? [] : [[name, { text: override.text, base }] as const]
    })
    const result: PromptConfig = { ...config, ...kept.length ? { overrides: Object.fromEntries(kept) } : {} }
    const limit = this.maxChars()
    if (JSON.stringify(result).length > limit) throw new UserError('promptTooLong', { limit: String(limit) })
    return result
  }
  /**
   * The overrides of `config` whose built-in part changed since the team edited it, by the `base` they were edited from, each
   * with the built-in text of that base when this installation kept it, and those of a part this version no longer has.
   */
  defaultChanged(config: PromptConfig): DefaultChange[] {
    return Object.entries(config.overrides ?? {}).flatMap(([part, { base }]): DefaultChange[] => {
      const now = builtInPart(part)
      if (!now) return [{ part, ...base === undefined ? {} : { base }, removed: true as const }]
      if (base === undefined || base === builtInBase(now.text)) return []
      const previous = this.store.get(KV.prompts.builtIn(base))
      return [{ part, base, ...previous === undefined ? {} : { previous } }]
    })
  }
  preview(value: unknown) {
    const config = this.validate(value)
    const environment = environmentSection(config, this.environment())
    return { worker: composePrompt(config, environment), parts: { worker: promptParts(config, environment) },
      skills: Object.fromEntries(this.skills(config)), scope: 'Team sections, skills, and overrides of built-in parts, which follow their built-in text until overridden. Workers additionally read their harness\'s own instructions and the repository\'s. Prompt text changes what the workers are told, not what the floor allows: tool permissions and the admission rules stay.' }
  }
  save(value: unknown, baseRevision: number, source: SettingsOrigin): PromptVersion {
    const config = this.validate(value)
    return this.store.atomic(() => {
      const previous = this.current()
      if (previous.revision !== baseRevision) throw new PromptConflict(`Prompt version changed to ${previous.revision}; compare the latest version before saving`)
      // Persist the built-in defaults as revision 0 before recording the first custom revision.
      if (previous.revision === 0 && !this.versions.get(0)) this.versions.keep(previous)
      // The built-in text each override was edited from, kept to show what an upgrade changed in it.
      for (const [part, { base }] of Object.entries(config.overrides ?? {})) {
        const text = builtInParts()[part as PartKey].text
        if (base === builtInBase(text) && this.store.get(KV.prompts.builtIn(base)) === undefined) this.store.set(KV.prompts.builtIn(base), text)
      }
      return this.versions.save(revision => ({ revision, previousRevision: previous.revision, savedAt: new Date().toISOString(), source, config }))
    })
  }
  history(offset = 0, limit = 20) {
    const current = this.current()
    const revisions = Array.from({ length: Math.min(limit, Math.max(0, current.revision + 1 - offset)) }, (_, i) => {
      const version = current.revision - offset - i === 0 && current.revision === 0 ? current : this.version(current.revision - offset - i)
      const { config, ...summary } = version
      const previous = version.previousRevision === null ? undefined : this.versions.get(version.previousRevision)?.config
      // Pre-team-section revisions are not comparable field-by-field.
      const legacy = version.legacy || (version.previousRevision !== null && this.versions.get(version.previousRevision)?.legacy)
      if (legacy) return { ...summary, changed: ['legacy'] }
      const entries = (value: PromptConfig) => ({ communication: value.communication, scope: value.scope, delivery: value.delivery,
        ...Object.fromEntries(Object.entries(value.skills).map(([name, text]) => ['skill/' + name, text])),
        // An override changes with its text or with the built-in text it was edited from.
        ...Object.fromEntries(Object.entries(value.overrides ?? {}).map(([part, override]) => [part, JSON.stringify(override)])) })
      const before = previous ? entries(previous) : {}
      const after = entries(config)
      const changed = previous ? [...new Set([...Object.keys(before), ...Object.keys(after)])].filter(name => (before as Record<string, string>)[name] !== (after as Record<string, string>)[name]) : []
      return { ...summary, changed }
    })
    return { revisions, next_offset: offset + revisions.length <= current.revision ? offset + revisions.length : null }
  }
}
