// Small DOM helpers. Every piece of server data enters the page through textContent, never innerHTML.

export interface PageEnv {
  document: Document;
  fetch: (input: string, init?: RequestInit) => Promise<Response>;
  location: { pathname: string; search: string; hash: string };
  navigate(url: string): void;
}

type Child = Node | string | null | undefined | false;

export function h<K extends keyof HTMLElementTagNameMap>(
  doc: Document,
  tag: K,
  attrs: Record<string, string | boolean | undefined> = {},
  ...children: Child[]
): HTMLElementTagNameMap[K] {
  const el = doc.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v === undefined || v === false) continue;
    el.setAttribute(k, v === true ? '' : v);
  }
  for (const c of children) {
    if (c === null || c === undefined || c === false) continue;
    el.append(typeof c === 'string' ? doc.createTextNode(c) : c);
  }
  return el;
}

export function clear(el: Element): void {
  while (el.firstChild) el.removeChild(el.firstChild);
}

export function byId<T extends HTMLElement = HTMLElement>(doc: Document, id: string): T {
  const el = doc.getElementById(id);
  if (!el) throw new Error(`page is missing #${id}`);
  return el as T;
}

const EMAILISH = /[^\s@<>()]+@[^\s@<>()]+/g;

/** Server error messages are shown to the person; never let an email-shaped string through. */
export function redactEmails(s: string): string {
  return s.replace(EMAILISH, '[email hidden]');
}

export function formatDate(iso: string | undefined | null): string {
  if (!iso) return 'unknown';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return 'unknown';
  return d.toISOString().replace('T', ' ').replace(/:\d\d(\.\d+)?Z$/, ' UTC');
}

/** Last four characters of an opaque id, for "same account?" checks only. */
export function idHint(id: string): string {
  return id.slice(-4);
}

/** "just now", "3 minutes ago", "2 hours ago": how long before `now` an ISO time was. */
export function agoText(iso: string | undefined | null, now: number = Date.now()): string {
  const t = iso ? Date.parse(iso) : Number.NaN;
  if (Number.isNaN(t)) return 'at an unknown time';
  const s = Math.max(0, Math.round((now - t) / 1000));
  if (s < 60) return 'just now';
  const m = Math.round(s / 60);
  if (m < 60) return `${plural(m, 'minute', 'minutes')} ago`;
  const hr = Math.round(m / 60);
  if (hr < 48) return `${plural(hr, 'hour', 'hours')} ago`;
  return `${plural(Math.round(hr / 24), 'day', 'days')} ago`;
}

export function plural(n: number, one: string, many: string): string {
  return `${n} ${n === 1 ? one : many}`;
}

const NEXT_BASE = 'https://service.invalid';

/**
 * Only same-origin absolute paths are accepted as a post-sign-in destination. The value is parsed the way a browser
 * would resolve it (which drops tabs and newlines, reads `\\` as `/` and folds `/..//` into `//`) and must still name
 * a path on this origin; control characters and backslashes are refused before parsing.
 */
export function safeNext(raw: string | null): string {
  if (!raw || !raw.startsWith('/') || /[\u0000-\u001f\u007f\\]/.test(raw)) return '/';
  let url: URL;
  try {
    url = new URL(raw, NEXT_BASE);
  } catch {
    return '/';
  }
  const path = url.pathname + url.search + url.hash;
  if (url.origin !== NEXT_BASE || !path.startsWith('/') || path.startsWith('//')) return '/';
  return path;
}

export function showError(el: HTMLElement, message: string): void {
  el.textContent = redactEmails(message);
  el.hidden = false;
}
