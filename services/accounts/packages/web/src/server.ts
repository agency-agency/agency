// Node adapter. Workers import @cordis-accounts/web/worker (no filesystem or compiler at runtime).
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { compileBrowserModule, browserModuleNames, publicDir } from './assets.ts';
import { createWebHandler, PAGE_ROUTES, type WebAssets } from './handler.ts';
export { CONTENT_SECURITY_POLICY, PAGE_ROUTES, PAGE_ALIASES, createWebHandler } from './handler.ts';

/** The same asset map feeds the Node handler and the committed Worker build. */
export async function buildWebAssets(): Promise<WebAssets> {
  const assets: Record<string, string> = {};
  for (const file of Object.values(PAGE_ROUTES)) assets[`/${file}`] = readFileSync(join(publicDir, file), 'utf8');
  assets['/assets/styles.css'] = readFileSync(join(publicDir, 'styles.css'), 'utf8');
  for (const name of [...browserModuleNames(), 'contracts']) assets[`/assets/${name}.js`] = (await compileBrowserModule(name))!;
  return assets;
}

let handler: ReturnType<typeof createWebHandler> | null = null;
export async function webHandler(request: Request): Promise<Response | null> {
  handler ??= createWebHandler(await buildWebAssets());
  return handler(request);
}
