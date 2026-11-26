// `GET /`: the floor panel, server-rendered HTML with no build step, no framework and no script. It shows what needs the person
// first (`docs/upstream/000-philosophy.md`): the status line, needs-me, the problems, the running
// workers, the launches CONWIP holds back, the estate (idle capacity beside unaddressed Intents), then the recent events. It
// never writes; the person acts through `agency`.
// Every value reaches the page through `html`, which escapes it, so a Ticket title cannot become markup.
import type { NeedsMeItem } from '@factory-floor/floor'
import { floorEstate, type Estate, type EstateIntent } from '@factory-floor/floor/estate'
import type { OverviewView } from '@factory-floor/floor/views/overview'
import type { WebDeps, WebFloor, WorkerRow } from './floor.ts'
import { workerRows } from './floor.ts'
import type { HeldLaunch, StatusLine } from './status.ts'
import { overviewAnswer } from './api.ts'

type EventRow = ReturnType<WebFloor['store']['read']['recentEvents']>[number]
type Problem = OverviewView['problems'][number]

/** Markup that is already safe; only `html` makes one. */
class Html {
  constructor(readonly value: string) {}
  toString(): string { return this.value }
}

const ESCAPES: Record<string, string> = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }
/** Text as HTML text or a quoted attribute value. */
export const escapeHtml = (text: string): string => text.replace(/[&<>"']/g, char => ESCAPES[char]!)

function render(value: unknown): string {
  if (value instanceof Html) return value.value
  if (Array.isArray(value)) return value.map(render).join('')
  if (value === undefined || value === null || value === false) return ''
  return escapeHtml(String(value))
}

/** A template whose every interpolation is escaped, unless it is itself `Html` (or a list of it). */
export function html(strings: TemplateStringsArray, ...values: unknown[]): Html {
  let out = strings[0] ?? ''
  values.forEach((value, at) => { out += render(value) + (strings[at + 1] ?? '') })
  return new Html(out)
}

/** Everything the panel shows, read once per request. */
export interface PanelModel {
  status: StatusLine
  needsMe: NeedsMeItem[]
  problems: Problem[]
  workers: WorkerRow[]
  held: HeldLaunch[]
  events: EventRow[]
  /** The estate (`floorEstate`, as `agency status --estate` reads it), or why it could not be read. */
  estate: Estate | { error: string }
  /** How many open Intents the estate section lists. */
  estateIntents: number
  /** Ticket titles by id, for the rows that name a Ticket. */
  titles: Record<string, string>
  now: number
}

/**
 * Everything the panel shows, read now. The estate reads the intent directory, so the model is a promise; a failed read
 * leaves the rest of the page and says why in the estate section.
 */
export async function panelModel(deps: WebDeps, now = Date.now()): Promise<PanelModel> {
  const estate = await floorEstate(deps.floor).catch((error: unknown) => ({ error: error instanceof Error ? error.message : String(error) }))
  return { ...floorModel(deps, now), estate, estateIntents: deps.estateIntents }
}

function floorModel(deps: WebDeps, now: number): Omit<PanelModel, 'estate' | 'estateIntents'> {
  const { floor } = deps
  const answer = overviewAnswer(deps)
  const events = floor.store.read.recentEvents(deps.recentEvents)
  const titles: Record<string, string> = {}
  for (const id of new Set([...events.flatMap(event => event.ticket ? [event.ticket] : []), ...answer.status.conwip.held.flatMap(hold => hold.ticket ? [hold.ticket] : [])])) {
    const title = floor.store.tickets.get(id)?.title
    if (title !== undefined) titles[id] = title
  }
  return { status: answer.status, needsMe: answer.needsMe, problems: answer.overview.problems,
    workers: workerRows(deps), held: answer.status.conwip.held, events, titles, now }
}

/** How long ago `at` was, in the largest whole unit. */
export function age(at: string, now: number): string {
  const ms = now - Date.parse(at)
  if (!Number.isFinite(ms)) return at
  const seconds = Math.max(0, Math.round(ms / 1000))
  if (seconds < 60) return `${String(seconds)}s`
  if (seconds < 3600) return `${String(Math.floor(seconds / 60))}m`
  if (seconds < 86_400) return `${String(Math.floor(seconds / 3600))}h`
  return `${String(Math.floor(seconds / 86_400))}d`
}

const when = (at: string, now: number) => html`<time datetime="${at}" title="${at}">${age(at, now)} ago</time>`
const short = (id: string) => id.length > 14 ? `${id.slice(0, 14)}…` : id
const ticketRef = (id: string | undefined, titles: Record<string, string>) =>
  id ? html`<span class="ticket" title="${id}">${titles[id] ?? short(id)}</span>` : html`<span class="dim">—</span>`

const WHY: Record<string, string> = {
  waitsForPerson: 'the worker reported and waits for you',
  attention: 'it asks you a question',
  blocked: 'its terminal is blocked (a permission, a question or a login)',
  nudgesExhausted: 'idle nudges ran out without a report',
  wouldAccept: 'observe mode would have accepted this',
}

export function problemText(problem: Problem): string {
  switch (problem.kind) {
    case 'no-source': return 'No Source is running: nothing can reach the floor.'
    case 'no-allowed': return 'No sender is allowed on any Source: no request can become a Ticket.'
    case 'source-error': return `Source ${problem.source.title.en || problem.source.id}: ${problem.source.health.detail}`
    case 'executor-paused': return 'Processing is paused: Sources still record Triggers; evaluation, launches and replies wait.'
    case 'runtime-error': return `${problem.name}: ${problem.detail}`
    case 'eval-overdue': return `The Eval of "${problem.thread.title}" is past its deadline.`
    case 'eval-unavailable': return `No Eval could judge "${problem.thread.title}" in the last hour.`
    case 'outgoing': return `A reply on ${problem.outgoing.channel.source} keeps failing (${String(problem.outgoing.attempts)} attempts): ${problem.outgoing.error}`
  }
}

function statusChips(status: StatusLine) {
  const hc = status.hc
  const hcChip = !hc ? html`<span class="chip warn">no hc service</span>`
    : hc.connected ? html`<span class="chip ok">hc ${hc.version ?? ''} core ${short(hc.core ?? '')}</span>`
      : html`<span class="chip bad">hc not connected${hc.why ? html` (${hc.why})` : ''}</span>`
  const brain = status.brain
  const brainChip = brain ? html`<span class="chip ${brain.state === 'blocked' || brain.state === 'ended' || brain.status === 'blocked' ? 'warn' : 'ok'}">brain ${brain.worker} ${brain.status ?? brain.state}</span>`
    : html`<span class="chip dim">no brain: a person decides</span>`
  const { conwip } = status
  const wip = conwip.max === null ? `${String(conwip.used)} running` : `CONWIP ${String(conwip.used)}/${String(conwip.max)}`
  return html`<p class="status">
    <span class="chip ${status.stopping ? 'bad' : status.paused ? 'warn' : 'ok'}">${status.stopping ? 'stopping' : status.paused ? 'paused' : 'running'}</span>
    ${hcChip} ${brainChip}
    <span class="chip ${conwip.held.length ? 'warn' : 'ok'}">${wip}${conwip.held.length ? ` · ${String(conwip.held.length)} held` : ''}</span>
    <span class="chip ${status.needsMe ? 'bad' : 'ok'}">${status.needsMe ? `${String(status.needsMe)} need you` : 'nothing needs you'}</span>
  </p>`
}

function needsMeSection(model: PanelModel) {
  const rows = model.needsMe.map(item => item.kind === 'ticket'
    ? html`<li><strong>${item.title}</strong> <span class="dim" title="${item.id}">${short(item.id)}</span>
        <div>${item.why.map(why => WHY[why] ?? why).join('; ')}</div>
        ${item.question ? html`<blockquote>${item.question}</blockquote>` : ''}
        ${item.worker ? html`<div class="dim">worker <code>${item.worker}</code> · <code>agency attach ${item.worker}</code></div>` : ''}</li>`
    : html`<li><strong>${item.title ?? item.thread}</strong> <span class="dim">${when(item.at, model.now)}</span>
        <div>${WHY.wouldAccept}</div><div class="dim">thread <code>${item.thread}</code> · decision <code>${item.id}</code></div></li>`)
  return html`<section id="needs-me"><h2>Needs you <span class="count">${model.needsMe.length}</span></h2>
    ${rows.length ? html`<ul class="items">${rows}</ul>` : html`<p class="empty">Nothing needs you.</p>`}</section>`
}

function problemsSection(model: PanelModel) {
  if (!model.problems.length && !model.status.errors.length) return ''
  const listed = new Set(model.problems.flatMap(problem => problem.kind === 'runtime-error' ? [problem.name] : []))
  const errors = model.status.errors.filter(error => !listed.has(error.name))
  return html`<section id="problems"><h2>Problems <span class="count">${model.problems.length + errors.length}</span></h2><ul class="items">
    ${model.problems.map(problem => html`<li>${problemText(problem)}</li>`)}
    ${errors.map(error => html`<li>${error.name}: ${error.detail}</li>`)}</ul></section>`
}

function workersSection(model: PanelModel) {
  const rows = model.workers.map(row => html`<tr>
    <td><code>${row.worker}</code>${row.role === 'brain' ? html` <span class="chip dim">brain</span>` : ''}</td>
    <td class="state-${row.state}">${row.state}</td><td>${row.hc?.status ?? (row.hc ? row.hc.state : '—')}</td>
    <td>${row.recipe}</td><td>${row.title ?? (row.ticket ? short(row.ticket) : '—')}</td></tr>`)
  return html`<section id="workers"><h2>Workers <span class="count">${model.workers.length}</span></h2>
    ${rows.length ? html`<table><thead><tr><th>worker</th><th>state</th><th>hc</th><th>recipe</th><th>ticket</th></tr></thead><tbody>${rows}</tbody></table>`
      : html`<p class="empty">No worker runs.</p>`}</section>`
}

function heldSection(model: PanelModel) {
  if (!model.held.length) return ''
  return html`<section id="held"><h2>Held launches <span class="count">${model.held.length}</span></h2><ul class="items">
    ${model.held.map(hold => html`<li>${ticketRef(hold.ticket, model.titles)} <span class="dim">${hold.text}</span></li>`)}</ul></section>`
}

/** An Intent's state word with what `last` and `decision` add, as `agency status --estate` prints it. */
function intentState(row: EstateIntent, now: number) {
  if (row.state === 'ended' && row.last) return html`ended ${row.last.outcome} (${ticketRef(row.last.ticket, { [row.last.ticket]: row.last.title })})`
  return row.decision && row.state === row.decision.kind ? html`${row.state} ${when(row.decision.at, now)}` : row.state
}

/** Tom's R15: what compute is idle beside what intent no live Ticket works on. */
function estateSection(model: PanelModel) {
  const { estate } = model
  if ('error' in estate) {
    return html`<section id="estate"><h2>Estate</h2><p class="empty">The estate could not be read: ${estate.error}</p></section>`
  }
  const { floor, intents } = estate
  const idle = floor.idle === null ? 'no cap' : `${String(floor.idle)} idle`
  const capacity = floor.max === null ? `${String(floor.running)} in process, no floor cap reported` : `${String(floor.running)}/${String(floor.max)} in process, ${idle}`
  const recipes = estate.recipes.map(row => html`<tr><td><code>${row.recipe}</code></td><td>${row.harness}</td><td>${row.cap ?? '—'}</td>
    <td>${row.running}</td><td class="${row.idle === 0 ? 'state-blocked' : ''}">${row.idle ?? 'no cap'}</td><td class="dim">${row.limit ?? '—'}</td>
    <td class="dim">${row.use_when}</td></tr>`)
  const listed = intents.open.slice(0, model.estateIntents)
  const rest = intents.open.length - listed.length
  const rows = listed.map(row => html`<tr><td><code title="${row.path}">${row.slug}</code></td><td>${intentState(row, model.now)}</td>
    <td>${when(row.modified, model.now)}</td><td>${row.title ?? html`<span class="dim">—</span>`}</td></tr>`)
  const source = intents.source === 'on' ? 'the intent Source reads it' : 'the intent Source is off: read for this view only'
  return html`<section id="estate"><h2>Estate <span class="count">${idle} · ${intents.open.length} open ${intents.open.length === 1 ? 'Intent' : 'Intents'}</span></h2>
    <p>${estate.paused ? html`<span class="chip warn">paused: idle capacity waits for resume</span> ` : ''}Floor: ${capacity}.</p>
    ${recipes.length ? html`<table><thead><tr><th>recipe</th><th>harness</th><th>cap</th><th>running</th><th>idle</th><th>limit</th><th>use when</th></tr></thead><tbody>${recipes}</tbody></table>`
      : html`<p class="empty">No recipe is configured.</p>`}
    <p class="dim">Intents in <code>${intents.directory}</code> (${source}): ${intents.open.length} with no live Ticket, ${intents.worked} worked on${intents.skipped ? `, ${String(intents.skipped)} skipped` : ''}.</p>
    ${rows.length ? html`<table><thead><tr><th>intent</th><th>state</th><th>modified</th><th>title</th></tr></thead><tbody>${rows}</tbody></table>`
      : html`<p class="empty">No open Intent without a live Ticket.</p>`}
    ${rest > 0 ? html`<p class="dim">and ${rest} more: <code>agency status --estate</code></p>` : ''}</section>`
}

function eventsSection(model: PanelModel) {
  const rows = model.events.map(event => html`<tr><td class="dim">${event.seq}</td><td>${when(event.at, model.now)}</td>
    <td><code>${event.type}</code></td><td>${ticketRef(event.ticket, model.titles)}</td><td class="dim">${event.run ?? event.thread ?? ''}</td></tr>`)
  return html`<section id="events"><h2>Recent events</h2>
    ${rows.length ? html`<table><thead><tr><th>seq</th><th>when</th><th>type</th><th>ticket</th><th>thread or run</th></tr></thead><tbody>${rows}</tbody></table>`
      : html`<p class="empty">No events yet.</p>`}</section>`
}

const STYLE = `
:root { color-scheme: light dark; --fg: #1b1b1f; --dim: #6a6a75; --bg: #fbfbfc; --line: #e2e2e8; --ok: #1f7a3a; --warn: #9a6700; --bad: #b3261e; }
@media (prefers-color-scheme: dark) { :root { --fg: #e6e6ea; --dim: #9a9aa6; --bg: #141418; --line: #2c2c34; --ok: #6cc785; --warn: #e3b341; --bad: #f28b82; } }
* { box-sizing: border-box; }
body { margin: 0 auto; max-width: 70rem; padding: 1rem; font: 14px/1.45 system-ui, sans-serif; color: var(--fg); background: var(--bg); }
h1 { font-size: 1.1rem; margin: 0 0 .5rem; } h1 code { font-weight: normal; color: var(--dim); }
h2 { font-size: .95rem; margin: 1.4rem 0 .4rem; border-bottom: 1px solid var(--line); padding-bottom: .2rem; }
.count { color: var(--dim); font-weight: normal; }
.status { display: flex; flex-wrap: wrap; gap: .4rem; margin: 0; }
.chip { border: 1px solid var(--line); border-radius: 999px; padding: .05rem .55rem; white-space: nowrap; }
.chip.ok { color: var(--ok); } .chip.warn { color: var(--warn); } .chip.bad { color: var(--bad); font-weight: 600; } .dim, .chip.dim { color: var(--dim); }
ul.items { list-style: none; margin: 0; padding: 0; } ul.items li { padding: .45rem 0; border-bottom: 1px solid var(--line); }
blockquote { margin: .3rem 0; padding-left: .6rem; border-left: 3px solid var(--warn); white-space: pre-wrap; }
table { border-collapse: collapse; width: 100%; } th, td { text-align: left; padding: .25rem .5rem .25rem 0; border-bottom: 1px solid var(--line); vertical-align: top; }
th { color: var(--dim); font-weight: normal; } code { font: 12.5px ui-monospace, monospace; }
.state-blocked, .state-ended { color: var(--warn); } .empty { color: var(--dim); margin: .3rem 0; }
footer { margin-top: 2rem; color: var(--dim); font-size: 12px; }
`

/**
 * The whole page. `nonce` admits the one inline style under the response's CSP; `refreshSeconds` above zero reloads the page
 * on that period (a meta refresh, so the page needs no script).
 */
export function renderPanel(model: PanelModel, options: { nonce: string; refreshSeconds: number }): string {
  const { status } = model
  const title = `${status.needsMe ? `(${String(status.needsMe)}) ` : ''}agency floor`
  return `<!doctype html>\n${html`<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>${title}</title>${options.refreshSeconds > 0 ? html`<meta http-equiv="refresh" content="${options.refreshSeconds}">` : ''}
<style nonce="${options.nonce}">${new Html(STYLE)}</style></head><body>
<header><h1>agency floor <code>${status.floor.id}</code></h1>${statusChips(status)}</header>
<main>${needsMeSection(model)}${problemsSection(model)}${workersSection(model)}${heldSection(model)}${estateSection(model)}${eventsSection(model)}</main>
<footer>Read-only. Act with <code>agency</code> (<code>agency status</code>, <code>agency eval ls</code>, <code>agency ticket ls</code>).
JSON: <code>/api/floor/overview</code>, <code>/api/floor/workers</code>, <code>/api/floor/estate</code>, <code>/api/floor/views/needs-me</code>; events: <code>/api/floor/events</code>.
${status.floor.version}</footer>
</body></html>`.value}\n`
}

/** The page for the runtime now. */
export async function panelPage(deps: WebDeps, options: { nonce: string; refreshSeconds: number }): Promise<string> {
  return renderPanel(await panelModel(deps), options)
}

