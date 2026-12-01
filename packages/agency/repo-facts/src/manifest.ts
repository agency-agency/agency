// Donors: deepseek-ai/deepseek-harness@841f76d3 apps/plugin-market-generator/src/packages.ts (`readManifest`: the package.json fields the generator reads, and the `dsh.bundle` key) and packages/boot/plugin-manager/src/index.ts (`INSPECT_FIELDS`: name, version, description and the bundle key); Orca's `orca-plugin.json` (`cover` with `path` and `alt`; `screenshots` with `path`, `alt`, and optional `caption` and `theme` of `light` or `dark`); VS Code's `categories` and npm's `bugs` and `license`.
// Changed: nothing reads `package.json` from bytes for the store; this keeps only members of the right type and leaves a path as the manifest wrote it, for the index script to turn into an address at the listed commit.
import { RepoFactsError } from './error.ts'

export interface ScriptFacts {
  readonly preinstall?: string
  readonly install?: string
  readonly postinstall?: string
  readonly prepare?: string
}

export interface ImageFact {
  /** The path in the repository, as the manifest wrote it. */
  readonly path: string
  readonly alt: string
}

export interface ScreenshotFact extends ImageFact {
  readonly caption?: string
  readonly theme?: 'light' | 'dark'
}

export interface ManifestFacts {
  readonly name?: string
  readonly version?: string
  readonly description?: string
  /** `agency.bundle` is present. */
  readonly agencyBundle: boolean
  /** `dsh.bundle` is present. */
  readonly dshBundle: boolean
  readonly engines: Readonly<Record<string, string>>
  /** `peerDependencies`. */
  readonly peers: Readonly<Record<string, string>>
  readonly dependencies: Readonly<Record<string, string>>
  /** The scripts pnpm may run for an install: `preinstall`, `install` and `postinstall` of dependencies, `prepare` of a Git package. */
  readonly scripts: ScriptFacts
  readonly license?: string
  /** The `repository` member: the text, or its `url`. */
  readonly repository?: string
  /** The `author` member: the text, or its `name`. */
  readonly author?: string
  /** `categories`. */
  readonly categories: readonly string[]
  /** `bugs`: the text, or its `url`. */
  readonly bugs?: string
  /** `agency.cover`. */
  readonly cover?: ImageFact
  /** `agency.screenshots`. */
  readonly screenshots: readonly ScreenshotFact[]
}

type Json = Record<string, unknown>

const isObject = (value: unknown): value is Json => typeof value === 'object' && value !== null && !Array.isArray(value)
const text = (value: unknown): string | undefined => typeof value === 'string' ? value : undefined
const textOrMember = (value: unknown, member: string): string | undefined => text(value) ?? (isObject(value) ? text(value[member]) : undefined)

function strings(value: unknown): Record<string, string> {
  return isObject(value) ? Object.fromEntries(Object.entries(value).filter((entry): entry is [string, string] => typeof entry[1] === 'string')) : {}
}

function image(value: unknown): ImageFact | undefined {
  if (!isObject(value)) return undefined
  const path = text(value.path)
  const alt = text(value.alt)
  return path === undefined || alt === undefined ? undefined : { path, alt }
}

function screenshot(value: unknown): ScreenshotFact | undefined {
  const base = image(value)
  if (base === undefined || !isObject(value)) return undefined
  const caption = text(value.caption)
  const theme = value.theme === 'light' || value.theme === 'dark' ? value.theme : undefined
  return { ...base, ...caption === undefined ? {} : { caption }, ...theme === undefined ? {} : { theme } }
}

/**
 * Read the facts of a package.json.
 * @param bytes - the file as read at a commit.
 * @returns the facts; a member of the wrong type is left out.
 * @throws {RepoFactsError} `invalid-manifest` when the bytes are not a JSON object.
 */
export function manifestFacts(bytes: Uint8Array): ManifestFacts {
  let parsed: unknown
  try {
    parsed = JSON.parse(new TextDecoder().decode(bytes))
  } catch (error) {
    throw new RepoFactsError('invalid-manifest', `package.json is not JSON: ${(error as Error).message}`, { cause: error })
  }
  if (!isObject(parsed)) throw new RepoFactsError('invalid-manifest', 'package.json is not an object')
  const scripts = strings(parsed.scripts)
  const agency = isObject(parsed.agency) ? parsed.agency : {}
  const present = (member: unknown) => isObject(member) && isObject(member.bundle)
  const optional = <K extends string>(key: K, value: string | undefined) => value === undefined ? {} : { [key]: value } as Record<K, string>
  const cover = image(agency.cover)
  return {
    ...optional('name', text(parsed.name)),
    ...optional('version', text(parsed.version)),
    ...optional('description', text(parsed.description)),
    agencyBundle: present(parsed.agency),
    dshBundle: present(parsed.dsh),
    engines: strings(parsed.engines),
    peers: strings(parsed.peerDependencies),
    dependencies: strings(parsed.dependencies),
    scripts: {
      ...optional('preinstall', scripts.preinstall), ...optional('install', scripts.install),
      ...optional('postinstall', scripts.postinstall), ...optional('prepare', scripts.prepare),
    },
    ...optional('license', textOrMember(parsed.license, 'type')),
    ...optional('repository', textOrMember(parsed.repository, 'url')),
    ...optional('author', textOrMember(parsed.author, 'name')),
    categories: Array.isArray(parsed.categories) ? parsed.categories.filter((category): category is string => typeof category === 'string') : [],
    ...optional('bugs', textOrMember(parsed.bugs, 'url')),
    ...cover === undefined ? {} : { cover },
    screenshots: Array.isArray(agency.screenshots) ? agency.screenshots.flatMap((item) => screenshot(item) ?? []) : [],
  }
}
