import test from 'node:test';
import assert from 'node:assert/strict';
import { freshEnv, client } from './helpers.js';
import { clearCollarCache } from '../src/lib/collar.js';
import { fakeCollar } from './fake-collar.js';
import { shapeItem, streamId, shapeWeather } from '../src/hub.js';

const LONG = (n) => 'tag:google.com,2005:reader/item/' + n.toString(16).padStart(16, '0');

// Paws' Google Reader API as the PAWS service binding answers it.
function fakePaws({ password = 'pw-1' } = {}) {
  const calls = [];
  let issued = 0;
  const items = [
    { id: LONG(7), title: 'Hello <b>world</b>', published: 1765600000, alternate: [{ href: 'https://ex.com/a' }], content: { content: '<p>Some <img src="https://ex.com/p.jpg"> words here</p>' }, origin: { streamId: 'feed/3', title: 'Example', htmlUrl: 'https://ex.com' }, categories: ['user/-/state/com.google/reading-list'], author: 'Ann' },
    { id: LONG(8), title: 'Read one', published: 1765500000, content: { content: 'x' }, origin: { streamId: 'feed/3', title: 'Example' }, categories: ['user/-/state/com.google/read', 'user/-/state/com.google/starred'] },
  ];
  const fetch = async (req) => {
    const u = new URL(req.url);
    const body = req.method === 'POST' ? new URLSearchParams(await req.text()) : null;
    calls.push([req.method, u.pathname, u.search, body && body.toString(), req.headers.get('authorization')]);
    const j = (d) => new Response(JSON.stringify(d), { headers: { 'content-type': 'application/json' } });
    if (u.pathname.endsWith('/accounts/ClientLogin')) return body.get('Passwd') === password ? j({ Auth: `tok${++issued}` }) : new Response('no', { status: 401 });
    if (req.headers.get('authorization') !== `GoogleLogin auth=tok${issued}`) return new Response('Unauthorized', { status: 401 });
    const api = u.pathname.replace('/api/greader/reader/api/0', '');
    if (api === '/subscription/list') return j({ subscriptions: [{ id: 'feed/3', title: 'Example', url: 'https://ex.com/feed', htmlUrl: 'https://ex.com', categories: [{ id: 'user/-/label/Tech', label: 'Tech' }] }] });
    if (api === '/tag/list') return j({ tags: [{ id: 'user/-/state/com.google/starred' }, { id: 'user/-/label/Tech', type: 'folder' }] });
    if (api === '/unread-count') return j({ unreadcounts: [{ id: 'feed/3', count: 1 }, { id: 'user/-/label/Tech', count: 1 }, { id: 'user/-/state/com.google/reading-list', count: 1 }] });
    if (api.startsWith('/stream/contents/')) return j({ items: u.searchParams.get('xt') ? items.slice(0, 1) : items, continuation: 'o40' });
    return new Response('OK', { headers: { 'content-type': 'text/plain' } });
  };
  return { fetch, calls };
}

function fakeChow() {
  const items = [{ id: 'i1', text: 'Milk', note: '', checked: false, aisle: 'Dairy' }];
  return {
    async lists() { return { ok: true, lists: [{ id: 'L1', name: 'Groceries', household: 'Home', open: items.filter((i) => !i.checked).length, rev: 1 }] }; },
    async list(id) { return id === 'L1' ? { ok: true, list: { id, name: 'Groceries', rev: 1 }, aisles: ['Dairy'], items } : { ok: false, status: 404, code: 'not_found', error: 'No such list' }; },
    async rev() { return { ok: true, rev: 1 }; },
    async add(id, text) { items.push({ id: 'i2', text, checked: false }); return this.list(id); },
    async tick(id, checked) { items.find((i) => i.id === id).checked = checked; return { ok: true, id, checked }; },
    async remove(id) { return { ok: true, id, gone: true }; },
  };
}

