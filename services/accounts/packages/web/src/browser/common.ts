// Pieces shared by every page: the mode banner and the storage / what-follows notices.
import { FOLLOWS, STAYS_LOCAL, STORAGE_NOTICE } from '@cordis-accounts/contracts';
import { getJson } from './api.ts';
import { h, type PageEnv } from './dom.ts';

export const MOCK_BANNER_TEXT =
  'Mock mode: Google and GitHub here are local mock providers. No real Google or GitHub sign-in takes place.';
export const UNREACHABLE_BANNER_TEXT = 'The account service is not answering. Your tools keep working without an account.';

export interface Health {
  ok: boolean;
  mode: 'mock' | 'live';
  version?: string;
}

/** Shows the banner from GET /v1/health: always in mock mode, and when the service does not answer. */
export async function mountBanner(env: PageEnv): Promise<Health | null> {
  const el = env.document.getElementById('mode-banner');
  let health: Health | null = null;
  try {
    health = await getJson<Health>(env, '/v1/health');
  } catch {
    health = null;
  }
  if (!el) return health;
  if (!health) {
    el.textContent = UNREACHABLE_BANNER_TEXT;
    el.className = 'banner banner-error';
    el.hidden = false;
  } else if (health.mode === 'mock') {
    el.textContent = MOCK_BANNER_TEXT;
    el.className = 'banner banner-mock';
    el.dataset.mode = 'mock';
    el.hidden = false;
  } else {
    el.hidden = true;
  }
  return health;
}

export function renderStorageNotice(doc: Document): HTMLElement {
  return h(doc, 'p', { class: 'notice storage-notice', 'data-notice': 'storage' }, STORAGE_NOTICE);
}

export function renderFollows(doc: Document): HTMLElement {
  return h(
    doc,
    'div',
    { class: 'follows' },
    h(
      doc,
      'section',
      { 'data-list': 'follows' },
      h(doc, 'h3', {}, 'What follows you to your other devices'),
      h(doc, 'ul', {}, ...FOLLOWS.map((f) => h(doc, 'li', {}, h(doc, 'code', {}, f)))),
    ),
    h(
      doc,
      'section',
      { 'data-list': 'stays-local' },
      h(doc, 'h3', {}, 'What stays on each device'),
      h(doc, 'ul', {}, ...STAYS_LOCAL.map((f) => h(doc, 'li', {}, h(doc, 'code', {}, f)))),
    ),
  );
}

/** Fills every [data-slot="storage-notice"] and [data-slot="follows"] placeholder on the page. */
export function fillNotices(doc: Document): void {
  for (const el of Array.from(doc.querySelectorAll('[data-slot="storage-notice"]'))) el.replaceChildren(renderStorageNotice(doc));
  for (const el of Array.from(doc.querySelectorAll('[data-slot="follows"]'))) el.replaceChildren(renderFollows(doc));
}
