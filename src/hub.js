// Dogear's Home, Feeds and Shopping tabs: the owner's dashboard, Paws feeds and Satchel's
// shopping lists, read over service bindings (nothing here goes over the internet except
// the weather and feed pictures). Only the owner reaches these routes: they are not in
// worker.js MEMBER_PATHS, so invited people get 403 owner_only.
//
//   Home      KENNEL (kennel KennelHome) summary + "needs you", HOME KV (the homepage's
//             daily briefing, read only), weather for Fairfield VIC from Open-Meteo,
//             DEPARTURES (adrianlam-com HomeDepartures) PTV departures and disruptions.
//   Feeds     PAWS (paws PawsReader: its Google Reader API, the same one Reeder uses, over a
//             private service binding, so no password).
//   Shopping  CHOW (chow ChowShop).
import { json, error } from './lib/http.js';
import { safeFetch } from './lib/net.js';

const TZ = 'Australia/Melbourne';
const HOME_PLACE = { place: 'Fairfield', region: 'Victoria', lat: -37.779, lon: 145.017 };
const NEED_PARTS = ['sites', 'security', 'domains', 'repos', 'usage', 'backups', 'ci', 'tests'];
const PAWS = 'https://paws.adrianlam.com/api/greader';
const R = 'user/-/state/com.google/';
const LONG_ID = 'tag:google.com,2005:reader/item/';

async function readBody(req) { try { return await req.json(); } catch { return {}; } }
const notSetUp = (what, how) => error(503, 'not_set_up', `${what} is not connected yet: ${how}`);
async function timed(p, ms, label) {
  let t;
  try { return await Promise.race([p, new Promise((_, no) => { t = setTimeout(() => no(new Error(`${label} took too long`)), ms); })]); }
  finally { clearTimeout(t); }
}

// ---------- Weather (Open-Meteo, BOM's ACCESS-G model with gaps filled from best match) ----------
const WMO = { 0: 'Clear', 1: 'Mostly clear', 2: 'Partly cloudy', 3: 'Cloudy', 45: 'Fog', 48: 'Fog', 51: 'Light drizzle', 53: 'Drizzle', 55: 'Heavy drizzle', 56: 'Freezing drizzle', 57: 'Freezing drizzle', 61: 'Light rain', 63: 'Rain', 65: 'Heavy rain', 66: 'Freezing rain', 67: 'Freezing rain', 71: 'Light snow', 73: 'Snow', 75: 'Heavy snow', 77: 'Snow grains', 80: 'Showers', 81: 'Showers', 82: 'Heavy showers', 85: 'Snow showers', 86: 'Snow showers', 95: 'Thunderstorm', 96: 'Thunderstorm, hail', 99: 'Thunderstorm, hail' };
export const weatherText = (code, isDay = 1) => (code === 0 || code === 1) && !isDay ? (code ? 'Mostly clear night' : 'Clear night') : WMO[code] || null;
const fill = (a, b) => (Array.isArray(a) ? a.map((x, i) => fill(x, Array.isArray(b) ? b[i] : undefined))
  : a && typeof a === 'object' ? Object.fromEntries(Object.entries(a).map(([k, v]) => [k, fill(v, b && typeof b === 'object' ? b[k] : undefined)]))
    : a == null && b != null ? b : a);

export function shapeWeather(w) {
  const c = w.current, d = w.daily, h = w.hourly || { time: [] };
  const r = (v) => (v == null ? null : Math.round(v));
  let i0 = h.time.findIndex((t) => t.slice(0, 13) >= String(c.time || '').slice(0, 13));
  if (i0 < 0) i0 = 0;
  return {
    place: HOME_PLACE.place,
    now: { temp: r(c.temperature_2m), feels: r(c.apparent_temperature), code: c.weather_code ?? null, text: weatherText(c.weather_code, c.is_day), day: !!c.is_day, wind: r(c.wind_speed_10m) },
    today: { max: r(d.temperature_2m_max[0]), min: r(d.temperature_2m_min[0]), rain: r((d.precipitation_probability_max || [])[0]) },
    hours: h.time.slice(i0 + 1, i0 + 13).map((t, k) => { const i = i0 + 1 + k; return { at: t.slice(11, 16), temp: r(h.temperature_2m[i]), rain: r((h.precipitation_probability || [])[i]), code: (h.weather_code || [])[i] ?? null, day: !!((h.is_day || [])[i] ?? 1) }; }),
    days: (d.time || []).slice(0, 6).map((date, i) => ({ date, max: r(d.temperature_2m_max[i]), min: r(d.temperature_2m_min[i]), rain: r((d.precipitation_probability_max || [])[i]), code: (d.weather_code || [])[i] ?? null, text: weatherText((d.weather_code || [])[i]) })),
    source: 'Bureau of Meteorology ACCESS-G model via Open-Meteo.com (CC BY 4.0)',
  };
}

