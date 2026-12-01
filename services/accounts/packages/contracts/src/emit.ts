import { CONTRACTS_VERSION } from './index.ts';
import { emitJsonSchemas } from './schemas.ts';
import { FOLLOWS, STAYS_LOCAL, STORAGE_NOTICE } from './snapshot.ts';
import { PLATFORM_CAPABILITIES } from './capabilities.ts';

export function schemaFiles(): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [name, schema] of Object.entries(emitJsonSchemas())) out[`${name}.schema.json`] = JSON.stringify(schema, null, 2) + '\n';
  return out;
}

export function renderContractsDoc(): string {
  const schemas = emitJsonSchemas();
  const lines: string[] = [
    '# Contracts',
    '',
    `Generated from \`packages/contracts\` (CONTRACTS_VERSION \`${CONTRACTS_VERSION}\`) by \`pnpm --filter @cordis-accounts/contracts emit\`. Do not edit by hand.`,
    '',
    'The extension contract is `docs/EXTENSION-SEAM.md`; `account-state.v1.schema.json` is its schema verbatim.',
    '',
    '## Schemas',
    '',
    '| Name | File | $id |',
    '|---|---|---|',
  ];
  for (const [name, s] of Object.entries(schemas)) lines.push(`| ${name} | \`packages/contracts/schema/${name}.schema.json\` | \`${(s as { $id: string }).$id}\` |`);
  lines.push('', '## Platform capability sets', '', '| Platform | Always | Needs Domicile | Never |', '|---|---|---|---|');
  for (const [p, s] of Object.entries(PLATFORM_CAPABILITIES)) lines.push(`| ${p} | ${s.always.join(', ')} | ${s.domicile.join(', ') || '—'} | ${s.never.join(', ') || '—'} |`);
  lines.push('', '## What follows the person', '', ...FOLLOWS.map((f) => `- ${f}`), '', '## What stays on the device', '', ...STAYS_LOCAL.map((f) => `- ${f}`));
  lines.push('', '## Storage notice', '', `> ${STORAGE_NOTICE}`, '');
  for (const [name, s] of Object.entries(schemas)) lines.push(`## ${name}`, '', '```json', JSON.stringify(s, null, 2), '```', '');
  return lines.join('\n');
}
