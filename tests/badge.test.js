import test from 'node:test';
import assert from 'node:assert/strict';
import { freshEnv, client } from './helpers.js';

const j = (d) => new Response(JSON.stringify(d), { headers: { 'content-type': 'application/json' } });
const PAWS = { fetch: async (req) => (new URL(req.url).pathname.endsWith('/unread-count')
  ? j({ unreadcounts: [{ id: 'feed/3', count: 4 }, { id: 'user/-/state/com.google/reading-list', count: 12 }] })
  : new Response('?', { status: 404 })) };
const HOWL = { fetch: async (req) => (new URL(req.url).pathname === '/api/v1/pending' ? j({ unread: 3, pending: [] }) : new Response('?', { status: 404 })) };

test('badge counts the parts asked for', async () => {
  const env = freshEnv({ PAWS, HOWL });
  const api = client(env);
  await api('POST', '/api/v1/quick/tasks', { text: 'Pay rent today' });
  await api('POST', '/api/v1/quick/tasks', { text: 'Someday thing' });
  let r = await api('GET', '/api/v1/quick/badge?parts=tasks,feeds,alerts');
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.deepEqual(r.data, { tasks: 1, feeds: 12, alerts: 3, total: 16 });
  r = await api('GET', '/api/v1/quick/badge?parts=feeds');
  assert.deepEqual(r.data, { feeds: 12, total: 12 });
});

test('badge works without Paws or Howl connected', async () => {
  const r = await client(freshEnv())('GET', '/api/v1/quick/badge?parts=tasks,feeds,alerts');
  assert.deepEqual(r.data, { tasks: 0, feeds: 0, alerts: 0, total: 0 });
});
