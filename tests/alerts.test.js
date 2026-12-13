import test from 'node:test';
import assert from 'node:assert/strict';
import { freshEnv, client } from './helpers.js';
import { handle } from '../src/worker.js';
import { clearCollarCache } from '../src/lib/collar.js';
import { fakeCollar } from './fake-collar.js';

// Howl's HowlApp entrypoint as the HOWL service binding answers it.
function fakeHowl() {
  const calls = [];
  return {
    calls,
    async fetch(req) {
      const u = new URL(req.url);
      calls.push({ method: req.method, path: u.pathname, search: u.search, person: req.headers.get('x-howl-person'), body: req.method === 'GET' ? null : await req.text() });
      if (u.pathname === '/api/v1/i/abc.def') return new Response('PNG', { headers: { 'content-type': 'image/png' } });
      return new Response(JSON.stringify({ ok: true, path: u.pathname }), { headers: { 'content-type': 'application/json' } });
    },
  };
}

function app(env, token) {
  return async (method, path, body) => {
    const headers = { authorization: `Bearer ${token}` };
    const init = { method, headers };
    if (body !== undefined) { init.body = JSON.stringify(body); headers['content-type'] = 'application/json'; }
    const res = await handle(new Request('https://dogear.example' + path, init), env, {});
    return { status: res.status, data: await res.json().catch(() => null) };
  };
}

test('the Alerts screen reaches Howl over the binding', async () => {
  const HOWL = fakeHowl();
  const env = freshEnv({ HOWL });
  const api = client(env);
  let r = await api('GET', '/api/v1/alerts/messages?before=9&q=disk');
  assert.equal(r.status, 200);
  assert.deepEqual(HOWL.calls.at(-1), { method: 'GET', path: '/api/v1/messages', search: '?before=9&q=disk', person: null, body: null });
  r = await api('POST', '/api/v1/alerts/messages/12/ack', { device: 'web' });
  assert.equal(r.data.path, '/api/v1/messages/12/ack');
  assert.equal(HOWL.calls.at(-1).body, '{"device":"web"}');
  r = await api('GET', '/api/v1/alerts/i/abc.def');
  assert.equal(r.headers.get('content-type'), 'image/png');
});

test('the iPhone signs up for push with its device token', async () => {
  const HOWL = fakeHowl();
  const env = freshEnv({ HOWL });
  const { data } = await client(env)('POST', '/api/v1/devices', { name: 'iPhone' });
  const r = await app(env, data.token)('POST', '/api/app/v1/alerts/devices/ios', { token: 'ab'.repeat(32), name: 'iPhone', env: 'production' });
  assert.equal(r.status, 200);
  assert.equal(HOWL.calls.at(-1).path, '/api/v1/devices/ios');
});

test('no Howl binding: a clear message', async () => {
  const r = await client(freshEnv())('GET', '/api/v1/alerts/overview');
  assert.equal(r.status, 503);
  assert.equal(r.data.code, 'not_set_up');
});

test('invited people reach Howl as themselves', async () => {
  clearCollarCache();
  const HOWL = fakeHowl();
  const env = freshEnv({ COLLAR: fakeCollar(), HOWL });
  const owner = client(env);
  await owner('POST', '/api/v1/spaces', { id: 'sp-family01', name: 'Family' });
  await owner('POST', '/api/v1/spaces/sp-family01/members', { email: 'sam@example.com', name: 'Sam', role: 'editor' });
  await owner('GET', '/api/v1/alerts/overview');
  assert.equal(HOWL.calls.at(-1).person, null);
  const sam = client({ ...env, DEV_EMAIL: undefined, DEV_MEMBER: 'sam@example.com' });
  clearCollarCache();
  const r = await sam('GET', '/api/v1/alerts/overview');
  assert.equal(r.status, 200);
  assert.equal(HOWL.calls.at(-1).person, 'sam@example.com');
  // The icon badge counts Sam's own alerts.
  await sam('GET', '/api/v1/quick/badge?parts=alerts');
  assert.equal(HOWL.calls.at(-1).path, '/api/v1/pending');
  assert.equal(HOWL.calls.at(-1).person, 'sam@example.com');
});
