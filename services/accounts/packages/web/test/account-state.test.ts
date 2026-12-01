import { readFileSync, readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { JSDOM } from 'jsdom';
import { describe, expect, it } from 'vitest';
import { AccountStateV1Emitted, type AccountStateV1 } from '@cordis-accounts/contracts';
import { STATE_HEADLINES, renderAccountState } from '../src/browser/account-state.ts';

const dir = fileURLToPath(new URL('../../contracts/fixtures/account-state/v1/', import.meta.url));
const fixtures = readdirSync(dir).filter((f) => f.endsWith('.json')).sort();

describe('account-state/v1 fixtures render', () => {
  it('covers all five states', () => {
    const states = new Set(fixtures.map((f) => (JSON.parse(readFileSync(dir + f, 'utf8')) as AccountStateV1).state));
    expect([...states].sort()).toEqual(['device-registered', 'error', 'signed-in', 'signed-out', 'signing-in']);
  });

  for (const f of fixtures) {
    it(f, () => {
      const s = AccountStateV1Emitted.parse(JSON.parse(readFileSync(dir + f, 'utf8')));
      const doc = new JSDOM('<!doctype html><body></body>').window.document;
      const card = renderAccountState(doc, s);
      doc.body.append(card);
      expect(card.dataset.state).toBe(s.state);
      expect(card.querySelector('.state-headline')!.textContent).toBe(STATE_HEADLINES[s.state]);
      expect(card.querySelector('.state-description')!.textContent!.length).toBeGreaterThan(0);
      if (s.account) {
        expect(card.querySelector('[data-fact="account"]')!.textContent).toBe(s.account.displayName);
        expect(card.querySelector('[data-fact="account-hint"]')!.textContent).toBe(s.account.id.slice(-4));
        expect(card.textContent).not.toContain(s.account.id); // only the hint
      } else {
        expect(card.querySelector('[data-fact="account"]')).toBeNull();
      }
      if (s.device) expect(card.querySelector('[data-fact="device-platform"]')!.textContent).toBe(s.device.platform === 'darwin' ? 'macOS' : 'Linux');
      if (s.lastError) {
        expect(card.querySelector('[data-fact="error-code"]')!.textContent).toBe(s.lastError.code);
        expect(card.querySelector('.state-description')!.textContent).toBe(s.lastError.message);
      }
      expect(Array.from(card.querySelectorAll('[data-capability]')).map((c) => c.getAttribute('data-capability'))).toEqual(s.capabilities);
      if (s.host.platform === 'darwin') expect(card.textContent).not.toContain('Domicile');
      expect(card.outerHTML).not.toContain('@');
    });
  }

  it('redacts an email-shaped error message rather than printing it', () => {
    const doc = new JSDOM('<!doctype html><body></body>').window.document;
    const s = JSON.parse(readFileSync(dir + 'signed-out.revoked.json', 'utf8')) as AccountStateV1;
    s.lastError = { code: 'revoked', message: 'revoked by shared-person@example.invalid' };
    expect(renderAccountState(doc, s).outerHTML).not.toContain('@');
  });
});
