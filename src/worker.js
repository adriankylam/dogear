// Dogear Worker: /api/* only (everything else is static files from public/).
//   /api/public/*  shared pages, no sign-in (rate limited per visitor, cached a minute)
//   /api/app/v1/*  the phone app: a per-device token (src/devices.js), then the same routes as /api/v1
//   /api/v1/*      everything else: Access check, rate limit, write guard, then src/api.js
// No cron, no queues: trash older than 30 days is emptied on the first page load each day.

import { error } from './lib/http.js';
import { verifyAccess, signinReason, reasonCode } from './lib/access.js';
import { verifyMember, CollarUnavailable } from './members.js';
import { collarUser } from './lib/collar.js';
import { collarDeviceUser } from './devices.js';
import { ensureSchema } from './db.js';
import { makeApi, publicApi } from './api.js';
import { deviceFromRequest } from './devices.js';
import { keyFromRequest } from './keys.js';
import { recordTime } from './lib/timespent.js';

const api = makeApi();
// What an Access service token (Kennel, the dashboard) may read.
const SERVICE_READS = /^\/api\/v1\/health\/?$/;

function isLocal(url) {
  return url.hostname === 'localhost' || url.hostname === '127.0.0.1';
}

// Writes must come from this site's own page: same origin, a custom header, and JSON
// (file uploads and the Vikunja import send the file's own type instead).
function writeGuard(request, url) {
  const origin = request.headers.get('origin');
  const site = request.headers.get('sec-fetch-site');
  if (origin && origin !== url.origin) return false;
  if (!origin && site && site !== 'same-origin') return false;
  if (request.headers.get('x-dogear') !== '1') return false;
  if (url.pathname === '/api/v1/files' || url.pathname === '/api/v1/import/vikunja') return true;
  const type = request.headers.get('content-type');
  if (type && !/^application\/json\b/i.test(type)) return false;
  return true;
}

async function schemaOr500(env) {
  try { await ensureSchema(env.DB); return null; } catch (err) {
    console.error('schema upgrade failed', err && err.stack || err);
    return error(500, 'db_upgrade_failed', `The database upgrade failed: ${String(err && err.message || err).slice(0, 300)}`);
  }
}

export async function handle(request, env, ctx, { apiImpl = api } = {}) {
  const url = new URL(request.url);
  if (!url.pathname.startsWith('/api/')) return env.ASSETS.fetch(request);

  // Shared pages: open to anyone with the link. GET only, one indexed row per request.
  if (url.pathname.startsWith('/api/public/')) {
    const listEdit = request.method === 'POST' && /^\/api\/public\/list\/[A-Za-z0-9_-]+\/(ops|product|add|fav)$/.test(url.pathname);
    if (request.method !== 'GET' && request.method !== 'HEAD' && !listEdit) return error(405, 'method_not_allowed', 'Use GET', { headers: { allow: 'GET, HEAD' } });
    if (listEdit && (!writeGuard(request, url) || !/^application\/json\b/i.test(request.headers.get('content-type') || ''))) {
      return error(403, 'cross_site', 'Changes must come from the list page');
    }
    if (env.PUBLIC_LIMIT) {
      const ip = request.headers.get('cf-connecting-ip') || 'unknown';
      const { success } = await env.PUBLIC_LIMIT.limit({ key: `pub:${ip}` });
      if (!success) return error(429, 'rate_limited', 'Too many requests. Try again in a minute.', { headers: { 'retry-after': '60' } });
    }
    // Lists change while people shop: never cached.
    const cache = url.pathname.startsWith('/api/public/list/') ? null : globalThis.caches && globalThis.caches.default;
    const key = new Request(url.origin + url.pathname, { method: 'GET' });
    if (cache) { const hit = await cache.match(key); if (hit) return hit; }
    const fail = await schemaOr500(env);
    if (fail) return error(503, 'unavailable', 'This page is not available right now');
    const res = await publicApi(request, env, ctx);
    const out = res || error(404, 'not_found', 'Not found');
    if (cache && out.status === 200) {
      const put = cache.put(key, out.clone());
      if (ctx && ctx.waitUntil) ctx.waitUntil(put); else await put;
    }
    return out;
  }

  // Phone and tablet apps: Access is bypassed for /api/app/*, so the device token is the sign-in.
  if (url.pathname.startsWith('/api/app/')) return handleApp(request, env, ctx, url, apiImpl);
  // Other apps (Shortcuts, Zapier, n8n): Access is bypassed for /api/ext/*; an API key reaches
  // only the tasks API.
  if (url.pathname.startsWith('/api/ext/')) return handleExt(request, env, ctx, url, apiImpl);

  let who = await verifyAccess(request, env);
  let member = null;
  if (!who && env.DEV_EMAIL && isLocal(url)) who = env.DEV_EMAIL; // wrangler dev only
  if (!who && env.COLLAR) {
    // Someone other than the owner: allowed in only if Collar has them invited to Dogear.
    // (DEV_MEMBER: an email to act as, for wrangler dev and tests only.)
    let m = null;
    try {
      m = env.DEV_MEMBER && isLocal(url) ? { email: env.DEV_MEMBER, user: await collarUser(env, env.DEV_MEMBER) } : await verifyMember(request, env);
    } catch (err) {
      if (err instanceof CollarUnavailable) return error(503, 'collar_unavailable', 'Sign-in is having a moment. Try again in a minute.');
      throw err;
    }
    if (m && !m.user) return error(403, 'not_invited', `${m.email} isn't invited to Dogear. Ask Adrian to add you to a space.`);
    if (m) { member = m.user; who = m.email; }
  }
  if (!who) {
    // Say which part is missing, so a setup mistake is obvious (no secret values are shown).
    const why = signinReason(request, env);
    const code = reasonCode(why);
    if (code === 'not_set_up') return error(401, 'not_set_up', 'The dogear Worker is missing ACCESS_TEAM, ACCESS_AUD or ALLOWED_EMAIL');
    if (code === 'no_token') return error(401, 'signin', 'Sign in through Cloudflare Access first');
    return error(401, 'token_rejected', `Access signed you in, but the token was refused (${why})`);
  }

  const write = !['GET', 'HEAD'].includes(request.method);
  if (member && !MEMBER_PATHS.test(url.pathname)) return error(403, 'owner_only', 'Only the owner of this Dogear can use that');
  if (who === 'service' && (write || !SERVICE_READS.test(url.pathname))) return error(403, 'read_only', 'This token can only read health');
  if (write && !writeGuard(request, url)) return error(403, 'cross_site', 'Writes must come from the Dogear page');

  if (env.API_LIMIT) {
    const { success } = await env.API_LIMIT.limit({ key: `api:${who}` });
    if (!success) return error(429, 'rate_limited', 'Too many requests. Slow down a little.', { headers: { 'retry-after': '60' } });
  }
  if (url.pathname === '/api/v1/time') return recordTime(request, env, 'dogear', who);

  const fail = await schemaOr500(env);
  if (fail) return fail;
  const res = await apiImpl(request, env, { ...ctx, who, member });
  return res || error(404, 'not_found', 'Not found');
}

