// Browser modules: src/browser/*.ts compiled with the TypeScript compiler (transpileModule, ES2022 modules)
// on first request and cached. No bundler: relative `./x.ts` imports become `./x.js`. Browser code imports
// only types from '@cordis-accounts/contracts'; they are erased, so no value from it reaches the page.
import { readFileSync, readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
export const browserDir: string = fileURLToPath(new URL('./browser/', import.meta.url));
export const publicDir: string = fileURLToPath(new URL('../public/', import.meta.url));

/** Names of the browser modules (without extension) that exist in src/browser. */
export function browserModuleNames(): string[] {
  return readdirSync(browserDir)
    .filter((f) => f.endsWith('.ts') && !f.endsWith('.d.ts'))
    .map((f) => f.slice(0, -3))
    .sort();
}

type TS = typeof import('typescript');
let tsPromise: Promise<TS> | null = null;
function loadTs(): Promise<TS> {
  tsPromise ??= import('typescript').then((m) => ((m as { default?: TS }).default ?? m) as TS);
  return tsPromise;
}

const cache = new Map<string, string>();

/** Compile one browser module to JavaScript, or null if there is no such module. */
export async function compileBrowserModule(name: string): Promise<string | null> {
  if (!/^[a-z][a-z0-9-]*$/.test(name)) return null;
  const hit = cache.get(name);
  if (hit !== undefined) return hit;
  if (!browserModuleNames().includes(name)) return null;
  const source = readFileSync(new URL(`./browser/${name}.ts`, import.meta.url), 'utf8');
  const ts = await loadTs();
  const out = ts.transpileModule(source, {
    fileName: `${name}.ts`,
    compilerOptions: {
      target: ts.ScriptTarget.ES2022,
      module: ts.ModuleKind.ES2022,
      verbatimModuleSyntax: true,
      rewriteRelativeImportExtensions: true,
      sourceMap: false,
      removeComments: false,
    },
    reportDiagnostics: false,
  }).outputText;
  // The compiler drops a leading comment attached to an erased `import type`; keep the file header (the MPL
  // notice on the donor-derived modules listed in NOTICES.md must travel with the served code).
  const header = /^(?:\s*(?:\/\*[\s\S]*?\*\/|\/\/[^\n]*))+\n/.exec(source)?.[0] ?? '';
  const withHeader = header && !out.startsWith(header.trimStart()) ? header.trimStart() + out : out;
  cache.set(name, withHeader);
  return withHeader;
}
