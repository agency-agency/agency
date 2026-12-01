import type { SyntheticUser } from '@cordis-accounts/contracts';

export const esc = (s: string): string =>
  s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c] as string);

export interface PickerChoice {
  user: SyntheticUser;
  /** The identity the button shows (Google: email + sub; GitHub: login + id). */
  label: string;
  /** Where the button goes: the continue URL with `user=<key>` added. */
  href: string;
}

/**
 * Tiny synthetic-user picker. Every button is a plain link carrying `user=<key>`, so a browser test clicks
 * `a[data-user="ada"]` and an HTTP-level test adds `user=ada` (or `login_hint=ada`) to the authorize URL itself.
 */
export function pickerPage(opts: { title: string; provider: 'google' | 'github'; choices: PickerChoice[]; preselect?: string }): string {
  const buttons = opts.choices
    .map(
      (c) =>
        `<li><a class="pick" role="button" data-user="${esc(c.user.key)}" href="${esc(c.href)}"${
          c.user.key === opts.preselect ? ' autofocus aria-current="true"' : ''
        }><strong>${esc(c.user.name)}</strong> <span>${esc(c.label)}</span></a></li>`,
    )
    .join('\n');
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(opts.title)}</title>
<style>body{font:16px system-ui,sans-serif;max-width:28rem;margin:3rem auto;padding:0 1rem}ul{list-style:none;padding:0}
a.pick{display:block;padding:.75rem 1rem;margin:.5rem 0;border:1px solid #888;border-radius:.5rem;text-decoration:none;color:inherit}
a.pick[aria-current]{border-width:2px}.note{color:#666;font-size:.85rem}</style></head>
<body><h1>${esc(opts.title)}</h1>
<p class="note">Local mock ${opts.provider === 'google' ? 'Google (OIDC)' : 'GitHub (OAuth 2)'} provider. Synthetic people only; this is not a real sign-in.</p>
<ul id="users" data-provider="${opts.provider}">
${buttons}
</ul></body></html>`;
}

export function errorPage(title: string, detail: string): string {
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>${esc(title)}</title></head><body><h1>${esc(
    title,
  )}</h1><p>${esc(detail)}</p></body></html>`;
}

export function avatarSvg(user: SyntheticUser): string {
  const initial = esc(user.name.slice(0, 1).toUpperCase());
  return `<svg xmlns="http://www.w3.org/2000/svg" width="64" height="64" viewBox="0 0 64 64"><rect width="64" height="64" fill="#6b7280"/><text x="32" y="42" font-size="28" text-anchor="middle" fill="#fff" font-family="sans-serif">${initial}</text></svg>`;
}
