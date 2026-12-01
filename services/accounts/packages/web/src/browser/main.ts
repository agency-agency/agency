// Browser entry: <body data-page="…"> picks the page module. Loaded as /assets/main.js (type=module).
import { mountBanner } from './common.ts';
import { mountAccount } from './details.ts';
import { mountDevice } from './device.ts';
import type { PageEnv } from './dom.ts';
import { mountProfile } from './profile.ts';
import { mountSignIn } from './signin.ts';

export const PAGES: Readonly<Record<string, (env: PageEnv) => Promise<void>>> = {
  account: mountAccount,
  signin: mountSignIn,
  device: mountDevice,
  profile: mountProfile,
  deleted: async () => {},
};

export async function mountPage(env: PageEnv): Promise<void> {
  const name = env.document.body.dataset.page ?? '';
  const mount = PAGES[name];
  await Promise.all([mountBanner(env), mount ? mount(env) : Promise.resolve()]);
}

if (typeof window !== 'undefined' && typeof document !== 'undefined' && document.body?.dataset.page) {
  void mountPage({
    document,
    fetch: (input, init) => window.fetch(input, init),
    location: window.location,
    navigate: (url) => window.location.assign(url),
  });
}