// What invited people can use: their pages, tasks and spaces (all checked per space). The
// rest (devices, API keys, imports, reminders, Park and Bone, health) stays the owner's.
const MEMBER_PATHS = /^\/api\/v1\/(time|tree|pages(\/.*)?|contents|search|files(\/[^/]+)?|trash\/empty|history\/[^/]+|spaces(\/.*)?|tasks(\/batch)?|export|devices(\/[^/]+)?|quick\/.*)$/;

const APP_PATH = /^\/api\/app(\/v1\/.*)$/;

async function handleApp(request, env, ctx, url, apiImpl) {
  const m = APP_PATH.exec(url.pathname);
  if (!m || m[1].startsWith('/v1/devices') || m[1].startsWith('/v1/keys')) return error(404, 'not_found', 'Not found');
  const fail = await schemaOr500(env);
  if (fail) return fail;
  let device = await deviceFromRequest(request, env, ctx);
  let member = null;
  if (!device && env.COLLAR) {
    // An invited person's phone: a Collar device token.
    let c = null;
    try { c = await collarDeviceUser(request, env, collarUser); } catch (err) {
      if (err instanceof CollarUnavailable) return error(503, 'collar_unavailable', 'Sign-in is having a moment. Try again in a minute.');
      throw err;
    }
    if (c) { member = c.user; device = { id: `collar:${c.deviceId}` }; }
  }
  if (!device) return error(401, 'device_signin', 'This device is not linked (or was removed). Link it again from Settings on the web.');
  if (member && !MEMBER_PATHS.test(`/api${m[1]}`)) return error(403, 'owner_only', 'Only the owner of this Dogear can use that');
  if (env.API_LIMIT) {
    const { success } = await env.API_LIMIT.limit({ key: `app:${device.id}` });
    if (!success) return error(429, 'rate_limited', 'Too many requests. Slow down a little.', { headers: { 'retry-after': '60' } });
  }
  const write = !['GET', 'HEAD'].includes(request.method);
  const type = request.headers.get('content-type');
  if (write && m[1] !== '/v1/files' && type && !/^application\/json\b/i.test(type)) return error(415, 'bad_type', 'Send JSON');
  const inner = new URL(url);
  inner.pathname = `/api${m[1]}`;
  const res = await apiImpl(new Request(inner, request), env, { ...ctx, who: `device:${device.id}`, member });
  return res || error(404, 'not_found', 'Not found');
}

const EXT_PATH = /^\/api\/ext\/v1\/((?:tasks|projects)(?:\/.*)?)$/;

async function handleExt(request, env, ctx, url, apiImpl) {
  const m = EXT_PATH.exec(url.pathname);
  if (!m) return error(404, 'not_found', 'Not found. Try GET /api/ext/v1/tasks?view=today');
  const fail = await schemaOr500(env);
  if (fail) return fail;
  const key = await keyFromRequest(request, env, ctx);
  if (!key) return error(401, 'key_signin', 'Send a Dogear API key as "Authorization: Bearer dgk_..." (make one in Settings)');
  if (env.API_LIMIT) {
    const { success } = await env.API_LIMIT.limit({ key: `ext:${key.id}` });
    if (!success) return error(429, 'rate_limited', 'Too many requests. Slow down a little.', { headers: { 'retry-after': '60' } });
  }
  const inner = new URL(url);
  inner.pathname = `/api/v1/quick/${m[1]}`;
  const res = await apiImpl(new Request(inner, request), env, { ...ctx, who: `key:${key.id}` });
  return res || error(404, 'not_found', 'Not found');
}

export { Reminders } from './reminders.js';
export { DogearTasks } from './entry.js';

export default {
  fetch: (request, env, ctx) => handle(request, env, ctx),
};
