// @cordis-accounts/web: the service-hosted pages (/signin, /, /device, /deleted) and their
// browser modules. The service mounts `webHandler`; pages fetch JSON from /v1/* and /api/auth/* only.
export { webHandler, CONTENT_SECURITY_POLICY, PAGE_ROUTES, PAGE_ALIASES, createWebHandler, buildWebAssets } from './server.ts';
export { publicDir, browserDir, compileBrowserModule, browserModuleNames } from './assets.ts';
