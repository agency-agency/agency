import { lstat, mkdir, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { buildTemplateFiles, type ScaffoldKind } from './templates.ts'

const PACKAGE_NAME_RE = /^[a-z][a-z0-9-]*$/
const DEFAULT_SCOPE = '@agency'

export class ScaffoldError extends Error {
  readonly code: 'exists' | 'invalid-name'

  constructor(code: 'exists' | 'invalid-name', message: string) {
    super(message)
    this.code = code
    this.name = new.target.name
  }
}

export interface ScaffoldOptions {
  dir: string
  name: string
  scope?: string
  kind: ScaffoldKind
  description?: string
}

export interface ScaffoldResult {
  root: string
  created: string[]
}

async function pathExists(target: string): Promise<boolean> {
  try {
    await lstat(target)
    return true
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return false
    throw error
  }
}

export async function scaffoldPlugin(options: ScaffoldOptions): Promise<ScaffoldResult> {
  if (!PACKAGE_NAME_RE.test(options.name)) {
    throw new ScaffoldError(
      'invalid-name',
      `Invalid package name "${options.name}": must match ${PACKAGE_NAME_RE.source}`,
    )
  }

  const scope = options.scope ?? DEFAULT_SCOPE
  const npmName = `${scope}/${options.name}`
  const root = join(options.dir, options.name)

  if (await pathExists(root)) {
    throw new ScaffoldError('exists', `Target directory already exists: ${root}`)
  }

  const description = options.description ?? (
    options.kind === 'bundle'
      ? `${npmName} Cordis bundle.`
      : `${npmName} Cordis ${options.kind} plugin.`
  )

  const files = buildTemplateFiles({
    name: options.name,
    scope,
    npmName,
    kind: options.kind,
    description,
  })

  await mkdir(root, { recursive: true })
  const created: string[] = []
  for (const file of files) {
    const absPath = join(root, file.path)
    await mkdir(dirname(absPath), { recursive: true })
    await writeFile(absPath, file.content, 'utf8')
    created.push(file.path)
  }

  return { root, created }
}
