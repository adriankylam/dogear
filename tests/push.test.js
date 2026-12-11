import test from 'node:test';
import assert from 'node:assert/strict';
import { freshEnv, client } from './helpers.js';
import { encryptPayload, b64u, sendPush, vapidKeys } from '../src/push.js';
import { Reminders } from '../src/reminders.js';
import { ensureSchema } from '../src/db.js';

// The browser side of RFC 8291, to check what the Worker sends can be read.
async function browserKeys() {
  const pair = await crypto.subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, true, ['deriveBits']);
  const pub = new Uint8Array(await crypto.subtle.exportKey('raw', pair.publicKey));
  const auth = crypto.getRandomValues(new Uint8Array(16));
  return { pair, sub: { endpoint: 'https://fcm.googleapis.com/fcm/send/abc', p256dh: b64u.encode(pub), auth: b64u.encode(auth) }, pub, auth };
}
async function hkdf(salt, ikm, info, n) {
  const key = await crypto.subtle.importKey('raw', ikm, 'HKDF', false, ['deriveBits']);
  return new Uint8Array(await crypto.subtle.deriveBits({ name: 'HKDF', hash: 'SHA-256', salt, info }, key, n * 8));
}
async function decrypt(body, { pair, pub, auth }) {
  const salt = body.slice(0, 16);
  const idlen = body[20];
  const asPub = body.slice(21, 21 + idlen);
  const sealed = body.slice(21 + idlen);
  const asKey = await crypto.subtle.importKey('raw', asPub, { name: 'ECDH', namedCurve: 'P-256' }, false, []);
  const shared = new Uint8Array(await crypto.subtle.deriveBits({ name: 'ECDH', public: asKey }, pair.privateKey, 256));
  const e = new TextEncoder();
  const ikm = await hkdf(auth, shared, new Uint8Array([...e.encode('WebPush: info\0'), ...pub, ...asPub]), 32);
  const cek = await hkdf(salt, ikm, e.encode('Content-Encoding: aes128gcm\0'), 16);
  const nonce = await hkdf(salt, ikm, e.encode('Content-Encoding: nonce\0'), 12);
  const key = await crypto.subtle.importKey('raw', cek, 'AES-GCM', false, ['decrypt']);
  const plain = new Uint8Array(await crypto.subtle.decrypt({ name: 'AES-GCM', iv: nonce }, key, sealed));
  return new TextDecoder().decode(plain.slice(0, plain.lastIndexOf(2)));
}

test('push messages are encrypted for the browser and signed with VAPID', async () => {
  const env = freshEnv();
  await ensureSchema(env.DB);
  const b = await browserKeys();
  const body = await encryptPayload(b.sub, '{"title":"Hi"}');
  assert.equal(await decrypt(body, b), '{"title":"Hi"}');
  let sent;
  const r = await sendPush(env.DB, b.sub, { title: 'Milk' }, { fetchFn: async (url, init) => { sent = { url, init }; return new Response('', { status: 201 }); } });
  assert.equal(r, 'ok');
  assert.equal(await decrypt(sent.init.body, b), '{"title":"Milk"}');
  const keys = await vapidKeys(env.DB);
  const m = /^vapid t=([^.]+)\.([^.]+)\.([^,]+), k=(.+)$/.exec(sent.init.headers.authorization);
  assert.ok(m);
  assert.equal(m[4], keys.pub);
  const claims = JSON.parse(new TextDecoder().decode(b64u.decode(m[2])));
  assert.equal(claims.aud, 'https://fcm.googleapis.com');
  const pubKey = await crypto.subtle.importKey('raw', b64u.decode(keys.pub), { name: 'ECDSA', namedCurve: 'P-256' }, false, ['verify']);
  assert.ok(await crypto.subtle.verify({ name: 'ECDSA', hash: 'SHA-256' }, pubKey, b64u.decode(m[3]), new TextEncoder().encode(`${m[1]}.${m[2]}`)));
  // The key pair is made once.
  assert.deepEqual(await vapidKeys(env.DB), keys);
});

test('subscriptions and the reminder clock', async () => {
  const env = freshEnv();
  const api = client(env);
  const b = await browserKeys();
  let r = await api('POST', '/api/v1/push/subscribe', { subscription: { endpoint: 'https://evil.example/push', keys: { p256dh: b.sub.p256dh, auth: b.sub.auth } } });
  assert.equal(r.status, 400);
  r = await api('POST', '/api/v1/push/subscribe', { subscription: { endpoint: b.sub.endpoint, keys: { p256dh: b.sub.p256dh, auth: b.sub.auth } }, name: 'Laptop' });
  assert.equal(r.status, 200);

  // A fake Durable Object state with an alarm.
  const store = new Map();
  let alarm = null;
  const state = { storage: { get: async (k) => store.get(k), put: async (k, v) => { store.set(k, v); }, setAlarm: async (t) => { alarm = t; }, deleteAlarm: async () => { alarm = null; } } };
  const rem = new Reminders(state, env);
  const soon = Date.now() + 60000;
  await api('POST', '/api/v1/tasks/batch', { tasks: [
    { id: 'taskrem001', title: 'Call Mum', pos: 'V', due: '2026-12-12', time: '17:00', remind_at: soon },
    { id: 'taskrem002', title: 'Done already', pos: 'W', due: '2026-12-12', time: '09:00', remind_at: soon - 1000, done_at: Date.now() },
  ] });
  await rem.fetch(new Request('https://reminders/kick'));
  assert.equal(alarm, soon);

  // Ring it after the time: one push for the open task, none for the done one.
  const sent = [];
  globalThis.fetchBackup = globalThis.fetch;
  globalThis.fetch = async (url, init) => { sent.push(await decrypt(init.body, b)); return new Response('', { status: 201 }); };
  try {
    const realNow = Date.now;
    Date.now = () => soon + 1000;
    await rem.alarm();
    Date.now = realNow;
  } finally { globalThis.fetch = globalThis.fetchBackup; }
  assert.equal(sent.length, 1);
  assert.equal(JSON.parse(sent[0]).title, 'Call Mum');
  assert.equal(alarm, null); // nothing else to remind
});
