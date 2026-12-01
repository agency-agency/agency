import { CONTRACTS_VERSION } from './index.ts';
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
  lines.push('');
  for (const [name, s] of Object.entries(schemas)) lines.push(`## ${name}`, '', '```json', JSON.stringify(s, null, 2), '```', '');
  return lines.join('\n');
}
