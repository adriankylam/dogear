import test from 'node:test';
import assert from 'node:assert/strict';
import { freshEnv, client } from './helpers.js';
import { clearCollarCache } from '../src/lib/collar.js';
import { fakeCollar } from './fake-collar.js';
import { shapeItem, streamId, shapeWeather } from '../src/hub.js';

const LONG = (n) => 'tag:google.com,2005:reader/item/' + n.toString(16).padStart(16, '0');

// Paws' Google Reader API as the PAWS service binding answers it.
function fakePaws() {
  const calls = [];
  const items = [
    { id: LONG(7), title: 'Hello <b>world</b>', published: 1765600000, alternate: [{ href: 'https://ex.com/a' }], content: { content: '<p>Some <img src="https://ex.com/p.jpg"> words here</p>' }, origin: { streamId: 'feed/3', title: 'Example', htmlUrl: 'https://ex.com' }, categories: ['user/-/state/com.google/reading-list'], author: 'Ann' },
    { id: LONG(8), title: 'Read one', published: 1765500000, content: { content: 'x' }, origin: { streamId: 'feed/3', title: 'Example' }, categories: ['user/-/state/com.google/read', 'user/-/state/com.google/starred'] },
  ];
  const fetch = async (req) => {
    const u = new URL(req.url);
    const body = req.method === 'POST' ? new URLSearchParams(await req.text()) : null;
    calls.push([req.method, u.pathname, u.search, body && body.toString(), req.headers.get('authorization')]);
    const j = (d) => new Response(JSON.stringify(d), { headers: { 'content-type': 'application/json' } });
    if (req.headers.get('authorization')) return new Response('no tokens over the binding', { status: 400 });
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

test('Feeds: Paws over its private binding, no password', async () => {
  const p = fakePaws();
  const env = freshEnv({ PAWS: p });
  const api = client(env);
  let r = await api('GET', '/api/v1/feeds/subs');
  assert.equal(r.status, 200);
  assert.equal(r.data.unread, 1);
  assert.deepEqual(r.data.folders, [{ id: 'label/Tech', name: 'Tech', unread: 1 }]);
  assert.equal(r.data.feeds[0].folder, 'Tech');

  r = await api('GET', '/api/v1/feeds/items?s=all&unread=1');
  assert.equal(r.data.items.length, 1);
  const it = r.data.items[0];
  assert.equal(it.id, '7');
  assert.equal(it.image, 'https://ex.com/p.jpg');
  assert.equal(it.snippet, 'Some words here');
  assert.equal(it.read, false);
  assert.equal(r.data.more, 'o40');
  assert.match(p.calls.at(-1)[2], /xt=user%2F-%2Fstate%2Fcom.google%2Fread/);

  r = await api('POST', '/api/v1/feeds/mark', { ids: ['7'], read: true, starred: true });
  assert.equal(r.status, 200);
  const edits = p.calls.filter((c) => c[1].endsWith('/edit-tag'));
  assert.equal(edits.length, 2);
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

test('Feeds without the PAWS binding say how to connect it', async () => {
  const r = await client(freshEnv())('GET', '/api/v1/feeds/subs');
  assert.equal(r.status, 503);
  assert.equal(r.data.code, 'not_set_up');
});

test('Shopping goes to Chow; Home gathers Kennel, briefing and weather', async () => {
  const kv = new Map([['home:briefing', JSON.stringify({ date: new Intl.DateTimeFormat('en-CA', { timeZone: 'Australia/Melbourne' }).format(new Date()), text: 'Quiet day.\n- You have 2 unread articles in your RSS feed.\n- Consider reading the new post.', at: 'x' })]]);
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

  r = await api('GET', '/api/v1/hub/home');
  assert.equal(r.status, 200);
  assert.equal(r.data.briefing.text, 'Quiet day.');
  assert.equal(r.data.summary.paws.unread, 3);
  assert.ok(r.data.weather.error);
  r = await api('GET', '/api/v1/hub/needs/sites');
  assert.deepEqual(r.data, { part: 'sites', needs: [] });
  r = await api('GET', '/api/v1/hub/needs/evil');
  assert.equal(r.status, 404);
});

test('Home departures come from adrianlam.com over DEPARTURES', async () => {
  const board = { updated: 'x', stale: false, stops: [{ mode: 'train', name: 'Fairfield', toward: 'city', departures: [{ minutes: 4 }] }], disruptions: [] };
  let r = await client(freshEnv({ DEPARTURES: { async board() { return board; } } }))('GET', '/api/v1/hub/departures');
  assert.equal(r.status, 200);
  assert.equal(r.data.stops[0].name, 'Fairfield');
  r = await client(freshEnv({ DEPARTURES: { async board() { return { error: 'Departures need a PTV key', code: 'not_set_up' }; } } }))('GET', '/api/v1/hub/departures');
  assert.equal(r.status, 503);
  assert.equal(r.data.code, 'not_set_up');
  r = await client(freshEnv({ DEPARTURES: { async board() { throw new Error('boom'); } } }))('GET', '/api/v1/hub/departures');
  assert.equal(r.status, 502);
  r = await client(freshEnv({}))('GET', '/api/v1/hub/departures');
  assert.equal(r.status, 503);
});

test('Home heads-up and conditions come from adrianlam.com over DEPARTURES', async () => {
  const heads = { updated: 'x', items: [{ id: 'train:1', kind: 'line', major: true, title: 'No trains', lines: ['Hurstbridge'] }] };
  const local = { air: { advice: 'Good', level: 0 }, uv: { index: 5, word: 'Moderate' }, fire: null, warnings: [] };
  let r = await client(freshEnv({ DEPARTURES: { async board() { return {}; }, async headsUp() { return heads; }, async local() { return local; } } }))('GET', '/api/v1/hub/headsup');
  assert.equal(r.status, 200);
  assert.deepEqual(r.data, { heads, local });
  r = await client(freshEnv({ DEPARTURES: { async board() { return {}; }, async headsUp() { throw new Error('x'); }, async local() { return local; } } }))('GET', '/api/v1/hub/headsup');
  assert.deepEqual(r.data, { heads: null, local });
  r = await client(freshEnv({ DEPARTURES: { async board() { return {}; }, async headsUp() { throw new Error('x'); }, async local() { throw new Error('y'); } } }))('GET', '/api/v1/hub/headsup');
  assert.equal(r.status, 502);
  r = await client(freshEnv({ DEPARTURES: { async board() { return {}; } } }))('GET', '/api/v1/hub/headsup');
  assert.equal(r.status, 503);
});

test('Home heads-up: × hides a transport alert through adrianlam.com', async () => {
  const seen = [];
  const env = freshEnv({ DEPARTURES: { async hideAlert(i) { seen.push(i); return { ok: true, hidden: 1 }; } } });
  let r = await client(env)('POST', '/api/v1/hub/headsup/hide', { id: 'train:1', title: 'Planned works', lines: ['Hurstbridge'] });
  assert.equal(r.status, 200);
  assert.deepEqual(seen, [{ id: 'train:1', title: 'Planned works', lines: ['Hurstbridge'], hidden: true }]);
  r = await client(env)('POST', '/api/v1/hub/headsup/hide', {});
  assert.equal(r.status, 400);
  r = await client(freshEnv({ DEPARTURES: { async board() { return {}; } } }))('POST', '/api/v1/hub/headsup/hide', { id: 'x' });
  assert.equal(r.status, 503);
});

test('invited people cannot reach Home, Feeds or Shopping', async () => {
  clearCollarCache();
  const env = freshEnv({ COLLAR: fakeCollar(), CHOW: fakeChow(), PAWS: fakePaws() });
  const owner = client(env);
  await owner('POST', '/api/v1/spaces', { id: 'sp-family01', name: 'Family' });
  await owner('POST', '/api/v1/spaces/sp-family01/members', { email: 'sam@example.com', name: 'Sam', role: 'editor' });
  const sam = client({ ...env, DEV_EMAIL: undefined, DEV_MEMBER: 'sam@example.com' });
  for (const path of ['/api/v1/hub/home', '/api/v1/hub/departures', '/api/v1/hub/headsup', '/api/v1/hub/headsup/hide', '/api/v1/feeds/subs', '/api/v1/feeds/items', '/api/v1/feeds/img?u=https://x.com/a.png', '/api/v1/shop/lists']) {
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
  const w = shapeWeather({ place: 'Fairfield', now: { temp: 21, feels: 20, text: 'Cloudy', code: 3, is_day: true, wind_kmh: 9 }, today: { max: 25, min: 12, rain_chance: 40 }, hourly: [{ at: '2026-12-13T16:00:00+11:00', temp: 22, rain_chance: 30, code: 61, is_day: false }], days: [{ date: '2026-12-13', max: 25, min: 12, rain_chance: 40, code: 61, text: 'Light rain' }], source: 'x' });
  assert.deepEqual(w.hours[0], { at: '16:00', temp: 22, rain: 30, code: 61, day: false });
  assert.deepEqual(w.today, { max: 25, min: 12, rain: 40 });
  assert.equal(w.now.temp, 21);
  assert.equal(w.now.text, 'Cloudy');
  assert.equal(w.hours[0].temp, 22);
  assert.equal(w.days[0].text, 'Light rain');
});

test('Feeds: one article by id, and list pictures skip tracking pixels', async () => {
  const { fakePaws: rich } = await import('../.github/hub-fakes.mjs');
  const api = client(freshEnv({ PAWS: rich() }));
  let r = await api('GET', '/api/v1/feeds/item/102');
  assert.equal(r.status, 200);
  assert.equal(r.data.item.id, '102');
  assert.equal(r.data.item.image, null); // only the 1x1 pixel in that one
  r = await api('GET', '/api/v1/feeds/item/101');
  assert.match(r.data.item.image, /images\.example\.com/);
  r = await api('GET', '/api/v1/feeds/item/999');
  assert.equal(r.status, 404);
  r = await api('GET', '/api/v1/feeds/item/abc');
  assert.equal(r.status, 404);
});

test('Feed icons come from Paws, 404 when it has none', async () => {
  const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47]);
  const PAWS = { fetch: async (req) => (new URL(req.url).pathname === '/icons/3' ? new Response(png, { headers: { 'content-type': 'image/png' } }) : new Response('No icon', { status: 404 })) };
  const api = client(freshEnv({ PAWS }));
  const res = await api('GET', '/api/v1/feeds/icon/3');
  assert.equal(res.status, 200);
  assert.equal((await api('GET', '/api/v1/feeds/icon/4')).status, 404);
});

test('Parcel alerts: settings and a test alert go to Paws over PawsReader, only known keys', async () => {
  const seen = [];
  const paws = { fetch: async (req) => {
    const u = new URL(req.url);
    const body = req.method === 'GET' ? null : JSON.parse(await req.text());
    seen.push([req.method, u.pathname, body]);
    if (u.pathname === '/parcels/settings') return Response.json({ settings: { notify: 'key', dogear: true, ...(body || {}) }, sounds: [{ id: '', name: 'Howl default' }], dogear: true });
    if (u.pathname === '/parcels/dogear/test') return Response.json({ result: { sent: true } });
    return new Response('Not found', { status: 404 });
  } };
  const api = client(freshEnv({ PAWS: paws }));
  let r = await api('GET', '/api/v1/hub/parcels/settings');
  assert.equal(r.status, 200);
  assert.equal(r.data.settings.notify, 'key');
  r = await api('PUT', '/api/v1/hub/parcels/settings', { notify: 'updates', sound: 'chime', source: 'links', evil: 1 });
  assert.deepEqual(seen.at(-1), ['PUT', '/parcels/settings', { notify: 'updates', sound: 'chime' }], 'source and unknown keys are not sent on');
  r = await api('POST', '/api/v1/hub/parcels/test', { sound: 'bark' });
  assert.equal(r.data.result.sent, true);
  assert.deepEqual(seen.at(-1), ['POST', '/parcels/dogear/test', { sound: 'bark' }]);
  const none = await client(freshEnv())('GET', '/api/v1/hub/parcels/settings');
  assert.equal(none.status, 503);
});

test('Widget: next trains to the city and the weather now, in one answer', async () => {
  const { widgetData, shareUrl } = await import('../src/hub.js');
  const now = Date.parse('2026-12-18T08:00:00Z');
  const at = (m) => new Date(now + m * 60000).toISOString();
  const board = { stale: false, stops: [
    { mode: 'train', name: 'Fairfield', arrivals: 'city', departures: [{ scheduled: at(3) }] },
    { mode: 'train', name: 'Fairfield', toward: 'city', departures: [
      { scheduled: at(-5), line: 'Hurstbridge' },
      { scheduled: at(4), estimated: at(6), platform: '1', destination: 'Flinders Street', line: 'Hurstbridge' },
      { scheduled: at(16), cancelled: true, line: 'Hurstbridge' },
    ] },
  ], disruptions: [{ planned: true, title: 'Buses replace trains Sat', lines: ['Hurstbridge'] }, { title: 'Delays up to 10 min', lines: ['Hurstbridge'] }] };
  const wx = { place: 'Fairfield', now: { temp: 22, feels: 21, code: 2, text: 'Partly cloudy', day: true }, today: { max: 27, min: 14, rain: 30 }, hours: [{ at: '20:00', temp: 21, code: 3, rain: 10, day: true }] };
  const w = widgetData(board, wx, now);
  assert.equal(w.train.stop, 'Fairfield');
  assert.equal(w.train.toward, 'City');
  assert.equal(w.train.departures.length, 2, 'gone trains are left out');
  assert.deepEqual(w.train.departures[0], { at: at(6), live: true, late: 2, cancelled: false, platform: '1', destination: 'Flinders Street', line: 'Hurstbridge' });
  assert.equal(w.train.departures[1].cancelled, true);
  assert.equal(w.train.disruption, 'Delays up to 10 min');
  assert.equal(w.back.from, 'City', 'trains home come from the arrivals stop');
  assert.equal(w.back.departures.length, 1);
  assert.equal(w.back.departures[0].at, at(3));
  assert.equal(w.weather.temp, 22);
  assert.equal(w.weather.max, 27);
  assert.equal(w.weather.hours.length, 1);
  assert.equal(w.weather.rainSoon, false);
  assert.equal(w.sites, undefined, 'no dot without Kennel');
  const w2 = widgetData(board, { ...wx, hours: [{ temp: 18, code: 2, rain: 10 }, { temp: 17, code: 61, rain: 60 }] }, now, { sites: [{ up: true }, { up: false }, { up: true }] });
  assert.equal(w2.weather.rainSoon, true);
  assert.deepEqual(w2.sites, { total: 3, down: 1 });
  const bad = widgetData({ error: 'Departures need a PTV key' }, null, now);
  assert.equal(bad.train.error, 'Departures need a PTV key');
  assert.equal(bad.weather, null);
  assert.equal(shareUrl('https://ex.com/a?b=1'), 'https://ex.com/a?b=1');
  assert.equal(shareUrl('javascript:alert(1)'), null);
  assert.equal(shareUrl('file:///etc/passwd'), null);
});

test('Widget route works without departures or weather', async () => {
  const r = await client(freshEnv({}))('GET', '/api/v1/hub/widget');
  assert.equal(r.status, 200);
  assert.ok(r.data.train.error);
});

test('Share button sends a page to Paws or Scout over their bindings', async () => {
  const sent = [];
  const env = freshEnv({
    PAWS: { fetch: async () => new Response('x'), async save(x) { sent.push(['paws', x]); return { ok: true, id: 9, created: true, title: 'A page' }; } },
    SCOUT: { async clip(x) { sent.push(['scout', x]); return { ok: true, id: 'p1', url: 'https://scout.adrianlam.com/books/inbox/page/p1', book: 'Inbox' }; } },
  });
  const api = client(env);
  let r = await api('POST', '/api/v1/hub/share', { to: 'paws', url: 'https://ex.com/a', title: ' A page ' });
  assert.equal(r.status, 201);
  assert.equal(r.data.id, 9);
  assert.deepEqual(sent[0], ['paws', { url: 'https://ex.com/a', title: 'A page', note: '' }]);
  r = await api('POST', '/api/v1/hub/share', { to: 'scout', url: 'https://ex.com/a', title: 'A page', text: 'quote', note: 'why' });
  assert.equal(r.status, 201);
  assert.equal(r.data.book, 'Inbox');
  assert.deepEqual(sent[1], ['scout', { url: 'https://ex.com/a', title: 'A page', text: 'quote', note: 'why' }]);
  r = await api('POST', '/api/v1/hub/share', { to: 'paws', url: 'javascript:alert(1)' });
  assert.equal(r.status, 400);
  r = await api('POST', '/api/v1/hub/share', { to: 'elsewhere', url: 'https://ex.com' });
  assert.equal(r.status, 400);
  r = await client(freshEnv({}))('POST', '/api/v1/hub/share', { to: 'scout', url: 'https://ex.com' });
  assert.equal(r.status, 503);
  r = await client(freshEnv({ PAWS: { async save() { return { ok: false, status: 409, code: 'too_many', error: 'Paws keeps at most 5000 saved articles.' }; } } }))('POST', '/api/v1/hub/share', { to: 'paws', url: 'https://ex.com' });
  assert.equal(r.status, 409);
});
