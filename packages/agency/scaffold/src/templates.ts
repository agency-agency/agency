export type ScaffoldKind = 'service' | 'function' | 'bundle'

export interface TemplateContext {
  name: string
  scope: string
  npmName: string
  kind: ScaffoldKind
  description: string
}

export interface TemplateFile {
  path: string
  content: string
}

const RESERVED_IDENTIFIERS = new Set([
  'break', 'case', 'catch', 'class', 'const', 'continue', 'debugger', 'default', 'delete', 'do',
  'else', 'enum', 'export', 'extends', 'false', 'finally', 'for', 'function', 'if', 'import',
  'in', 'instanceof', 'new', 'null', 'return', 'super', 'switch', 'this', 'throw', 'true',
  'try', 'typeof', 'var', 'void', 'while', 'with', 'yield', 'let', 'static', 'implements',
  'interface', 'package', 'private', 'protected', 'public', 'await',
])

function toCamelCase(name: string): string {
  const camel = name
    .replace(/-+([a-z0-9])/g, (_, ch: string) => ch.toUpperCase())
    .replace(/-+$/g, '')
  return RESERVED_IDENTIFIERS.has(camel) ? `${camel}Service` : camel
}

function toClassName(name: string): string {
  const camel = toCamelCase(name)
  const pascal = `${camel.charAt(0).toUpperCase()}${camel.slice(1)}`
  return pascal.endsWith('Service') ? pascal : `${pascal}Service`
}

function pluginPackageJson(ctx: TemplateContext): string {
  return `${JSON.stringify({
    name: ctx.npmName,
    version: '0.1.0',
    private: true,
    description: ctx.description,
    license: 'MIT',
    type: 'module',
    exports: {
      '.': './src/index.ts',
    },
    scripts: {
      test: 'vitest run',
      typecheck: 'tsc -p tsconfig.json',
    },
    dependencies: {
      '@deepseek-ai/cordis': 'catalog:',
      '@deepseek-ai/schemastery': 'catalog:',
    },
    devDependencies: {
      '@types/node': 'catalog:',
      typescript: 'catalog:',
      vitest: 'catalog:',
    },
  }, null, 2)}\n`
}

function bundlePackageJson(ctx: TemplateContext): string {
  return `${JSON.stringify({
    name: ctx.npmName,
    version: '0.1.0',
    private: true,
    description: ctx.description,
    license: 'MIT',
    type: 'module',
    agency: {
      manifestVersion: 1,
      bundle: {
        patch: './cordis.patch.yml',
        required: [],
      },
    },
    files: [
      'cordis.patch.yml',
    ],
    exports: {
      './package.json': './package.json',
      './cordis.patch.yml': './cordis.patch.yml',
    },
  }, null, 2)}\n`
}

function tsconfigJson(): string {
  return '{ "extends": "../../../tsconfig.base.json", "include": ["src", "test", "scripts", "vitest.config.ts"] }\n'
}

function vitestConfigTs(): string {
  return `import { defineConfig } from 'vitest/config'

export default defineConfig({
  test: {
    include: ['test/**/*.spec.ts'],
    exclude: ['**/node_modules/**', '**/*.rt.spec.ts'],
    pool: 'forks',
    maxWorkers: 2,
  },
})
`
}

function serviceIndexTs(name: string): string {
  const serviceKey = toCamelCase(name)
  const className = toClassName(name)
  return `import { type Context, Service } from '@deepseek-ai/cordis'
import Schema from '@deepseek-ai/schemastery'

declare module '@deepseek-ai/cordis' {
  interface Context {
    ${serviceKey}: ${className}
  }
}

interface Config {}

const config: Schema<Config> = Schema.object({})

export default class ${className} extends Service {
  static Config = config

  constructor(ctx: Context, config: Config) {
    super(ctx, '${serviceKey}')
    void config
  }
}
`
}

function functionIndexTs(name: string): string {
  return `import type { Context } from '@deepseek-ai/cordis'
import Schema from '@deepseek-ai/schemastery'

export const name = '${name}'
export const inject: string[] = []

export interface Config {}

export const Config: Schema<Config> = Schema.object({})

export function apply(ctx: Context, config: Config): void {
  void ctx
  void config
}
`
}

function serviceTestTs(name: string): string {
  const serviceKey = toCamelCase(name)
  const className = toClassName(name)
  return `import { Context } from '@deepseek-ai/cordis'
import { expect, it } from 'vitest'
import ${className} from '../src/index.ts'

it('provides ${serviceKey} on Context and disposes cleanly', async () => {
  const ctx = new Context()
  const fiber = ctx.plugin(${className}, {})
  await fiber
  expect(ctx.get('${serviceKey}')).toBeInstanceOf(${className})
  await fiber.dispose()
  expect(ctx.get('${serviceKey}')).toBeUndefined()
})
`
}

function functionTestTs(name: string): string {
  return `import { Context } from '@deepseek-ai/cordis'
import { expect, it } from 'vitest'
import * as plugin from '../src/index.ts'

it('loads and disposes cleanly', async () => {
  const ctx = new Context()
  const fiber = ctx.plugin(plugin, {})
  await fiber
  expect(plugin.name).toBe('${name}')
  await fiber.dispose()
})
`
}

function bundlePatchYml(ctx: TemplateContext): string {
  return `# ${ctx.npmName}: Cordis patch layer.\n[]\n`
}

export function buildTemplateFiles(ctx: TemplateContext): TemplateFile[] {
  if (ctx.kind === 'bundle') {
    return [
      { path: 'package.json', content: bundlePackageJson(ctx) },
      { path: 'cordis.patch.yml', content: bundlePatchYml(ctx) },
    ]
  }

  return [
    { path: 'package.json', content: pluginPackageJson(ctx) },
    { path: 'tsconfig.json', content: tsconfigJson() },
    { path: 'vitest.config.ts', content: vitestConfigTs() },
    {
      path: 'src/index.ts',
      content: ctx.kind === 'service' ? serviceIndexTs(ctx.name) : functionIndexTs(ctx.name),
    },
    {
      path: `test/${ctx.name}.spec.ts`,
      content: ctx.kind === 'service' ? serviceTestTs(ctx.name) : functionTestTs(ctx.name),
    },
  ]
}
