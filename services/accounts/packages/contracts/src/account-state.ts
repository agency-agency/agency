// account-state/v1, exactly as docs/EXTENSION-SEAM.md §2 (which wins over PLAN.md §3).
// The JSON Schema in schema/account-state.v1.schema.json is the seam's schema verbatim.
import { z } from 'zod';
import { Platform } from './capabilities.ts';

export const ACCOUNT_STATE_PATH = '/account-state/v1' as const;
export const ACCOUNT_PAGE_PATH = '/account' as const;

export const AccountStateName = z.enum(['signed-out', 'signing-in', 'signed-in', 'device-registered', 'error']);
export type AccountStateName = z.infer<typeof AccountStateName>;

export const AccountStateErrorCode = z.enum(['service-unreachable', 'revoked', 'code-expired', 'denied', 'host-misconfigured', 'unknown']);
export type AccountStateErrorCode = z.infer<typeof AccountStateErrorCode>;

export const OpenAccountSection = z.enum(['sign-in', 'devices', 'links', 'profile']);
export type OpenAccountSection = z.infer<typeof OpenAccountSection>;

/** Seam schema (permissive at top level: unknown fields allowed and ignored). */
export const AccountStateV1 = z
  .object({
    v: z.literal(1),
    state: AccountStateName,
    account: z
      .object({ id: z.string().regex(/^acct_[A-Za-z0-9]{16,40}$/), displayName: z.string().min(1).max(80) })
      .strict()
      .nullable(),
    device: z
      .object({ id: z.string().regex(/^dev_[A-Za-z0-9]{16,40}$/), platform: Platform, label: z.string().max(80) })
      .strict()
      .nullable(),
    capabilities: z
      .array(z.string().regex(/^[a-z]+(\.[a-z0-9-]+)+$/))
      .refine((a) => new Set(a).size === a.length, 'capabilities must be unique'),
    lastError: z.object({ code: AccountStateErrorCode, message: z.string().max(200) }).strict().nullable(),
    host: z.object({ version: z.string(), platform: Platform }).strict(),
    openAccount: z.object({ path: z.literal(ACCOUNT_PAGE_PATH), sections: z.array(OpenAccountSection) }).strict(),
    updatedAt: z.iso.datetime({ offset: true }),
  })
  .loose();
export type AccountStateV1 = z.infer<typeof AccountStateV1>;

const NO_EMAIL = /^[^@]*$/;

/**
 * What our host is allowed to emit: the seam schema plus the state-table invariants of §2.2 and
 * our own privacy rule (no '@' in displayName or device label, so an email can never leak).
 */
export const AccountStateV1Emitted = AccountStateV1.superRefine((d, ctx) => {
  if (d.account && !NO_EMAIL.test(d.account.displayName)) ctx.addIssue({ code: 'custom', path: ['account', 'displayName'], message: 'no email in displayName' });
  if (d.device && !NO_EMAIL.test(d.device.label)) ctx.addIssue({ code: 'custom', path: ['device', 'label'], message: 'no email in device label' });
  const need = (cond: boolean, msg: string) => {
    if (!cond) ctx.addIssue({ code: 'custom', path: ['state'], message: msg });
  };
  switch (d.state) {
    case 'signed-out':
      need(d.account === null && d.device === null, 'signed-out has no account/device');
      need(d.lastError === null || ['revoked', 'denied'].includes(d.lastError.code), 'signed-out lastError is null, revoked or denied');
      break;
    case 'signing-in':
      need(d.account === null && d.device === null && d.lastError === null, 'signing-in has no account/device/error');
      break;
    case 'signed-in':
      need(d.account !== null && d.device === null && d.lastError === null, 'signed-in has account, no device');
      break;
    case 'device-registered':
      need(d.account !== null && d.device !== null && d.lastError === null, 'device-registered has account and device');
      break;
    case 'error':
      need(d.lastError !== null, 'error has lastError');
      break;
  }
  if (d.state !== 'device-registered') need(d.capabilities.length === 0, 'capabilities non-empty only in device-registered');
  if (d.host.platform === 'darwin') need(!d.capabilities.some((c) => c.startsWith('desktop.')), 'darwin reports no desktop.*');
});

/** account.open message (EXTENSION-SEAM §4). */
export const AccountOpenMessage = z.object({
  v: z.literal(1),
  action: z.literal('account.open'),
  id: z.string(),
  data: z.object({ section: z.string().optional() }).loose().optional(),
});
export type AccountOpenMessage = z.infer<typeof AccountOpenMessage>;

/** Resolve the URL the extension opens: hostBaseUrl + path + optional #section (unknown sections dropped). */
export function openAccountUrl(hostBaseUrl: string, state: Pick<AccountStateV1, 'openAccount'> | null, section?: string): string {
  const path = state?.openAccount.path ?? ACCOUNT_PAGE_PATH;
  const sections: readonly string[] = state?.openAccount.sections ?? [];
  const base = hostBaseUrl.replace(/\/+$/, '');
  if (!/^https?:\/\//.test(base)) throw new Error('hostBaseUrl must be http(s)');
  return base + path + (section && sections.includes(section) ? `#${section}` : '');
}

/** The seam's JSON Schema, verbatim (docs/EXTENSION-SEAM.md §2.1). */
export const ACCOUNT_STATE_V1_JSON_SCHEMA = {
  $schema: 'https://json-schema.org/draft/2020-12/schema',
  $id: 'urn:cordis:account-state:v1',
  type: 'object',
  required: ['v', 'state', 'account', 'device', 'capabilities', 'lastError', 'host', 'openAccount', 'updatedAt'],
  properties: {
    v: { const: 1 },
    state: { enum: ['signed-out', 'signing-in', 'signed-in', 'device-registered', 'error'] },
    account: {
      oneOf: [
        { type: 'null' },
        {
          type: 'object',
          required: ['id', 'displayName'],
          properties: {
            id: { type: 'string', pattern: '^acct_[A-Za-z0-9]{16,40}$' },
            displayName: { type: 'string', minLength: 1, maxLength: 80 },
          },
          additionalProperties: false,
        },
      ],
    },
    device: {
      oneOf: [
        { type: 'null' },
        {
          type: 'object',
          required: ['id', 'platform', 'label'],
          properties: {
            id: { type: 'string', pattern: '^dev_[A-Za-z0-9]{16,40}$' },
            platform: { enum: ['linux', 'darwin'] },
            label: { type: 'string', maxLength: 80 },
          },
          additionalProperties: false,
        },
      ],
    },
    capabilities: { type: 'array', uniqueItems: true, items: { type: 'string', pattern: '^[a-z]+(\\.[a-z0-9-]+)+$' } },
    lastError: {
      oneOf: [
        { type: 'null' },
        {
          type: 'object',
          required: ['code', 'message'],
          properties: {
            code: { enum: ['service-unreachable', 'revoked', 'code-expired', 'denied', 'host-misconfigured', 'unknown'] },
            message: { type: 'string', maxLength: 200 },
          },
          additionalProperties: false,
        },
      ],
    },
    host: {
      type: 'object',
      required: ['version', 'platform'],
      properties: { version: { type: 'string' }, platform: { enum: ['linux', 'darwin'] } },
      additionalProperties: false,
    },
    openAccount: {
      type: 'object',
      required: ['path', 'sections'],
      properties: {
        path: { const: '/account' },
        sections: { type: 'array', items: { enum: ['sign-in', 'devices', 'links', 'profile'] } },
      },
      additionalProperties: false,
    },
    updatedAt: { type: 'string', format: 'date-time' },
  },
  additionalProperties: true,
} as const;
