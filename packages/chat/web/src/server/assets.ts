// The client bundle: build.mjs writes hashed files and manifest.json into dist/client; the page names the hashed entry
// files from the manifest, and GET /chat/_/<name> serves a flat file name from that directory and nothing else.
import { createReadStream, existsSync, readFileSync, statSync } from 'node:fs'
import type { ServerResponse } from 'node:http'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

export const DEFAULT_ASSETS_DIR = fileURLToPath(new URL('../../dist/client/', import.meta.url))

/** What build.mjs writes as dist/client/manifest.json. */
export interface ClientManifest {
  js: string
  css: string
  /** The index page's script (C13); absent in a client built before it. */
  index?: string
  builtAt?: string
}

const TYPES: Record<string, string> = {
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.map': 'application/json; charset=utf-8',
  '.wasm': 'application/wasm',
}

/** A served asset name: one flat segment of safe characters, no dot-dot, a known extension. */
const NAME = /^[A-Za-z0-9][A-Za-z0-9_-]*(?:\.[A-Za-z0-9_-]+)*$/
const HASHED = /-[A-Za-z0-9]{8,}\.[a-z]+$/

export function assetType(name: string): string | undefined {
  const dot = name.lastIndexOf('.')
  return dot === -1 ? undefined : TYPES[name.slice(dot)]
}

export function isServableName(name: string): boolean {
  return NAME.test(name) && !name.includes('..') && assetType(name) !== undefined
}

let cached: { dir: string; mtimeMs: number; manifest: ClientManifest } | undefined

/** The manifest, re-read when its mtime changes; undefined when the client has not been built. */
export function readManifest(dir: string): ClientManifest | undefined {
  const file = join(dir, 'manifest.json')
  try {
    const { mtimeMs } = statSync(file)
    if (cached && cached.dir === dir && cached.mtimeMs === mtimeMs) return cached.manifest
    const parsed = JSON.parse(readFileSync(file, 'utf8')) as Partial<ClientManifest>
    if (typeof parsed.js !== 'string' || typeof parsed.css !== 'string') return undefined
    if (!isServableName(parsed.js) || !isServableName(parsed.css)) return undefined
    const index = typeof parsed.index === 'string' && isServableName(parsed.index) ? parsed.index : undefined
    const manifest: ClientManifest = {
      js: parsed.js,
      css: parsed.css,
      ...(index ? { index } : {}),
      ...(parsed.builtAt ? { builtAt: parsed.builtAt } : {}),
    }
    cached = { dir, mtimeMs, manifest }
    return manifest
  } catch {
    return undefined
  }
}

/** Serves one asset, or answers false so the caller sends 404. `name` is the decoded path segment. */
export function serveAsset(dir: string, name: string, res: ServerResponse): boolean {
  if (!isServableName(name)) return false
  const file = join(dir, name)
  if (!existsSync(file)) return false
  const stat = statSync(file)
  if (!stat.isFile()) return false
  res.writeHead(200, {
    'content-type': assetType(name)!,
    'content-length': String(stat.size),
    'cache-control': HASHED.test(name) ? 'public, max-age=31536000, immutable' : 'no-cache',
    'x-content-type-options': 'nosniff',
  })
  createReadStream(file).on('error', () => res.destroy()).pipe(res)
  return true
}
