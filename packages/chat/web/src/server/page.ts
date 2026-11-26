// The two HTML documents: the worker page (a shell the client fills) and the index (server-rendered links in the
// index order, which client/index.ts then keeps live). Neither holds inline script or style, so the CSP of plan P3 §3.3
// applies as written.
import type { WorkerCard } from '@factory-floor/chat-model/api'
import { attentionCount, indexLine, orderWorkers } from '../client/index-page.ts'
import type { ClientManifest } from './assets.ts'

export function escapeHtml(s: string): string {
  return s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!)
}

function head(title: string, base: string, manifest: ClientManifest | undefined, script: string | undefined): string {
  return [
    '<!doctype html>',
    '<html lang="en">',
    '<head>',
    '<meta charset="utf-8">',
    '<meta name="viewport" content="width=device-width, initial-scale=1">',
    '<meta name="referrer" content="no-referrer">',
    `<title>${escapeHtml(title)}</title>`,
    manifest ? `<link rel="stylesheet" href="${escapeHtml(`${base}/_/${manifest.css}`)}">` : '',
    manifest && script ? `<script type="module" src="${escapeHtml(`${base}/_/${script}`)}"></script>` : '',
    '</head>',
  ].filter((l) => l !== '').join('\n')
}

const NOT_BUILT =
  '<p class="notice">The chat client is not built. Run <code>pnpm --filter @factory-floor/chat-web run build</code>.</p>'

/** GET /chat/<worker>: the client reads `data-base` and `data-worker` and does the rest. */
export function workerPage(worker: WorkerCard, base: string, manifest: ClientManifest | undefined): string {
  return [
    head(`${worker.worker} · chat`, base, manifest, manifest?.js),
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

/** One plain line per worker: its status and turn, as words (the index page's words). */
export const workerLine = indexLine

/** One index row; client/index.ts draws the same shape. */
export function indexItem(w: WorkerCard, base: string): string {
  return `<li data-status="${escapeHtml(w.status)}"${w.unseen ? ' data-unseen="true"' : ''}><a href="${escapeHtml(workerHref(base, w))}">${escapeHtml(w.worker)}</a> <span class="line">${escapeHtml(workerLine(w))}</span></li>`
}

/** GET /chat/: the workers in the index order (blocked, done unseen, working, idle), as plain links. */
export function indexPage(workers: readonly WorkerCard[], base: string, manifest: ClientManifest | undefined): string {
  const ordered = orderWorkers(workers)
  const items = ordered.length === 0 ? '<li class="none">No workers.</li>' : ordered.map((w) => indexItem(w, base)).join('\n')
  const count = attentionCount(ordered)
  return [
    head(`${count > 0 ? `(${count}) ` : ''}chat · workers`, base, manifest, manifest?.index),
    '<body>',
    `<main id="chat-index" data-base="${escapeHtml(base)}">`,
    '<h1>Workers</h1>',
    '<p class="connection"></p>',
    `<ul class="workers">\n${items}\n</ul>`,
    '</main>',
    '</body>',
    '</html>',
    '',
  ].join('\n')
}

export function notFoundPage(base: string, what: string): string {
  return [
    head('chat · not found', base, undefined, undefined),
    '<body>',
    `<main id="chat-missing"><p>${escapeHtml(what)}</p><p><a href="${escapeHtml(`${base}/`)}">All workers</a></p></main>`,
    '</body>',
    '</html>',
    '',
  ].join('\n')
}
