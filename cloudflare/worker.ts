/**
 * Entry of the Cloudflare Worker.
 *
 * Workers Free allows about 10 ms of processing per request, and starting the Next.js server alone takes more.
 * The API routes need nothing from it, so they are answered directly here; pages and icons are static files
 * (scripts/cloudflare-assets.mjs) and do not reach the Worker. Everything else goes to the Next.js server.
 *
 * In this bundle `next/headers` and `next/server` stand for the small files beside this one (wrangler.jsonc).
 */
import { withRequest } from './next-headers';

type Handler = (request: Request) => Promise<Response>;
type RouteModule = Partial<Record<'GET' | 'POST', Handler>>;
type Context = { waitUntil: (work: Promise<unknown>) => void };
type Next = { fetch: (request: Request, env: unknown, ctx: Context) => Promise<Response> };

// Loaded when first asked for, so that a request prepares only the code it uses.
const ROUTES: Record<string, () => Promise<unknown>> = {
  '/api/admin/session': () => import('../app/api/admin/session/route'),
  '/api/ahrefs/refresh': () => import('../app/api/ahrefs/refresh/route'),
  '/api/ahrefs/report': () => import('../app/api/ahrefs/report/route'),
  '/api/auth/login': () => import('../app/api/auth/login/route'),
  '/api/auth/logout': () => import('../app/api/auth/logout/route'),
  '/api/auth/session': () => import('../app/api/auth/session/route'),
  '/api/claude/ask': () => import('../app/api/claude/ask/route'),
  '/api/claude/dataset': () => import('../app/api/claude/dataset/route'),
  '/api/export/xlsx': () => import('../app/api/export/xlsx/route'),
  '/api/ga4/report': () => import('../app/api/ga4/report/route'),
  '/api/gsc': () => import('../app/api/gsc/route'),
  '/api/health': () => import('../app/api/health/route'),
  '/api/semrush/balance': () => import('../app/api/semrush/balance/route'),
  '/api/semrush/live': () => import('../app/api/semrush/live/route'),
  '/api/semrush/snapshot': () => import('../app/api/semrush/snapshot/route'),
};

/** The same as in next.config.js. */
const SECURITY: [string, string][] = [
  ['x-content-type-options', 'nosniff'], ['x-frame-options', 'DENY'],
  ['content-security-policy', "frame-ancestors 'none'; base-uri 'self'; object-src 'none'"], ['referrer-policy', 'strict-origin-when-cross-origin'],
];

async function answer(request: Request, load: () => Promise<unknown>) {
  let response: Response;
  try {
    const route = await load() as RouteModule; const handler = request.method === 'HEAD' ? route.GET : route[request.method as 'GET' | 'POST'];
    response = handler ? await withRequest(request, () => handler(request)) : new Response(null, { status: 405, headers: { allow: Object.keys(route).filter(name => /^(?:GET|POST)$/.test(name)).join(', ') } });
  } catch (error) {
    console.error('[worker]', error instanceof Error ? error.message : 'Unknown error');
    response = Response.json({ error: 'Something went wrong on our side. Please try again in a moment.', kind: 'internal' }, { status: 500, headers: { 'cache-control': 'no-store' } });
  }
  for (const [name, value] of SECURITY) response.headers.set(name, value);
  return request.method === 'HEAD' ? new Response(null, response) : response;
}

const worker: Next = {
  async fetch(request, env, ctx) {
    const { pathname } = new URL(request.url); const load = Object.hasOwn(ROUTES, pathname) ? ROUTES[pathname] : undefined;
    if (load) {
      // Finished even when the browser has gone: work shared with other requests is not left hanging, and an answer
      // of the AI provider that was paid for is still recorded in the spending ledger.
      const work = answer(request, load); ctx.waitUntil(work);
      return work;
    }
    if (pathname === '/favicon.ico') return new Response(null, { status: 404, headers: { 'cache-control': 'public, max-age=86400' } });
    // @ts-ignore Exists after `npm run cf:build`.
    const next = (await import('../.open-next/worker.js')).default as Next;
    return next.fetch(request, env, ctx);
  },
};
export default worker;
