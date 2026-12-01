// Runtime-neutral service pages. The build supplies static HTML, CSS and compiled JavaScript.
/** CSP for every response from this handler. default-src 'self': no inline script or style, no third party. */
export const CONTENT_SECURITY_POLICY =
  "default-src 'self'; base-uri 'none'; object-src 'none'; frame-ancestors 'none'; form-action 'self'";

/** HTTPS only from now on, for a year, subdomains too (the same value the API and auth routes send). */
export const STRICT_TRANSPORT_SECURITY = 'max-age=31536000; includeSubDomains';

/** Page path -> file in public/. */
export const PAGE_ROUTES: Readonly<Record<string, string>> = Object.freeze({
  '/': 'index.html',
  '/signin': 'signin.html',
  '/device': 'device.html',
  '/deleted': 'deleted.html',
  '/privacy': 'privacy.html',
});

/** PLAN §3 lists /devices, /links and /delete as pages; they are sections of the account page. */
export const PAGE_ALIASES: Readonly<Record<string, string>> = Object.freeze({
  '/devices': '/#devices',
  '/links': '/#links',
  '/delete': '/#delete',
});

function baseHeaders(type: string, cache: string): Headers {
  return new Headers({
    'content-type': type,
    'content-security-policy': CONTENT_SECURITY_POLICY,
    'x-content-type-options': 'nosniff',
    'referrer-policy': 'no-referrer',
    'strict-transport-security': STRICT_TRANSPORT_SECURITY,
    'cache-control': cache,
  });
}

function respond(method: string, body: string, type: string, cache = 'no-store', status = 200): Response {
  return new Response(method === 'HEAD' ? null : body, { status, headers: baseHeaders(type, cache) });
}

export type WebAssets = Readonly<Record<string, string>>;

export function createWebHandler(assets: WebAssets): (request: Request) => Promise<Response | null> {
  return async function webHandler(request: Request): Promise<Response | null> {
    const method = request.method.toUpperCase();
    if (method !== 'GET' && method !== 'HEAD') return null;
    const { pathname } = new URL(request.url);

    const page = PAGE_ROUTES[pathname];
    if (page) return respond(method, assets[`/${page}`], 'text/html; charset=utf-8');

    const alias = PAGE_ALIASES[pathname];
    if (alias) {
      const headers = baseHeaders('text/plain; charset=utf-8', 'no-store');
      headers.set('location', alias);
      return new Response(null, { status: 302, headers });
    }

    // Browsers ask for this by themselves. There is no logo: an empty answer, so the console shows no failed request.
    if (pathname === '/favicon.ico') {
      return new Response(null, { status: 204, headers: baseHeaders('image/x-icon', 'public, max-age=86400') });
    }

    const asset = assets[pathname];
    if (asset !== undefined && pathname.startsWith('/assets/')) {
      const type = pathname.endsWith('.css') ? 'text/css; charset=utf-8' : 'text/javascript; charset=utf-8';
      return respond(method, asset, type, 'no-cache');
    }
    if (pathname.startsWith('/assets/')) return respond(method, 'not found\n', 'text/plain; charset=utf-8', 'no-store', 404);
    return null;
  };
}