export async function weather(fetchFn = fetch) {
  const url = (model) => `https://api.open-meteo.com/v1/forecast?latitude=${HOME_PLACE.lat}&longitude=${HOME_PLACE.lon}&timezone=${encodeURIComponent(TZ)}&forecast_days=6${model ? `&models=${model}` : ''}`
    + '&current=temperature_2m,apparent_temperature,weather_code,is_day,wind_speed_10m&hourly=temperature_2m,precipitation_probability,weather_code,is_day'
    + '&daily=temperature_2m_max,temperature_2m_min,precipitation_probability_max,weather_code';
  const get = async (u) => { const res = await fetchFn(u, { cf: { cacheTtl: 600, cacheEverything: true } }); if (!res.ok) throw new Error(`weather ${res.status}`); const w = await res.json(); if (!w.current || !w.daily) throw new Error('bad weather'); return shapeWeather(w); };
  const [bom, best] = await Promise.all([get(url('bom_access_global')).catch(() => null), get(url()).catch(() => null)]);
  if (!bom && !best) throw new Error('No weather right now');
  // The current reading comes from best match (station-blended); BOM's coarse model can lag
  // badly (Adrian, 13 Dec: the header must show the temperature now).
  return bom ? (best ? { ...fill(bom, best), now: best.now } : bom) : { ...best, source: 'Weather data by Open-Meteo.com (CC BY 4.0)' };
}

// ---------- Paws (Google Reader API) ----------
// PAWS is bound to Paws' PawsReader entrypoint: the same API Reeder uses, but over a service
// binding that only Adrian's Workers can reach, so there is no password or token.
export function paws(env, { fetchFn } = {}) {
  const send = fetchFn || ((req) => env.PAWS.fetch(req));
  async function call(path, { form, query } = {}) {
    const qs = query ? `?${query}` : '';
    const init = { method: form ? 'POST' : 'GET', headers: {} };
    if (form) { init.body = form; init.headers['content-type'] = 'application/x-www-form-urlencoded'; }
    const res = await send(new Request(`${PAWS}/reader/api/0${path}${qs}`, init));
    if (res.status === 429) { const e = new Error('Paws is busy; try again in a minute'); e.status = 429; throw e; }
    if (!res.ok) { const e = new Error(`Paws answered ${res.status}`); e.status = res.status === 404 ? 404 : 502; throw e; }
    return (res.headers.get('content-type') || '').includes('json') ? res.json() : res.text();
  }
  return { call };
}

const shortId = (id) => String(id).startsWith(LONG_ID) ? String(parseInt(String(id).slice(LONG_ID.length), 16)) : String(id);
const longId = (id) => LONG_ID + Number(id).toString(16).padStart(16, '0');
// The first real picture: tracking pixels (1x1, "pixel", feedburner) are skipped.
const firstImage = (html) => {
  for (const m of String(html || '').matchAll(/<img\b[^>]*>/gi)) {
    const tag = m[0];
    const src = /\ssrc=["']([^"']+)["']/i.exec(tag);
    if (!src || !/^https?:/i.test(src[1])) continue;
    const w = /\swidth=["']?(\d+)/i.exec(tag), hh = /\sheight=["']?(\d+)/i.exec(tag);
    if ((w && +w[1] < 40) || (hh && +hh[1] < 40) || /pixel|feedburner|\/stats?\b|tracking|\.gif(\?|$)/i.test(src[1])) continue;
    return src[1];
  }
  return null;
};
const textOf = (html, n = 260) => String(html || '').replace(/<(script|style)[^>]*>[\s\S]*?<\/\1>/gi, ' ').replace(/<[^>]+>/g, ' ').replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#0?39;|&apos;/g, "'").replace(/\s+/g, ' ').trim().slice(0, n);

export function shapeItem(it, { full = true } = {}) {
  const html = (it.content && it.content.content) || (it.summary && it.summary.content) || '';
  const cats = it.categories || [];
  const enc = (it.enclosure || [])[0];
  return {
    id: shortId(it.id), title: it.title || '(no title)', url: (it.alternate && it.alternate[0] && it.alternate[0].href) || (it.canonical && it.canonical[0] && it.canonical[0].href) || null,
    feed: (it.origin && it.origin.streamId) || null, feedTitle: (it.origin && it.origin.title) || '', site: (it.origin && it.origin.htmlUrl) || null,
    author: it.author || '', published: (it.published || 0) * 1000,
    read: cats.includes(`${R}read`), starred: cats.includes(`${R}starred`),
    image: (enc && /^image\//.test(enc.type) && enc.href) || firstImage(html), audio: enc && /^audio\//.test(enc.type) ? enc.href : null,
    snippet: textOf(html), minutes: Math.max(1, Math.round(textOf(html, 1e6).split(' ').length / 230)),
    ...(full ? { html } : {}),
  };
}

// Stream ids the web page may ask for: all, starred, a folder or a feed.
export function streamId(s) {
  s = String(s || 'all');
  if (s === 'all' || s === 'today') return `${R}reading-list`;
  if (s === 'starred') return `${R}starred`;
  if (/^feed\/\d+$/.test(s)) return s;
  if (/^label\/.{1,60}$/.test(s)) return `user/-/${s}`;
  return null;
}

function melbourneMidnightSec(now = Date.now()) {
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-CA', { timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23' }).formatToParts(now).map((x) => [x.type, x.value]));
  const sinceMidnight = (+p.hour * 3600 + +p.minute * 60 + +p.second) * 1000;
  return Math.floor((now - sinceMidnight) / 1000);
}

