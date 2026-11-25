// The two HTML documents: the worker page (a shell the client fills) and the index (plain server-rendered links).
// Neither holds inline script or style, so the CSP of plan P3 §3.3 applies as written.
import type { WorkerCard } from '@factory-floor/chat-model/api'
import type { ClientManifest } from './assets.ts'

export function escapeHtml(s: string): string {
  return s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!)
}

function head(title: string, base: string, manifest: ClientManifest | undefined, script: boolean): string {
  return [
    '<!doctype html>',
    '<html lang="en">',
    '<head>',
    '<meta charset="utf-8">',
    '<meta name="viewport" content="width=device-width, initial-scale=1">',
    '<meta name="referrer" content="no-referrer">',
    `<title>${escapeHtml(title)}</title>`,
    manifest ? `<link rel="stylesheet" href="${escapeHtml(`${base}/_/${manifest.css}`)}">` : '',
    manifest && script ? `<script type="module" src="${escapeHtml(`${base}/_/${manifest.js}`)}"></script>` : '',
    '</head>',
  ].filter((l) => l !== '').join('\n')
}

const NOT_BUILT =
  '<p class="notice">The chat client is not built. Run <code>pnpm --filter @factory-floor/chat-web run build</code>.</p>'

/** GET /chat/<worker>: the client reads `data-base` and `data-worker` and does the rest. */
export function workerPage(worker: WorkerCard, base: string, manifest: ClientManifest | undefined): string {
  return [
    head(`${worker.worker} · chat`, base, manifest, true),
    '<body>',
    `<main id="chat" data-base="${escapeHtml(base)}" data-worker="${escapeHtml(worker.worker)}">`,
    `<p class="header">${escapeHtml(worker.worker)} · loading</p>`,
    manifest ? '<noscript>This page needs JavaScript.</noscript>' : NOT_BUILT,
    '</main>',
    '</body>',
    '</html>',
    '',
  ].join('\n')
}

export function workerHref(base: string, worker: WorkerCard): string {
  return `${base}/${encodeURIComponent(worker.worker)}`
}

/** One plain line per worker: its status and turn, as words. */
export function workerLine(w: WorkerCard): string {
  const bits: string[] = [w.status + (w.status === 'blocked' && w.blockedKind ? ` (${w.blockedKind})` : '')]
  if (w.harness) bits.push(w.harness)
  bits.push(`turn ${w.turn}`)
  if (w.unseen) bits.push('unseen')
  if (!w.bound) bits.push('no transcript')
  if (w.title) bits.push(w.title)
  return bits.join(' · ')
}

/** GET /chat/: the workers with their status, as plain links. */
export function indexPage(workers: readonly WorkerCard[], base: string, manifest: ClientManifest | undefined): string {
  const items = workers.length === 0
    ? '<li>No workers.</li>'
    : workers.map((w) =>
      `<li data-status="${escapeHtml(w.status)}"><a href="${escapeHtml(workerHref(base, w))}">${escapeHtml(w.worker)}</a> ${escapeHtml(workerLine(w))}</li>`,
    ).join('\n')
  return [
    head('chat · workers', base, manifest, false),
    '<body>',
    '<main id="chat-index">',
    '<h1>Workers</h1>',
    `<ul class="workers">\n${items}\n</ul>`,
    '</main>',
    '</body>',
    '</html>',
    '',
  ].join('\n')
}

export function notFoundPage(base: string, what: string): string {
  return [
    head('chat · not found', base, undefined, false),
    '<body>',
    `<main id="chat-missing"><p>${escapeHtml(what)}</p><p><a href="${escapeHtml(`${base}/`)}">All workers</a></p></main>`,
    '</body>',
    '</html>',
    '',
  ].join('\n')
}
