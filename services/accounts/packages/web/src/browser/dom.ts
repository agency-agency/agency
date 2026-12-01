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

export function formatBytes(n: number): string {
  if (!Number.isFinite(n) || n < 0) return 'unknown size';
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / (1024 * 1024)).toFixed(1)} MB`;
}

/** Last four characters of an opaque id, for "same account?" checks only. */
export function idHint(id: string): string {
  return id.slice(-4);
}

export function plural(n: number, one: string, many: string): string {
  return `${n} ${n === 1 ? one : many}`;
}

/** Only same-origin absolute paths are accepted as a post-sign-in destination. */
export function safeNext(raw: string | null): string {
  if (!raw || !raw.startsWith('/') || raw.startsWith('//') || raw.includes('\\')) return '/';
  return raw;
}

export function showError(el: HTMLElement, message: string): void {
  el.textContent = redactEmails(message);
  el.hidden = false;
}
