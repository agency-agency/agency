// Static browser assets for Workers: generated locally, with no Node imports or runtime compiler.
import { createWebHandler } from './handler.ts';
import { WEB_ASSETS } from './generated-assets.ts';
export { CONTENT_SECURITY_POLICY, PAGE_ROUTES, PAGE_ALIASES, createWebHandler } from './handler.ts';
export const webHandler = createWebHandler(WEB_ASSETS);
