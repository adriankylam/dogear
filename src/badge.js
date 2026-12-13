// The iPhone app icon's badge number: GET /api/v1/quick/badge?parts=tasks,feeds,alerts
// returns each count that was asked for and the total. The person picks the parts in the app's
// Settings. tasks = open tasks due today or overdue (this person's); feeds = unread articles in
// Paws; alerts = unread Howl alerts (each person's own). Feeds are the owner's only.
import { json } from './lib/http.js';
import { listTasks, HOME_TZ } from './taskapi.js';
import { paws } from './hub.js';
import { howlHeaders } from './alerts.js';

const PARTS = ['tasks', 'feeds', 'alerts'];

async function tasksDue(env, ctx, tz) {
  const r = await listTasks(env, { view: 'today', tz, ctx });
  return r.err ? 0 : r.tasks.length;
}

async function feedsUnread(env) {
  if (!env.PAWS) return 0;
  const counts = await paws(env).call('/unread-count', { query: 'output=json' });
  const all = (counts.unreadcounts || []).find((c) => /\/state\/com\.google\/reading-list$/.test(c.id));
  return all ? Number(all.count) || 0 : 0;
}

async function alertsUnread(env, ctx) {
  if (!env.HOWL) return 0;
  const res = await env.HOWL.fetch(new Request('https://howl.internal/api/v1/pending', { headers: howlHeaders(ctx) }));
  if (!res.ok) return 0;
  const body = await res.json();
  return Number(body.unread) || 0;
}

export async function badgeCounts(env, ctx, { parts = PARTS, tz = HOME_TZ } = {}) {
  const want = PARTS.filter((p) => parts.includes(p));
  const owner = !(ctx && ctx.member);
  const run = {
    tasks: () => tasksDue(env, ctx, tz),
    feeds: () => (owner ? feedsUnread(env) : 0),
    alerts: () => alertsUnread(env, ctx),
  };
  const got = await Promise.all(want.map((p) => run[p]().catch((err) => { console.error('badge', p, err && err.message); return null; })));
  const out = {};
  want.forEach((p, i) => { out[p] = got[i]; });
  out.total = got.reduce((a, b) => a + (b || 0), 0);
  return out;
}

export const badgeRoutes = {
  'GET /api/v1/quick/badge': async (req, env, ctx, p, url) => {
    const parts = (url.searchParams.get('parts') || 'tasks').split(',').map((s) => s.trim());
    return json(await badgeCounts(env, ctx, { parts, tz: url.searchParams.get('tz') || HOME_TZ }), { headers: { 'cache-control': 'no-store' } });
  },
};