test('Feeds: signs in to Paws once, keeps the token, re-signs in after a 401', async () => {
  const p = fakePaws();
  const env = freshEnv({ PAWS: p, PAWS_APP_PASSWORD: 'pw-1' });
  const api = client(env);
  let r = await api('GET', '/api/v1/feeds/subs');
  assert.equal(r.status, 200);
  assert.equal(r.data.unread, 1);
  assert.deepEqual(r.data.folders, [{ id: 'label/Tech', name: 'Tech', unread: 1 }]);
  assert.equal(r.data.feeds[0].folder, 'Tech');
  assert.equal(p.calls.filter((c) => c[1].endsWith('ClientLogin')).length, 1);

  r = await api('GET', '/api/v1/feeds/items?s=all&unread=1');
  assert.equal(r.data.items.length, 1);
  const it = r.data.items[0];
  assert.equal(it.id, '7');
  assert.equal(it.image, 'https://ex.com/p.jpg');
  assert.equal(it.snippet, 'Some words here');
  assert.equal(it.read, false);
  assert.equal(r.data.more, 'o40');
  assert.match(p.calls.at(-1)[2], /xt=user%2F-%2Fstate%2Fcom.google%2Fread/);
  assert.equal(p.calls.filter((c) => c[1].endsWith('ClientLogin')).length, 1);

  // Paws forgot the token (device re-made): one new sign-in, then the call goes through.
  await env.DB.prepare(`UPDATE meta SET value = 'stale' WHERE key = 'paws_token'`).run();
  r = await api('POST', '/api/v1/feeds/mark', { ids: ['7'], read: true, starred: true });
  assert.equal(r.status, 200);
  // The first try with the stale token, then read and starred with the new one.
  const edits = p.calls.filter((c) => c[1].endsWith('/edit-tag') && c[4] !== 'GoogleLogin auth=stale');
  assert.equal(edits.length, 2);
  assert.equal(p.calls.filter((c) => c[1].endsWith('ClientLogin')).length, 2);
  assert.match(edits[0][3], /i=tag%3Agoogle.com%2C2005%3Areader%2Fitem%2F0000000000000007/);

  r = await api('POST', '/api/v1/feeds/mark-all', { s: 'label/Tech', before: 1765600000000 });
  assert.equal(r.status, 200);
  assert.match(p.calls.at(-1)[3], /s=user%2F-%2Flabel%2FTech&ts=1765600000000000/);

  r = await api('POST', '/api/v1/feeds/subscribe', { url: 'https://new.example.com', folder: 'Tech' });
  assert.equal(r.status, 201);
  r = await api('POST', '/api/v1/feeds/subscribe', { url: 'javascript:alert(1)' });
  assert.equal(r.status, 400);
  r = await api('GET', '/api/v1/feeds/items?s=bogus');
  assert.equal(r.status, 400);
});

test('Feeds: a wrong app password and a missing one say so', async () => {
  let r = await client(freshEnv({ PAWS: fakePaws() }))('GET', '/api/v1/feeds/subs');
  assert.equal(r.status, 503);
  assert.equal(r.data.code, 'not_set_up');
  r = await client(freshEnv({ PAWS: fakePaws(), PAWS_APP_PASSWORD: 'nope' }))('GET', '/api/v1/feeds/subs');
  assert.equal(r.status, 502);
  assert.equal(r.data.code, 'paws_password');
});

test('Shopping goes to Chow; Home gathers Kennel, briefing and weather', async () => {
  const kv = new Map([['home:briefing', JSON.stringify({ date: new Intl.DateTimeFormat('en-CA', { timeZone: 'Australia/Melbourne' }).format(new Date()), text: 'Quiet day.', at: 'x' })]]);
  const env = freshEnv({
    CHOW: fakeChow(),
    KENNEL: { async summary() { return { paws: { unread: 3 }, meals: { meals: [] } }; }, async todayNeeds(part) { return { part, needs: [] }; } },
    HOME: { async get(k, t) { const v = kv.get(k); return v && t === 'json' ? JSON.parse(v) : v || null; } },
  });
  const api = client(env);
  let r = await api('GET', '/api/v1/shop/lists');
  assert.equal(r.data.lists[0].name, 'Groceries');
  r = await api('POST', '/api/v1/shop/lists/L1/items', { text: 'Eggs' });
  assert.equal(r.status, 201);
  assert.equal(r.data.items.length, 2);
  r = await api('PUT', '/api/v1/shop/items/i1', { checked: true });
  assert.equal(r.data.checked, true);
  r = await api('GET', '/api/v1/shop/lists/nope');
  assert.equal(r.status, 404);

  const realFetch = globalThis.fetch;
  globalThis.fetch = async () => new Response('down', { status: 503 });
  try {
    r = await api('GET', '/api/v1/hub/home');
  } finally { globalThis.fetch = realFetch; }
  assert.equal(r.status, 200);
  assert.equal(r.data.briefing.text, 'Quiet day.');
  assert.equal(r.data.summary.paws.unread, 3);
  assert.ok(r.data.weather.error);
  r = await api('GET', '/api/v1/hub/needs/sites');
  assert.deepEqual(r.data, { part: 'sites', needs: [] });
  r = await api('GET', '/api/v1/hub/needs/evil');
  assert.equal(r.status, 404);
});

