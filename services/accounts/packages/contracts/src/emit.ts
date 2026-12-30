import { CONTRACTS_VERSION, SYNC_ACCOUNT_LIMITS } from './index.ts';
import { emitJsonSchemas } from './schemas.ts';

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
    '## Schemas',
    '',
    '| Name | File | $id |',
    '|---|---|---|',
  ];
  for (const [name, s] of Object.entries(schemas)) lines.push(`| ${name} | \`packages/contracts/schema/${name}.schema.json\` | \`${(s as { $id: string }).$id}\` |`);
  lines.push(
    '',
    '## Sync limits per account',
    '',
    'A write that would go over one answers `413 {"error":"payload_too_large","limit":"<name>","max":<max>}`. Deleted skills and keys',
    'count, because their tombstones stay; a name the account already has can still be written, and deleting always works.',
    '`skill_files` counts the files of the live skills, with the pushed skill\'s new files in place of its old ones. The text of',
    'the live skills together has its own limit: `"limit":"account"`, in bytes.',
    '',
    '| limit | max |',
    '|---|---|',
    ...Object.entries(SYNC_ACCOUNT_LIMITS).map(([name, max]) => `| \`${name}\` | ${max} |`),
    '',
  );
  for (const [name, s] of Object.entries(schemas)) lines.push(`## ${name}`, '', '```json', JSON.stringify(s, null, 2), '```', '');
  return lines.join('\n');
}
