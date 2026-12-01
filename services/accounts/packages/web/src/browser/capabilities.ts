// The capability explain lists for a device: Available here / Needs Domicile / Not on this platform.
import { PLATFORM_CAPABILITIES } from '@cordis-accounts/contracts';
import type { Capability, DeviceCapabilityReport, Platform } from '@cordis-accounts/contracts';
import { h } from './dom.ts';

export const CAPABILITY_LABELS: Readonly<Record<Capability, string>> = {
  chat: 'Chat with the host',
  'web-gui': 'Web interface served by the host',
  'plugins.install': 'Install plugins',
  'profile.restore': 'Restore your profile',
  'profile.capture': 'Save your profile',
  'device-code.signin': 'Sign in with a device code',
  'desktop.window-manager': 'Desktop window management',
  'desktop.app-window': 'Floating app windows',
  'desktop.global-shortcuts': 'Global keyboard shortcuts',
  'desktop.screen-capture': 'Screen capture',
};

export const PLATFORM_LABELS: Readonly<Record<Platform, string>> = { linux: 'Linux', darwin: 'macOS' };

export interface Explain {
  platform: Platform | null;
  available: string[];
  needsDomicile: string[];
  notOnPlatform: string[];
  provenance: 'measured' | 'declared' | 'platform-set';
}

export function explainFromReport(r: Pick<DeviceCapabilityReport, 'platform' | 'capabilities' | 'requiresDomicile' | 'unavailableOnPlatform' | 'provenance'>): Explain {
  return {
    platform: r.platform,
    available: [...r.capabilities],
    needsDomicile: [...r.requiresDomicile],
    notOnPlatform: [...r.unavailableOnPlatform],
    provenance: r.provenance,
  };
}

/** For a platform without a measured report: the platform set, with Domicile-gated items listed as needing it. */
export function explainFromPlatformSet(platform: Platform, set: { always: string[]; domicile: string[]; never: string[] }): Explain {
  return { platform, available: [...set.always], needsDomicile: [...set.domicile], notOnPlatform: [...set.never], provenance: 'platform-set' };
}

/** Accepts either shape the service may answer on /v1/capabilities/:platform (a report, or {always,domicile,never}). */
export function explainFromAny(platform: Platform, data: unknown): Explain {
  const d = (data ?? {}) as Record<string, unknown>;
  const arr = (v: unknown): string[] | null => (Array.isArray(v) && v.every((x) => typeof x === 'string') ? (v as string[]) : null);
  const caps = arr(d.capabilities);
  const req = arr(d.requiresDomicile);
  const un = arr(d.unavailableOnPlatform);
  if (caps && req && un) {
    const prov = d.provenance === 'measured' || d.provenance === 'declared' ? d.provenance : 'declared';
    return { platform, available: caps, needsDomicile: req, notOnPlatform: un, provenance: prov };
  }
  const always = arr(d.always);
  const dom = arr(d.domicile);
  const never = arr(d.never);
  if (always && dom && never) return explainFromPlatformSet(platform, { always, domicile: dom, never });
  return explainFromPlatformSet(platform, PLATFORM_CAPABILITIES[platform]);
}

export function capabilityLabel(c: string): string {
  return (CAPABILITY_LABELS as Record<string, string>)[c] ?? c;
}

function list(doc: Document, key: string, title: string, items: string[], emptyText: string): HTMLElement {
  return h(
    doc,
    'section',
    { class: `explain-group explain-${key}`, 'data-explain': key },
    h(doc, 'h4', {}, `${title} (${items.length})`),
    items.length === 0
      ? h(doc, 'p', { class: 'muted' }, emptyText)
      : h(doc, 'ul', {}, ...items.map((c) => h(doc, 'li', { 'data-capability': c }, capabilityLabel(c), ' ', h(doc, 'code', {}, c)))),
  );
}

export function renderExplain(doc: Document, e: Explain): HTMLElement {
  const note =
    e.provenance === 'measured'
      ? 'Measured by the device.'
      : e.provenance === 'declared'
        ? 'Declared by the device, not measured.'
        : 'The platform set; the device reports what it actually has once it registers.';
  return h(
    doc,
    'div',
    { class: 'explain', 'data-platform': e.platform ?? 'unknown' },
    list(doc, 'available', 'Available here', e.available, 'Nothing reported.'),
    list(doc, 'domicile', 'Needs Domicile', e.needsDomicile, 'Nothing here needs Domicile.'),
    list(doc, 'never', 'Not on this platform', e.notOnPlatform, 'Everything is possible on this platform.'),
    h(doc, 'p', { class: 'muted explain-provenance' }, note),
  );
}
