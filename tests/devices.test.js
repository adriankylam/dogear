import test from 'node:test';
import assert from 'node:assert/strict';
import { freshEnv, client } from './helpers.js';
import { handle } from '../src/worker.js';

// A request from the phone app: no Access, no origin, a bearer token.
function app(env, token) {
  return async (method, path, body) => {
    const headers = token ? { authorization: `Bearer ${token}` } : {};
    const init = { method, headers };
    if (body !== undefined) { init.body = JSON.stringify(body); headers['content-type'] = 'application/json'; }
    const res = await handle(new Request(`https://dogear.example${path}`, init), env, {});
    return { status: res.status, data: await res.json().catch(() => null) };
  };
}

test('a phone nobody used for 90 days has to be linked again', async () => {
  const env = freshEnv();
  const { token, device } = (await client(env)('POST', '/api/v1/devices', { name: 'Old iPhone' })).data;
  const used = (days) => env.DB.prepare('UPDATE devices SET last_used_at = ? WHERE id = ?').bind(Date.now() - days * 86400e3, device.id).run();
  await used(80);
  assert.equal((await app(env, token)('GET', '/api/app/v1/tree')).status, 200);
  await used(91);
  assert.equal((await app(env, token)('GET', '/api/app/v1/tree')).status, 401);
  assert.equal((await client(env)('GET', '/api/v1/devices')).data.devices.length, 0);
});

test('link a device, use it, remove it', async () => {
  const env = freshEnv();
  const web = client(env);
  let r = await web('POST', '/api/v1/devices', { name: "Adrian's iPhone" });
  assert.equal(r.status, 201);
  const { token, device, pair } = r.data;
  assert.match(token, /^dg1_[A-Za-z0-9]{40}$/);
  assert.match(pair, /^dogear:\/\/pair\?server=http%3A%2F%2Flocalhost&token=dg1_/);
  // Only the hash is stored.
  const row = await env.DB.prepare('SELECT hash FROM devices WHERE id = ?').bind(device.id).first();
  assert.notEqual(row.hash, token);
  assert.equal(row.hash.length, 64);

  const phone = app(env, token);
  r = await phone('POST', '/api/app/v1/pages', { id: 'phonepage01', title: 'From the phone' });
  assert.equal(r.status, 201);
  r = await phone('GET', '/api/app/v1/tree');
  assert.equal(r.status, 200);
  assert.ok(r.data.pages.some((p) => p.title === 'From the phone'));
  // The web sees it too, and last_used_at was recorded.
  r = await web('GET', '/api/v1/devices');
  assert.equal(r.data.devices.length, 1);
  assert.ok(r.data.devices[0].last_used_at > 0);
  assert.equal(r.data.devices[0].hash, undefined);

  // A device can't list or make more devices.
  r = await phone('GET', '/api/app/v1/devices');
  assert.equal(r.status, 404);
  r = await phone('POST', '/api/app/v1/devices', { name: 'x' });
  assert.equal(r.status, 404);

  // Wrong or missing tokens.
  r = await app(env, 'dg1_' + 'a'.repeat(40))('GET', '/api/app/v1/tree');
  assert.equal(r.status, 401);
  assert.equal(r.data.error.code ?? r.data.code, 'device_signin');
  r = await app(env, null)('GET', '/api/app/v1/tree');
  assert.equal(r.status, 401);
  // The /api/v1 routes still need Access, even with a valid device token.
  r = await phone('GET', '/api/v1/tree');
  assert.equal(r.status, 401);

  // Removing the device signs it out at once.
  r = await web('DELETE', `/api/v1/devices/${device.id}`);
  assert.equal(r.status, 200);
  r = await phone('GET', '/api/app/v1/tree');
  assert.equal(r.status, 401);
});

test('device limit', async () => {
  const env = freshEnv();
  const web = client(env);
  for (let i = 0; i < 20; i++) assert.equal((await web('POST', '/api/v1/devices', { name: `d${i}` })).status, 201);
  const r = await web('POST', '/api/v1/devices', { name: 'one more' });
  assert.equal(r.status, 409);
});
