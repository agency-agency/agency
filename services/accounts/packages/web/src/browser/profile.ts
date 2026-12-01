// /profile: the stored snapshots (sizes, dates, which device made them, which one is head). Never bodies:
// the page only calls the list and head endpoints.
import type { Device, SnapshotSummary } from '@cordis-accounts/contracts';
import { getJson, getSession } from './api.ts';
import { fillNotices } from './common.ts';
import { asArray } from './details.ts';
import { byId, formatBytes, formatDate, h, showError, type PageEnv } from './dom.ts';

export async function mountProfile(env: PageEnv): Promise<void> {
  const doc = env.document;
  fillNotices(doc);
  const root = byId(doc, 'snapshots');
  const errorEl = byId(doc, 'profile-error');
  const session = await getSession(env).catch(() => null);
  if (!session) {
    root.replaceChildren(h(doc, 'p', {}, 'Sign in to see your profile snapshots. ', h(doc, 'a', { href: '/signin?next=%2Fprofile' }, 'Sign in')));
    return;
  }
  let snaps: SnapshotSummary[];
  let head: string | null = null;
  let devices: Device[] = [];
  try {
    const [s, hd, d] = await Promise.all([
      getJson<unknown>(env, '/v1/profile/snapshots'),
      getJson<{ snapshotId: string | null }>(env, '/v1/profile/head').catch(() => ({ snapshotId: null })),
      getJson<unknown>(env, '/v1/devices').catch(() => []),
    ]);
    snaps = asArray<SnapshotSummary>(s, 'snapshots');
    head = hd?.snapshotId ?? null;
    devices = asArray<Device>(d, 'devices');
  } catch (e) {
    showError(errorEl, e instanceof Error ? e.message : 'Snapshots could not be loaded.');
    return;
  }
  if (snaps.length === 0) {
    root.replaceChildren(h(doc, 'p', { class: 'muted', 'data-role': 'empty' }, 'No snapshots yet. A signed-in device saves one when you capture its profile.'));
    return;
  }
  const alias = new Map(devices.map((d) => [d.id, d.alias] as const));
  const sorted = [...snaps].sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  root.replaceChildren(
    h(
      doc,
      'table',
      { class: 'snapshots' },
      h(doc, 'thead', {}, h(doc, 'tr', {}, h(doc, 'th', {}, 'Snapshot'), h(doc, 'th', {}, 'Saved'), h(doc, 'th', {}, 'Size'), h(doc, 'th', {}, 'From device'), h(doc, 'th', {}, 'Parent'))),
      h(
        doc,
        'tbody',
        {},
        ...sorted.map((s) =>
          h(
            doc,
            'tr',
            { 'data-snapshot': s.id, 'data-head': String(s.id === head) },
            h(doc, 'td', {}, h(doc, 'code', {}, s.id), s.id === head ? h(doc, 'span', { class: 'badge' }, ' current') : null),
            h(doc, 'td', {}, formatDate(s.createdAt)),
            h(doc, 'td', { 'data-field': 'bytes' }, formatBytes(s.bytes)),
            h(doc, 'td', {}, alias.get(s.createdByDeviceId) ?? 'a removed device'),
            h(doc, 'td', {}, s.parentId ? h(doc, 'code', {}, s.parentId) : 'none'),
          ),
        ),
      ),
    ),
  );
}