function pawsFail(err) {
  console.error('paws', err && err.message);
  return error(err.status || 502, err.code || 'paws_error', err.message || 'Paws could not be reached');
}

// Paws' /parcels/* on PawsReader (settings and a test alert). Only these settings are sent on.
const PARCEL_KEYS = ['notify', 'dogear', 'sound', 'sound_delivered', 'urgent', 'eta_change', 'morning', 'quiet', 'quiet_from', 'quiet_to', 'email', 'push'];
async function parcelsCall(env, method, path, body) {
  if (!env.PAWS) return notSetUp('Paws', 'add the PAWS service binding');
  const send = path === 'add' ? JSON.stringify(body) : body ? JSON.stringify(Object.fromEntries(PARCEL_KEYS.filter((k) => k in body).map((k) => [k, body[k]]).concat(path === 'dogear/test' && body.sound != null ? [['sound', body.sound]] : []))) : undefined;
  let res;
  try {
    res = await timed(env.PAWS.fetch(new Request(`https://paws.internal/parcels/${path}`, { method, headers: { 'content-type': 'application/json' }, body: method === 'GET' ? undefined : send || '{}' })), 10000, 'Paws');
  } catch (e) { return pawsFail(e); }
  if (res.status === 404) return notSetUp('Parcels', 'deploy Paws with Parcels alerts for Dogear');
  const data = await res.json().catch(() => ({}));
  return json(data, { status: res.status });
}

// The briefing's settings live beside it (Kennel Sites > Briefing, key
// home:briefing:config). With RSS off (the default, Adrian 17-18 Dec), lines
// about feeds are dropped here too, so a briefing written before that never
// shows them. Same words as adrianlam.com briefing.js dropRss().
const RSS_WORDS = /\b(rss|feeds?|unread|articles?|newsletters?|worth (a )?read(ing)?|consider reading|paws)\b/i;
export function briefingText(text, config) {
  if (config && config.include && config.include.rss === true) return text;
  return String(text || '').split('\n').filter((l) => !RSS_WORDS.test(l)).join('\n');
}

// ---------- Widget and Share button ----------
const clipText = (v, n) => (typeof v === 'string' ? v.replace(/\u0000/g, '').trim().slice(0, n) : '');
export function shareUrl(v) {
  if (typeof v !== 'string' || v.length > 2000) return null;
  try { const u = new URL(v.trim()); return /^https?:$/.test(u.protocol) && u.hostname ? u.href : null; } catch { return null; }
}

// The widget's answer: the first train stop that heads to the city (the board's default stop),
// its next few trains still to come, the first disruption on that line, and the weather now.
export function widgetData(board, wx, now = Date.now(), uptime = null) {
  const out = { updated: new Date(now).toISOString(), train: null, weather: null };
  if (board && !board.error) {
    const stops = board.stops || [];
    const stop = stops.find((s) => s.mode === 'train' && !s.arrivals && s.toward === 'city') || stops.find((s) => s.mode === 'train' && !s.arrivals) || stops.find((s) => !s.arrivals);
    const shape = (st) => (st.departures || []).map((d) => {
      const at = d.estimated || d.scheduled;
      const t = Date.parse(at);
      if (!Number.isFinite(t) || t < now - 30e3) return null;
      const late = d.estimated && d.scheduled ? Math.round((Date.parse(d.estimated) - Date.parse(d.scheduled)) / 60000) : 0;
      return { at: new Date(t).toISOString(), live: !!d.estimated, late: late > 1 ? late : 0, cancelled: !!d.cancelled, platform: d.platform || null, destination: d.destination || null, line: d.line || null };
    }).filter(Boolean).slice(0, 6);
    // Trains home: the arrivals stop (trains from the city, with the time they reach the station).
    const home = stops.find((s) => s.mode === 'train' && s.arrivals);
    if (home) out.back = { stop: home.name || 'Station', from: home.arrivals === 'city' ? 'City' : home.arrivals || null, departures: shape(home), error: home.error || null };
    if (stop) {
      const deps = (stop.departures || []).map((d) => {
        const at = d.estimated || d.scheduled;
        const t = Date.parse(at);
        if (!Number.isFinite(t) || t < now - 30e3) return null;
        const late = d.estimated && d.scheduled ? Math.round((Date.parse(d.estimated) - Date.parse(d.scheduled)) / 60000) : 0;
        return { at: new Date(t).toISOString(), live: !!d.estimated, late: late > 1 ? late : 0, cancelled: !!d.cancelled, platform: d.platform || null, destination: d.destination || null, line: d.line || null };
      }).filter(Boolean).slice(0, 6);
      const lineNames = new Set(deps.map((d) => d.line).filter(Boolean));
      const dis = (board.disruptions || []).find((d) => !d.planned && (!lineNames.size || !(d.lines || []).length || (d.lines || []).some((l) => lineNames.has(l))));
      out.train = { stop: stop.name || 'Station', mode: stop.mode || 'train', toward: stop.toward === 'city' ? 'City' : stop.toward || null, departures: deps, stale: !!board.stale, error: stop.error || null, disruption: dis ? String(dis.title || '').slice(0, 140) : null };
    }
  } else if (board && board.error) out.train = { error: String(board.error).slice(0, 140), departures: [] };
  if (wx && wx.now) {
    out.weather = { place: wx.place || 'Fairfield', temp: wx.now.temp, feels: wx.now.feels, code: wx.now.code, text: wx.now.text, day: wx.now.day, max: wx.today ? wx.today.max : null, min: wx.today ? wx.today.min : null, rain: wx.today ? wx.today.rain : null,
      hours: (wx.hours || []).slice(0, 4).map((h) => ({ at: h.at, temp: h.temp, code: h.code, rain: h.rain, day: h.day })) };
    // A quiet umbrella on the widget: rain likely (50%+ or a rain/storm code) in the next 3 hours.
    out.weather.rainSoon = (wx.hours || []).slice(0, 3).some((h) => (h.rain != null && h.rain >= 50) || (h.code >= 51 && h.code <= 99 && !(h.code >= 71 && h.code <= 77)));
  }
  // The homepage's uptime dot: how many of Kennel's checked sites are down right now.
  if (uptime && !uptime.error && Array.isArray(uptime.sites)) {
    const sites = uptime.sites;
    out.sites = { total: sites.length, down: sites.filter((x) => x.down || x.up === false).length };
  }
  return out;
}