test('invited people cannot reach Home, Feeds or Shopping', async () => {
  clearCollarCache();
  const env = freshEnv({ COLLAR: fakeCollar(), CHOW: fakeChow(), PAWS: fakePaws(), PAWS_APP_PASSWORD: 'pw-1' });
  const owner = client(env);
  await owner('POST', '/api/v1/spaces', { id: 'sp-family01', name: 'Family' });
  await owner('POST', '/api/v1/spaces/sp-family01/members', { email: 'sam@example.com', name: 'Sam', role: 'editor' });
  const sam = client({ ...env, DEV_EMAIL: undefined, DEV_MEMBER: 'sam@example.com' });
  for (const path of ['/api/v1/hub/home', '/api/v1/feeds/subs', '/api/v1/feeds/items', '/api/v1/feeds/img?u=https://x.com/a.png', '/api/v1/shop/lists']) {
    clearCollarCache();
    const r = await sam('GET', path);
    assert.equal(r.status, 403, path);
    assert.equal(r.data.code, 'owner_only');
  }
});

test('helpers: stream ids, item shape, weather shape', () => {
  assert.equal(streamId('label/Tech'), 'user/-/label/Tech');
  assert.equal(streamId('feed/12'), 'feed/12');
  assert.equal(streamId('feed/x'), null);
  assert.equal(streamId('../x'), null);
  const it = shapeItem({ id: LONG(255), title: '', content: { content: '' }, enclosure: [{ href: 'https://ex.com/a.mp3', type: 'audio/mpeg' }], categories: [] });
  assert.equal(it.id, '255');
  assert.equal(it.title, '(no title)');
  assert.equal(it.audio, 'https://ex.com/a.mp3');
  const w = shapeWeather({ current: { time: '2026-12-13T15:00', temperature_2m: 21.4, weather_code: 3, is_day: 1 }, hourly: { time: ['2026-12-13T15:00', '2026-12-13T16:00'], temperature_2m: [21, 22], weather_code: [3, 61] }, daily: { time: ['2026-12-13'], temperature_2m_max: [24.6], temperature_2m_min: [12.2], weather_code: [61] } });
  assert.equal(w.now.temp, 21);
  assert.equal(w.now.text, 'Cloudy');
  assert.equal(w.hours[0].temp, 22);
  assert.equal(w.days[0].text, 'Light rain');
});

test('Feeds: one article by id, and list pictures skip tracking pixels', async () => {
  const { fakePaws: rich } = await import('../.github/hub-fakes.mjs');
  const api = client(freshEnv({ PAWS: rich(), PAWS_APP_PASSWORD: 'x' }));
  let r = await api('GET', '/api/v1/feeds/item/102');
  assert.equal(r.status, 200);
  assert.equal(r.data.item.id, '102');
  assert.equal(r.data.item.image, null); // only the 1x1 pixel in that one
  r = await api('GET', '/api/v1/feeds/item/100');
  assert.match(r.data.item.image, /images\.example\.com/);
  r = await api('GET', '/api/v1/feeds/item/999');
  assert.equal(r.status, 404);
  r = await api('GET', '/api/v1/feeds/item/abc');
  assert.equal(r.status, 404);
});
