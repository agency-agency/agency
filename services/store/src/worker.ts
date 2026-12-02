// Donor: services/accounts/packages/variant-cloudflare/src/worker.ts (this repository, at d531ba1): the entry both
// wrangler configs name as `main`. It exports the handler and nothing else; the service is store.ts.
import type { ExportedHandler } from '@cloudflare/workers-types';
import { handle, type Env } from './store.ts';

export default { fetch: handle } satisfies ExportedHandler<Env>;
