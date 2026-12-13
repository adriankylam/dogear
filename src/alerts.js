// Howl alerts inside Dogear (owner only: /api/v1/alerts/* is not in worker.js MEMBER_PATHS).
// Everything under /api/v1/alerts/ goes to Howl's owner API over the HOWL service binding
// (howl's HowlApp entrypoint), so the web Alerts screen and the iPhone app (which also signs
// up for push here: POST /api/app/v1/alerts/devices/ios) need no Howl sign-in of their own.
import { error } from './lib/http.js';

async function proxy(req, env, ctx, params, url) {
  if (!env.HOWL) return error(503, 'not_set_up', 'Howl is not connected yet: deploy the howl Worker, then Dogear again');
  const rest = url.pathname.slice('/api/v1/alerts'.length);
  const init = { method: req.method, headers: { 'content-type': 'application/json' } };
  if (!['GET', 'HEAD'].includes(req.method)) init.body = await req.text();
  let res;
  try {
    res = await env.HOWL.fetch(new Request(`https://howl.internal/api/v1${rest}${url.search}`, init));
  } catch (err) {
    console.error('howl', err && err.stack || err);
    return error(502, 'howl_unavailable', 'Howl is not answering right now');
  }
  const headers = new Headers({ 'content-type': res.headers.get('content-type') || 'application/json', 'cache-control': res.headers.get('cache-control') || 'no-store' });
  for (const h of ['content-security-policy', 'x-content-type-options']) if (res.headers.get(h)) headers.set(h, res.headers.get(h));
  return new Response(res.body, { status: res.status, headers });
}

// The router matches one segment per :name, so list the depths Howl's API uses.
export const alertRoutes = {};
for (const method of ['GET', 'POST', 'PUT', 'PATCH', 'DELETE']) {
  for (const path of [':a', ':a/:b', ':a/:b/:c']) alertRoutes[`${method} /api/v1/alerts/${path}`] = proxy;
}
