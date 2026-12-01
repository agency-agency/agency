// Emits schema/<name>.schema.json and docs/CONTRACTS.md. Run: pnpm --filter @cordis-accounts/contracts emit
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { renderContractsDoc, schemaFiles } from '../src/emit.ts';

const pkg = join(dirname(fileURLToPath(import.meta.url)), '..');
mkdirSync(join(pkg, 'schema'), { recursive: true });
for (const [file, text] of Object.entries(schemaFiles())) writeFileSync(join(pkg, 'schema', file), text);
writeFileSync(join(pkg, '..', '..', 'docs', 'CONTRACTS.md'), renderContractsDoc());
console.log('emitted', Object.keys(schemaFiles()).length, 'schemas and docs/CONTRACTS.md');