// ---------- Routes ----------
export const hubRoutes = {
  // ----- Home -----
  'GET /api/v1/hub/home': async (req, env, ctx, p, url) => {
    const fresh = url.searchParams.get('fresh') === '1';
    const [summary, brief, wx, briefCfg] = await Promise.all([
      env.KENNEL ? timed(env.KENNEL.summary({ fresh }), 9000, 'Kennel').catch((e) => ({ error: e.message })) : { error: 'Kennel is not connected (KENNEL binding)' },
      env.HOME ? env.HOME.get('home:briefing', 'json').catch(() => null) : null,
      weather().catch((e) => ({ error: e.message })),
      env.HOME ? env.HOME.get('home:briefing:config', 'json').catch(() => null) : null,
    ]);
    const today = new Intl.DateTimeFormat('en-CA', { timeZone: TZ }).format(new Date());
    const briefing = brief && brief.date === today ? { text: briefingText(brief.text, briefCfg), at: brief.at } : null;
    return json({ updated: new Date().toISOString(), briefing, weather: wx, summary: summary || {} });
  },
  // One part of Kennel's checks at a time, so a slow part doesn't hold the page.
  'GET /api/v1/hub/needs/:part': async (req, env, ctx, { part }, url) => {
    if (!NEED_PARTS.includes(part)) return error(404, 'not_found', 'No such part');
    if (!env.KENNEL) return notSetUp('Kennel', 'add the KENNEL service binding');
    try { return json(await timed(env.KENNEL.todayNeeds(part, { fresh: url.searchParams.get('fresh') === '1' }), 20000, 'Kennel')); }
    catch (e) { return error(502, 'kennel', e.message); }
  },
  'GET /api/v1/hub/parts': async () => json({ parts: NEED_PARTS }),
  // Next trains, trams and buses near home and their disruptions: the dashboard's Departures
  // board (same stops and cache), so Dogear needs no PTV key of its own.
  'GET /api/v1/hub/departures': async (req, env) => {
    if (!env.DEPARTURES) return notSetUp('Departures', 'add the DEPARTURES service binding');
    try {
      const b = await timed(env.DEPARTURES.board(), 9000, 'Departures');
      if (b && b.error) return error(b.code === 'not_set_up' ? 503 : b.code === 'rate_limited' ? 429 : 502, b.code || 'unavailable', b.error);
      return json(b);
    } catch (e) { return error(502, 'unavailable', e.message || 'Departures are not available right now'); }
  },
  // The iPhone Home Screen widget: next trains from home toward the city and the weather now,
  // in one small answer (the widget asks every 15 minutes and counts down on its own between).
  'GET /api/v1/hub/widget': async (req, env) => {
    const [board, wx, summary] = await Promise.all([
      env.DEPARTURES ? timed(env.DEPARTURES.board(), 9000, 'Departures').catch((e) => ({ error: e.message || 'Departures are not available right now' })) : { error: 'Departures are not connected yet' },
      weather().catch(() => null),
      env.KENNEL ? timed(env.KENNEL.summary({}), 6000, 'Kennel').catch(() => null) : null,
    ]);
    return json(widgetData(board, wx, Date.now(), summary && summary.uptime));
  },
  // The Share button on the iPhone: send a web page to Paws (Saved, read later) or Scout (a page
  // in its Inbox book). Body { to: 'paws' | 'scout', url, title?, text?, note? }. Owner only.
  'POST /api/v1/hub/share': async (req, env) => {
    const b = await readBody(req);
    const url = shareUrl(b && b.url);
    if (!url) return error(400, 'bad_url', 'Share a web page (http or https link)');
    const title = clipText(b.title, 300), text = clipText(b.text, 20000), note = clipText(b.note, 2000);
    if (b.to === 'paws') {
      if (!env.PAWS || typeof env.PAWS.save !== 'function') return notSetUp('Paws', 'deploy Paws with PawsReader.save');
      let r;
      try { r = await timed(env.PAWS.save({ url, title, note }), 15000, 'Paws'); } catch (e) { return pawsFail(e); }
      if (!r || !r.ok) return error((r && r.status) || 502, (r && r.code) || 'paws_error', (r && r.error) || 'Paws could not save it');
      return json({ ok: true, to: 'paws', id: r.id, created: !!r.created, title: r.title || title || url }, { status: r.created ? 201 : 200 });
    }
    if (b.to === 'scout') {
      if (!env.SCOUT || typeof env.SCOUT.clip !== 'function') return notSetUp('Scout', "Scout's wiki isn't ready for this yet");
      let r;
      try { r = await timed(env.SCOUT.clip({ url, title, text, note }), 15000, 'Scout'); } catch (e) { return error(502, 'scout_error', e.message || 'Scout could not be reached'); }
      if (!r || !r.ok) return error((r && r.status) || 502, (r && r.code) || 'scout_error', (r && r.error) || 'Scout could not add it');
      return json({ ok: true, to: 'scout', id: r.id, url: r.url || null, book: r.book || null }, { status: 201 });
    }
    return error(400, 'bad_target', 'Send to paws or scout (Dogear tasks and notes use their own routes)');
  },
  // Rain chance per day for the next 6 days (the Home tab's weather), for the umbrella on outdoor
  // tasks in My tasks: { days: [{ date, rain, text }] }.
  'GET /api/v1/hub/rain': async () => {
    try {
      const w = await weather();
      return json({ days: (w.days || []).map((d) => ({ date: d.date, rain: d.rain, text: d.text })) }, { cache: 'private, max-age=1800' });
    } catch { return error(502, 'unavailable', 'Weather is not available right now'); }
  },
  // The Heads-up banner and the air/UV/fire line: adrianlam.com's headsUp() (Transport Victoria line
  // alerts, VicEmergency warnings near home, Total Fire Ban, poor air) and local(), so Dogear holds
  // none of those keys. { heads: { items }, local: { air, uv, fire, warnings } }; a part that failed is null.
  'GET /api/v1/hub/headsup': async (req, env) => {
    if (!env.DEPARTURES || typeof env.DEPARTURES.headsUp !== 'function') return notSetUp('Heads-up', 'add the DEPARTURES service binding');
    const [heads, local] = await Promise.all([
      timed(env.DEPARTURES.headsUp(), 12000, 'Heads-up').catch(() => null),
      timed(env.DEPARTURES.local(), 12000, 'Conditions').catch(() => null),
    ]);
    if (!heads && !local) return error(502, 'unavailable', 'Heads-up is not available right now');
    return json({ heads, local });
  },
  // × on a transport alert in Heads-up: adrianlam.com keeps the hidden list (its dashboard and Howl
  // leave the alert out too). Body { id, title, lines }.
  'POST /api/v1/hub/headsup/hide': async (req, env) => {
    if (!env.DEPARTURES || typeof env.DEPARTURES.hideAlert !== 'function') return notSetUp('Heads-up', 'add the DEPARTURES service binding');
    const b = await readBody(req);
    if (!b || typeof b.id !== 'string' || !b.id) return error(400, 'bad_request', 'Which alert?');
    try {
      const r = await timed(env.DEPARTURES.hideAlert({ id: b.id.slice(0, 200), title: String(b.title || '').slice(0, 200), lines: Array.isArray(b.lines) ? b.lines.slice(0, 6).map(String) : [], hidden: true }), 12000, 'Heads-up');
      return r && r.ok ? json({ ok: true }) : error(502, 'unavailable', 'Could not hide it right now');
    } catch { return error(502, 'unavailable', 'Could not hide it right now'); }
  },
  // The Ask bar's data (Home tab): exchange rates and public holidays, from adrianlam.com like
  // the homepage's own Ask bar.
  'GET /api/v1/hub/rates': async (req, env) => {
    if (!env.DEPARTURES || typeof env.DEPARTURES.rates !== 'function') return notSetUp('Rates', 'add the DEPARTURES service binding');
    try { return json(await timed(env.DEPARTURES.rates(), 9000, 'Rates')); } catch { return error(502, 'unavailable', 'Rates are not available right now'); }
  },
  'GET /api/v1/hub/holidays/:cc/:year': async (req, env, ctx, { cc, year }) => {
    if (!/^[A-Z]{2}$/.test(cc) || !/^\d{4}$/.test(year) || +year < 2000 || +year > 2100) return error(400, 'bad_request', 'Use /api/v1/hub/holidays/<country code>/<year>');
    if (!env.DEPARTURES || typeof env.DEPARTURES.holidays !== 'function') return notSetUp('Holidays', 'add the DEPARTURES service binding');
    try { return json({ holidays: (await timed(env.DEPARTURES.holidays(cc, +year), 9000, 'Holidays')) || [] }); } catch { return error(502, 'unavailable', 'Holidays are not available right now'); }
  },

  // ----- Feeds -----
  'GET /api/v1/feeds/subs': async (req, env) => {
    if (!env.PAWS) return notSetUp('Paws', 'add the PAWS service binding');
    try {
      const api = paws(env);
      const [subs, tags, counts] = await Promise.all([api.call('/subscription/list', { query: 'output=json' }), api.call('/tag/list', { query: 'output=json' }), api.call('/unread-count', { query: 'output=json' })]);
      const n = new Map((counts.unreadcounts || []).map((c) => [c.id, c.count]));
      const folders = (tags.tags || []).filter((t) => /\/label\//.test(t.id)).map((t) => { const name = t.id.replace(/^user\/[^/]+\/label\//, ''); return { id: `label/${name}`, name, unread: n.get(t.id) || 0 }; });
      const feeds = (subs.subscriptions || []).map((s) => ({ id: s.id, title: s.title, url: s.url, site: s.htmlUrl, folder: s.categories && s.categories[0] ? s.categories[0].label : null, unread: n.get(s.id) || 0 }));
      return json({ unread: n.get(`${R}reading-list`) || 0, folders, feeds });
    } catch (e) { return pawsFail(e); }
  },
  // ?s=all|today|starred|label/<name>|feed/<id> &unread=1 &c=<continuation> &oldest=1
  'GET /api/v1/feeds/items': async (req, env, ctx, p, url) => {
    if (!env.PAWS) return notSetUp('Paws', 'add the PAWS service binding');
    const q = url.searchParams;
    const s = streamId(q.get('s'));
    if (!s) return error(400, 'bad_request', 'Unknown stream');
    const qs = new URLSearchParams({ output: 'json', n: String(Math.min(Math.max(+q.get('n') || 40, 1), 100)) });
    if (q.get('unread') === '1') qs.append('xt', `${R}read`);
    if (q.get('starred') === '1') qs.append('it', `${R}starred`);
    if (q.get('s') === 'today') qs.set('ot', String(melbourneMidnightSec()));
    if (q.get('oldest') === '1') qs.set('r', 'o');
    if (/^o\d+$/.test(q.get('c') || '')) qs.set('c', q.get('c'));
    try {
      const r = await paws(env).call(`/stream/contents/${encodeURIComponent(s)}`, { query: qs.toString() });
      return json({ items: (r.items || []).map((it) => shapeItem(it)), more: r.continuation || null });
    } catch (e) { return pawsFail(e); }
  },
  // One article by id (opened from Home, or no longer in the list being shown).
  'GET /api/v1/feeds/item/:id': async (req, env, ctx, { id }) => {
    if (!env.PAWS) return notSetUp('Paws', 'add the PAWS service binding');
    if (!/^\d{1,15}$/.test(id)) return error(404, 'not_found', 'No such article');
    try {
      const r = await paws(env).call('/stream/items/contents', { form: new URLSearchParams({ i: longId(id), output: 'json' }) });
      const it = (r.items || [])[0];
      return it ? json({ item: shapeItem(it) }) : error(404, 'not_found', 'No such article');
    } catch (e) { return pawsFail(e); }
  },
  // Full article text from the original page (Paws fetches it once and keeps it).
  // Pull to refresh: Paws checks every feed not fetched in the last 5 minutes.
  'POST /api/v1/feeds/refresh': async (req, env) => {
    if (!env.PAWS) return notSetUp('Paws', 'add the PAWS service binding');
    if (typeof env.PAWS.refresh !== 'function') return json({ ok: true, queued: 0 });
    try { const r = await env.PAWS.refresh(); return json({ ok: !!(r && r.ok), queued: (r && r.queued) || 0 }); } catch (e) { return pawsFail(e); }
  },
  'POST /api/v1/feeds/item/:id/full': async (req, env, ctx, { id }) => {
    if (!env.PAWS || typeof env.PAWS.full !== 'function') return notSetUp('Paws', 'deploy Paws with PawsReader.full');
    if (!/^\d{1,15}$/.test(id)) return error(404, 'not_found', 'No such article');
    let r;
    try { r = await env.PAWS.full(Number(id)); } catch (e) { return pawsFail(e); }
    if (r && r.ok) return json({ html: r.html });
    const status = r && r.status >= 400 && r.status < 600 ? r.status : 502;
    return error(status, (r && r.code) || 'fetch_failed', (r && r.error) || 'Could not read the original page');
  },
  // ----- Parcel alerts (Settings > Parcel alerts on the iPhone) -----
  // Paws Parcels' alert settings, over PawsReader: which updates, sounds, time-sensitive,
  // morning summary, quiet hours. The alerts themselves reach the phone through Howl.
  'GET /api/v1/hub/parcels/settings': async (req, env) => parcelsCall(env, 'GET', 'settings'),
  'PUT /api/v1/hub/parcels/settings': async (req, env) => parcelsCall(env, 'PUT', 'settings', await readBody(req)),
  'POST /api/v1/hub/parcels/test': async (req, env) => parcelsCall(env, 'POST', 'dogear/test', await readBody(req)),
  // Home's Deliveries card: add a parcel ({ number, name? }) to Paws Parcels.
  'POST /api/v1/hub/parcels/add': async (req, env) => {
    const b = (await readBody(req)) || {};
    const number = String(b.number || '').trim().slice(0, 60);
    if (!number) return error(400, 'bad_number', 'Type a tracking number');
    const name = String(b.name || '').trim().slice(0, 80);
    return parcelsCall(env, 'POST', 'add', { number, ...(name ? { name } : {}) });
  },
  // { ids: [...], read?: bool, starred?: bool }
  'POST /api/v1/feeds/mark': async (req, env) => {
    if (!env.PAWS) return notSetUp('Paws', 'add the PAWS service binding');
    const b = await readBody(req);
    const ids = (Array.isArray(b.ids) ? b.ids : []).map(Number).filter((n) => Number.isInteger(n) && n > 0).slice(0, 500);
    if (!ids.length) return error(400, 'bad_request', 'Send ids');
    const ops = [];
    if (typeof b.read === 'boolean') ops.push([b.read ? 'a' : 'r', `${R}read`]);
    if (typeof b.starred === 'boolean') ops.push([b.starred ? 'a' : 'r', `${R}starred`]);
    if (!ops.length) return error(400, 'bad_request', 'Send read or starred');
    try {
      const api = paws(env);
      for (const [k, tag] of ops) {
        const form = new URLSearchParams();
        for (const id of ids) form.append('i', longId(id));
        form.append(k, tag);
        await api.call('/edit-tag', { form });
      }
      return json({ ok: true, ids: ids.map(String) });
    } catch (e) { return pawsFail(e); }
  },
  // { s, before: ms } marks everything in a stream up to that time as read
  'POST /api/v1/feeds/mark-all': async (req, env) => {
    if (!env.PAWS) return notSetUp('Paws', 'add the PAWS service binding');
    const b = await readBody(req);
    const s = streamId(b.s);
    if (!s) return error(400, 'bad_request', 'Unknown stream');
    const before = Number.isFinite(+b.before) && +b.before > 0 ? +b.before : Date.now();
    try { await paws(env).call('/mark-all-as-read', { form: new URLSearchParams({ s, ts: String(before * 1000) }) }); return json({ ok: true }); }
    catch (e) { return pawsFail(e); }
  },
  // { url, folder? } subscribes; Paws finds the feed on a web page
  'POST /api/v1/feeds/subscribe': async (req, env) => {
    if (!env.PAWS) return notSetUp('Paws', 'add the PAWS service binding');
    const b = await readBody(req);
    const u = String(b.url || '').trim();
    if (!/^https?:\/\/\S+$/i.test(u)) return error(400, 'bad_request', 'Give the address of a site or feed');
    const form = new URLSearchParams({ ac: 'subscribe', s: `feed/${u}` });
    if (b.folder) form.set('a', `user/-/label/${String(b.folder).slice(0, 60)}`);
    try { const r = await paws(env).call('/subscription/edit', { form }); return json({ ok: true, result: typeof r === 'string' ? r.trim() : r }, { status: 201 }); }
    catch (e) { return pawsFail(e); }
  },
  // { id: 'feed/12', title?, folder? ('' = none), unsubscribe? }
  'POST /api/v1/feeds/edit': async (req, env) => {
    if (!env.PAWS) return notSetUp('Paws', 'add the PAWS service binding');
    const b = await readBody(req);
    if (!/^feed\/\d+$/.test(String(b.id || ''))) return error(400, 'bad_request', 'Unknown feed');
    const form = new URLSearchParams({ ac: b.unsubscribe ? 'unsubscribe' : 'edit', s: b.id });
    if (!b.unsubscribe) {
      if (b.title) form.set('t', String(b.title).slice(0, 300));
      if (typeof b.folder === 'string') { if (b.folder) form.set('a', `user/-/label/${b.folder.slice(0, 60)}`); else form.set('r', 'user/-/label/x'); }
    }
    try { await paws(env).call('/subscription/edit', { form }); return json({ ok: true }); }
    catch (e) { return pawsFail(e); }
  },
  // { from, to } renames a folder; { name, remove: true } removes it (its feeds stay, unfiled)
  'POST /api/v1/feeds/folder': async (req, env) => {
    if (!env.PAWS) return notSetUp('Paws', 'add the PAWS service binding');
    const b = await readBody(req);
    try {
      if (b.remove && b.name) await paws(env).call('/disable-tag', { form: new URLSearchParams({ s: `user/-/label/${String(b.name).slice(0, 60)}` }) });
      else if (b.from && b.to) await paws(env).call('/rename-tag', { form: new URLSearchParams({ s: `user/-/label/${String(b.from).slice(0, 60)}`, dest: `user/-/label/${String(b.to).slice(0, 60)}` }) });
      else return error(400, 'bad_request', 'Send from and to, or name and remove');
      return json({ ok: true });
    } catch (e) { return pawsFail(e); }
  },
  // Pictures in articles, fetched here so the page's CSP can stay img-src 'self'
  // and feed sites don't see where they are read.
  // Per-feed counts for the feed list's Starred and All filters (unread counts come with subs).
  'GET /api/v1/feeds/counts': async (req, env, ctx, p, url) => {
    if (!env.PAWS) return notSetUp('Paws', 'add the PAWS service binding');
    const kind = url.searchParams.get('kind') === 'all' ? 'all' : 'starred';
    let res;
    try { res = await env.PAWS.fetch(new Request(`https://paws.internal/counts?kind=${kind}`)); } catch (e) { return pawsFail(e); }
    if (!res.ok) return error(502, 'paws_failed', 'Paws could not count the articles');
    return json(await res.json());
  },

  // A feed's site icon as Paws keeps it (real favicons, re-checked weekly).
  'GET /api/v1/feeds/icon/:id': async (req, env, ctx, { id }) => {
    if (!env.PAWS || !/^\d{1,12}$/.test(id)) return error(404, 'not_found', 'No icon');
    let res;
    try { res = await env.PAWS.fetch(new Request(`https://paws.internal/icons/${id}`)); } catch { return error(502, 'unreachable', 'Paws is not answering'); }
    const type = (res.headers.get('content-type') || '').split(';')[0].trim();
    if (!res.ok || !/^image\//i.test(type)) return error(404, 'not_found', 'No icon');
    return new Response(res.body, { headers: { 'content-type': type, 'cache-control': 'private, max-age=604800', 'x-content-type-options': 'nosniff', 'content-security-policy': "default-src 'none'; style-src 'unsafe-inline'; sandbox" } });
  },
  'GET /api/v1/feeds/img': async (req, env, ctx, p, url) => {
    const u = url.searchParams.get('u') || '';
    if (u.length > 2000) return error(400, 'bad_request', 'Bad picture address');
    let pic;
    try {
      pic = await safeFetch(u, { raw: true, accept: 'image/*', limits: { maxBytes: 8 * 1024 * 1024 }, cf: { cacheTtl: 86400, cacheEverything: true } });
    } catch (err) {
      if (err.code === 'bad_url') return error(400, 'bad_request', 'Bad picture address');
      if (err.code === 'too_large') return error(413, 'too_large', 'Picture too large');
      if (err.code === 'http') return error(404, 'not_found', 'Not a picture');
      return error(502, 'unreachable', 'Picture could not be fetched');
    }
    const type = pic.contentType.split(';')[0].trim();
    if (!/^image\/(png|jpe?g|gif|webp|avif|svg\+xml|x-icon|vnd\.microsoft\.icon)$/i.test(type)) return error(404, 'not_found', 'Not a picture');
    return new Response(pic.body, { headers: { 'content-type': type, 'cache-control': 'private, max-age=86400', 'x-content-type-options': 'nosniff', 'content-security-policy': "default-src 'none'; style-src 'unsafe-inline'; sandbox" } });
  },

  // ----- Shopping (Chow) -----
  'GET /api/v1/shop/lists': async (req, env) => chow(env, (c) => c.lists()),
  'GET /api/v1/shop/lists/:id': async (req, env, ctx, { id }) => chow(env, (c) => c.list(id)),
  'GET /api/v1/shop/lists/:id/rev': async (req, env, ctx, { id }) => chow(env, (c) => c.rev(id)),
  'POST /api/v1/shop/lists/:id/items': async (req, env, ctx, { id }) => { const b = await readBody(req); return chow(env, (c) => c.add(id, String(b.text || '')), 201); },
  'PUT /api/v1/shop/items/:id': async (req, env, ctx, { id }) => { const b = await readBody(req); return chow(env, (c) => c.tick(id, !!b.checked)); },
  'DELETE /api/v1/shop/items/:id': async (req, env, ctx, { id }) => chow(env, (c) => c.remove(id)),
};

async function chow(env, fn, status = 200) {
  if (!env.CHOW) return notSetUp('Satchel', 'add the CHOW service binding');
  let r;
  try { r = await timed(fn(env.CHOW), 9000, 'Satchel'); }
  catch (e) { console.error('chow rpc', e && e.message); return error(502, 'chow_unreachable', 'Satchel could not be reached'); }
  if (!r || !r.ok) {
    const st = r && Number.isInteger(r.status) && r.status >= 400 && r.status < 600 ? r.status : 502;
    return error(st, (r && r.code) || 'chow_error', (r && r.error) || 'Satchel could not do that');
  }
  const { ok, ...rest } = r;
  return json(rest, { status });
}
