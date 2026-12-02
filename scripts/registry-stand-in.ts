// Donors: scripts/store-publish.spec.ts (this repository: an http server on loopback standing in for a service, from packages/agency/repo-facts/tests/support.ts `serve`) and apps/plugin-market-generator/tests (an npm registry document with `versions`, `time` and `dist`, and a tarball whose bytes its integrity covers).
// Changed: new. The registry is a stand-in on loopback serving GET /<name> (the packument) and the tarballs it names; tarballs are made with tar(1) from a folder and their integrity is the sha512 of their bytes. Nothing here uses the network.
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { scratch, serve } from '../packages/agency/repo-facts/tests/support.ts'

export const NAME = '@agency-agency/widget'
export const REPOSITORY = 'https://github.com/agency-agency/widget'
export const COMMIT = 'a'.repeat(40)
const bundle = { patch: './cordis.patch.yml' }

/** A package.json of a registry package that qualifies, with `extra` laid over it. */
export const manifest = (extra: object = {}, name = NAME, version = '1.0.0') => ({ name, version, main: 'index.js', agency: { bundle }, peerDependencies: { '@deepseek-ai/cordis': '*' }, ...extra })

/** A tarball of `files` below `package/`, and its integrity as the registry writes it. */
export function pack(files: Record<string, string>): { bytes: Buffer; integrity: string } {
  const folder = scratch()
  for (const [path, contents] of Object.entries(files)) {
    mkdirSync(join(folder, 'package', path, '..'), { recursive: true })
    writeFileSync(join(folder, 'package', path), contents)
  }
  const file = join(scratch(), 'package.tgz')
  execFileSync('tar', ['-czf', file, '-C', folder, 'package'])
  const bytes = readFileSync(file)
  return { bytes, integrity: `sha512-${createHash('sha512').update(bytes).digest('base64')}` }
}

export interface Release {
  /** The package.json the registry's document carries for the version. */
  readonly manifest?: object
  /** What the tarball holds; its package.json is the manifest unless a file says otherwise. */
  readonly files?: Record<string, string>
  /** The integrity the document claims, when it is not the tarball's. */
  readonly integrity?: string
  readonly published?: string | null
  readonly tarballStatus?: number
}

export interface Registry { readonly url: string; readonly requests: string[]; mode: { packument?: number } }

/** An npm registry as a stand-in: `GET /@scope%2fname` answers the document, `GET /tarballs/<n>.tgz` the bytes; a name it does not hold is a 404. */
export async function registry(packages: Record<string, Record<string, Release>>): Promise<Registry> {
  const requests: string[] = []
  const mode: Registry['mode'] = {}
  const tarballs = new Map<string, Buffer | number>()
  let count = 0
  const documents = new Map<string, unknown>()
  let base = ''
  const served = await serve((request, response) => {
    const path = new URL(request.url ?? '/', 'http://x').pathname
    requests.push(path)
    const send = (status: number, body: Buffer | string, type = 'application/json'): void => { response.writeHead(status, { 'content-type': type }); response.end(body) }
    if (path.startsWith('/tarballs/')) { const bytes = tarballs.get(path); if (bytes === undefined) send(404, '{}'); else if (typeof bytes === 'number') send(bytes, '{}'); else send(200, bytes, 'application/octet-stream'); return }
    if (mode.packument !== undefined) { send(mode.packument, '{"error":"unavailable"}'); return }
    const document = documents.get(decodeURIComponent(path.slice(1)))
    if (document === undefined) send(404, '{"error":"Not found"}')
    else send(200, JSON.stringify(document))
  })
  base = served.url
  for (const [name, releases] of Object.entries(packages)) {
    const versions: Record<string, unknown> = {}
    const time: Record<string, string> = { created: '2026-01-01T00:00:00.000Z' }
    for (const [version, release] of Object.entries(releases)) {
      const written = release.manifest ?? manifest({}, name, version)
      const made = pack({ 'package.json': JSON.stringify(written), 'index.js': 'export {}\n', ...release.files })
      const tarball = `/tarballs/${String(count++)}.tgz`
      tarballs.set(tarball, release.tarballStatus ?? made.bytes)
      versions[version] = { ...written, dist: { tarball: `${base}${tarball}`, shasum: createHash('sha1').update(made.bytes).digest('hex'), integrity: release.integrity ?? made.integrity } }
      if (release.published !== null) time[version] = release.published ?? '2026-02-01T00:00:00.000Z'
    }
    documents.set(name, { name, 'dist-tags': { latest: Object.keys(releases).at(-1) }, versions, time })
  }
  return { url: base, requests, mode }
}

