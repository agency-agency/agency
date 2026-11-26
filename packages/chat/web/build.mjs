// Bundles the page client into dist/client (plan P3 C8): esbuild 0.28.2, ESM with code splitting so Words is its own
// chunk, hashed names, and manifest.json naming the two entry files the page links. M2a's build.mjs is the recipe:
// Words' Wasm travels as base64 inside its JS module and compiles under the page's 'wasm-unsafe-eval'.
//   node build.mjs            (pnpm --filter @factory-floor/chat-web run build)
import { build } from 'esbuild'
import { mkdir, rm, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = path.dirname(fileURLToPath(import.meta.url))
export const OUT = path.join(ROOT, 'dist', 'client')

export async function buildClient({ outDir = OUT, minify = true, quiet = false } = {}) {
  await rm(outDir, { recursive: true, force: true })
  await mkdir(outDir, { recursive: true })
  const result = await build({
    absWorkingDir: ROOT,
    entryPoints: { main: 'client/main.ts', index: 'client/index.ts', chat: 'client/chat.css' },
    bundle: true,
    format: 'esm',
    splitting: true,
    platform: 'browser',
    target: 'es2022',
    minify,
    sourcemap: 'linked',
    outdir: outDir,
    entryNames: '[name]-[hash]',
    chunkNames: '[name]-[hash]',
    assetNames: '[name]-[hash]',
    metafile: true,
    logLevel: quiet ? 'error' : 'warning',
    define: { 'process.env.NODE_ENV': '"production"' },
  })
  const outputs = Object.entries(result.metafile.outputs)
  const entry = (name) => {
    const hit = outputs.find(([, o]) => o.entryPoint === `client/${name}`)
    if (!hit) throw new Error(`build: no output for client/${name}`)
    return path.basename(hit[0])
  }
  const manifest = { js: entry('main.ts'), css: entry('chat.css'), index: entry('index.ts'), builtAt: new Date().toISOString() }
  await writeFile(path.join(outDir, 'manifest.json'), JSON.stringify(manifest, null, 2) + '\n')
  const sizes = Object.fromEntries(outputs.filter(([f]) => !f.endsWith('.map')).map(([f, o]) => [path.basename(f), o.bytes]))
  return { manifest, sizes }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const { manifest, sizes } = await buildClient()
  console.log(JSON.stringify({ outDir: path.relative(process.cwd(), OUT) || '.', manifest, sizes }, null, 2))
}
