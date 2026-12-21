// Home, Feeds and Shopping: the owner's dashboard, Paws feeds (Reeder-style reader) and
// Satchel's shopping lists, inside Dogear. Data comes from Dogear's own server (src/hub.js),
// which reads Kennel, Paws and Chow over service bindings.
import { esc } from '/share/render.js';
import { api } from './store.js';
import * as fcache from './feedcache.js';
import { $, $$, h, menu, toast, confirmDialog, promptDialog, ICONS, relTime } from './ui.js';

const PHONE = () => window.matchMedia('(max-width: 800px)').matches;
const IN_APP = document.documentElement.dataset.shell === 'ios';
const pref = (k, d) => { try { const v = localStorage.getItem(`dogear:fd:${k}`); return v == null ? d : JSON.parse(v); } catch { return d; } };
const setPref = (k, v) => { try { localStorage.setItem(`dogear:fd:${k}`, JSON.stringify(v)); } catch { /* private mode */ } };
const fail = (err) => toast(err && err.message ? err.message : 'Something went wrong');
const errorBox = (err, what) => `<div class="hb-error"><p><b>${esc(what)} can't be shown right now.</b></p><p class="muted small">${esc(err && err.message ? err.message : String(err || ''))}</p>${err && err.code === 'not_set_up' ? '' : '<p><button type="button" class="btn small" data-act="hb-retry">Try again</button></p>'}</div>`;
const pageBar = (title) => `<div class="de-pagebar hb-pagebar"><button type="button" class="icon-btn de-menu-btn" data-act="side" aria-label="Show the sidebar">${ICONS.menu}</button><nav class="de-crumbs"><span class="de-crumb">${title}</span></nav></div>`;

// iPhone app (owner): Feeds has its own Home circle instead of the floating one, which covered
// the top of the scroll bar. Shown only by app builds that hide the floating button (fabFeeds).
const homeCirc = () => (document.documentElement.dataset.fabFeeds === '1' || document.documentElement.dataset.homeInline === '1'
  ? `<button type="button" class="fd-circ fd-home" data-act="fd-home" aria-label="Home">${ICON.home}</button>` : '');
const ICON = {
  feeds: '<svg viewBox="0 0 24 24"><path d="M5 5a14 14 0 0 1 14 14M5 10.5a8.5 8.5 0 0 1 8.5 8.5"/><circle cx="6" cy="18" r="1.4"/></svg>',
  bell: '<svg viewBox="0 0 24 24"><path d="M6 16.5V11a6 6 0 0 1 12 0v5.5l1.5 2h-15zM10 20.5a2 2 0 0 0 4 0"/></svg>',
  cart: '<svg viewBox="0 0 24 24"><path d="M3.5 4.5h2l2.2 10.5h10l2-7.5H6.6"/><circle cx="9.5" cy="19" r="1.4"/><circle cx="16.5" cy="19" r="1.4"/></svg>',
  unread: '<svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="4.5"/></svg>',
  read: '<svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="4.5" fill="none"/></svg>',
  up: '<svg viewBox="0 0 24 24"><path d="m6 15 6-6 6 6"/></svg>',
  down: '<svg viewBox="0 0 24 24"><path d="m6 9 6 6 6-6"/></svg>',
  text: '<svg viewBox="0 0 24 24"><path d="M4 18 9 6l5 12M5.8 14h6.4M15 18l3-7 3 7M15.8 16h4.4"/></svg>',
  checkAll: '<svg viewBox="0 0 24 24"><path d="m3 12.5 4 4L15 8.5M10.5 16.5l1 1L21 8"/></svg>',
  check: '<svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="8.5"/><path d="m8.3 12.2 2.6 2.6 4.9-5.2"/></svg>',
  back: '<svg viewBox="0 0 24 24"><path d="m14.5 5.5-6.5 6.5 6.5 6.5"/></svg>',
  home: '<svg viewBox="0 0 24 24"><path d="M4 11.5 12 5l8 6.5M6.5 10v9h11v-9"/></svg>',
  search: '<svg viewBox="0 0 24 24"><circle cx="10.5" cy="10.5" r="6"/><path d="m15 15 5 5"/></svg>',
  dot: '<svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="5.5" fill="currentColor" stroke="none"/></svg>',
  ring: '<svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="6.5"/></svg>',
  tick: '<svg viewBox="0 0 24 24"><path d="m5 12.5 4.5 4.5L19 7.5"/></svg>',
  lines: '<svg viewBox="0 0 24 24"><path d="M4.5 8h15M4.5 12h15M4.5 16h15"/></svg>',
  star: '<svg viewBox="0 0 24 24"><path d="m12 3.8 2.5 5.2 5.6.7-4.1 3.9 1 5.6-5-2.7-5 2.7 1-5.6-4.1-3.9 5.6-.7z"/></svg>',
  page: '<svg viewBox="0 0 24 24"><rect x="6" y="3.5" width="12" height="17" rx="2"/><path d="M9 8h6M9 11.5h6M9 15h4"/></svg>',
  sort: '<svg viewBox="0 0 24 24"><path d="M8 5v14M4.5 15.5 8 19l3.5-3.5M16 19V5M12.5 8.5 16 5l3.5 3.5"/></svg>',
  share: '<svg viewBox="0 0 24 24"><path d="M12 3.5v11M8 7l4-3.5L16 7M7 10.5H6a1.5 1.5 0 0 0-1.5 1.5v7A1.5 1.5 0 0 0 6 20.5h12a1.5 1.5 0 0 0 1.5-1.5v-7a1.5 1.5 0 0 0-1.5-1.5h-1"/></svg>',
};
export { ICON as HUB_ICONS };

// ======================================================================
// Home
// ======================================================================
const WX = (code, day = true) => {
  if (code == null) return '·';
  if (code === 0) return day ? '☀️' : '🌙';
  if (code <= 2) return day ? '🌤️' : '☁️';
  if (code === 3) return '☁️';
  if (code <= 48) return '🌫️';
  if (code <= 67 || (code >= 80 && code <= 82)) return '🌧️';
  if (code <= 77 || code === 85 || code === 86) return '❄️';
  return '⛈️';
};
const dayName = (iso) => { const d = new Date(`${iso}T12:00:00`); const t = new Date(); return d.toDateString() === t.toDateString() ? 'Today' : d.toLocaleDateString(undefined, { weekday: 'short' }); };
const MEAL_DAY = (iso, today) => (iso === today ? 'Today' : dayName(iso));

// ----- Trips (Satchel, through Kennel's summary) -----
const tripClock = (iso) => new Intl.DateTimeFormat('en-AU', { timeZone: 'Australia/Melbourne', hour: 'numeric', minute: '2-digit' }).format(new Date(iso));
// The trip a day falls in (leave day up to the night before you're home), or null.
export function awayOn(day, away) {
  const d = /^\d{4}-\d{2}-\d{2}/.exec(String(day || ''));
  return d ? (away || []).find((t) => d[0] >= t.start && d[0] < t.end) || null : null;
}
export function tripsHtml(t) {
  if (!t || !t.trips || (!t.trips.length && !(t.soon || []).length)) return '';
  const next = t.trips[0];
  const when = next ? (next.now ? 'Now' : next.inDays === 1 ? 'Tomorrow' : `In ${next.inDays} days`) : '';
  const soon = (t.soon || []).slice(0, 4).map((x) => {
    const leave = x.leaveBy ? `<b class="hb-trip-leave${Date.parse(x.leaveBy) - Date.now() < 30 * 60e3 ? ' now' : ''}">Leave ${esc(tripClock(x.leaveBy))}</b>` : '';
    return `<li><a href="${esc(x.url)}" target="_blank" rel="noopener"><span class="hb-tag">${esc(x.day === t.today ? tripClock(x.at) : `${dayName(x.day)} ${tripClock(x.at)}`)}</span> ${esc(x.title)}${x.place && x.place !== x.title ? ` <small class="muted">${esc(x.place)}</small>` : ''}</a>${leave}</li>`;
  }).join('');
  return `<section class="hb-card hb-trips"><h2><a href="${esc(t.url)}" target="_blank" rel="noopener">Trips</a></h2>
    ${next ? `<a class="hb-trip-next" href="${esc(next.url)}" target="_blank" rel="noopener"><b>${esc(next.name)}</b><span class="hb-count">${esc(when)}</span>${next.items ? `<small class="muted">${next.packed}/${next.items} packed${next.nights ? ` · ${next.nights} night${next.nights === 1 ? '' : 's'}` : ''}</small>` : next.nights ? `<small class="muted">${next.nights} night${next.nights === 1 ? '' : 's'}</small>` : ''}</a>` : ''}
    ${soon ? `<ul class="hb-list">${soon}</ul>` : ''}</section>`;
}

// ----- Departures (adrianlam.com's PTV board, through /api/v1/hub/departures) -----
const DEP_MODE = { train: 'Train', tram: 'Tram', bus: 'Bus' };
const depMin = (d) => Math.round((Date.parse(d.estimated || d.scheduled) - Date.now()) / 60000);
const depClock = (iso) => new Intl.DateTimeFormat('en-AU', { timeZone: 'Australia/Melbourne', hour: 'numeric', minute: '2-digit' }).format(new Date(iso));
const depWhen = (iso) => { const m = Math.round((Date.parse(iso) - Date.now()) / 60000); return m <= 0 ? 'now' : m < 60 ? `${m} min` : depClock(iso); };
export function departuresHtml(b) {
  if (!b) return '<p class="muted small">Loading departures…</p>';
  if (b.error) return `<p class="muted small">${esc(b.error)}</p>`;
  const stops = (b.stops || []).map((s) => {
    const list = (s.departures || []).filter((d) => depMin(d) >= -1).slice(0, s.mode === 'train' ? 3 : 4);
    const rows = s.error ? `<p class="muted small">${esc(s.error)}</p>` : list.length ? list.map((d) => {
      const late = d.estimated && d.scheduled ? Math.round((Date.parse(d.estimated) - Date.parse(d.scheduled)) / 60000) : 0;
      const at = d.estimated || d.scheduled;
      if (d.cancelled) return `<div class="hb-dep cancelled"><b class="hb-dep-line">${s.mode === 'train' ? '' : esc(d.line || '')}</b><span class="hb-dep-dest">${esc(d.destination || '')}</span><small class="muted">${esc(depClock(d.scheduled))}</small><b class="hb-dep-when bad">Cancelled</b></div>`;
      const away = d.away_m != null ? `${d.away_m < 1000 ? `${Math.round(d.away_m / 50) * 50} m` : `${(d.away_m / 1000).toFixed(1)} km`} away` : '';
      const meta = [d.platform ? `plat ${d.platform}` : '', late > 1 ? `${late} late` : late < -1 ? `${-late} early` : '', away].filter(Boolean).join(' · ');
      return `<div class="hb-dep${d.disruption ? ' dis' : ''}"><b class="hb-dep-line">${s.mode === 'train' ? '' : esc(d.line || '')}</b><span class="hb-dep-dest">${esc(d.destination || '')}</span><small class="muted">${esc(meta)}</small><b class="hb-dep-when${d.estimated ? ' live' : ''}" data-dep="${esc(at)}" title="${d.estimated ? 'Live' : 'Timetable'} · ${esc(depClock(at))}">${esc(depWhen(at))}</b></div>`;
    }).join('') : `<p class="muted small">${s.arrivals ? 'No arrivals soon.' : 'No departures soon.'}</p>`;
    // An arrivals stop (departures.js on adrianlam.com): trains coming from the city.
    const where = s.arrivals ? `arrivals from ${s.arrivals === 'city' ? 'City' : s.arrivals}` : s.toward ? `to ${s.toward === 'city' ? 'City' : s.toward}` : '';
    return `<div class="hb-dep-stop"><p class="hb-dep-h"><span class="hb-dep-mode m-${esc(s.mode)}">${esc(DEP_MODE[s.mode] || s.mode)}</span> ${esc(s.name || 'Stop')}${where ? ` <span class="muted">· ${esc(where)}</span>` : ''}</p>${rows}</div>`;
  }).join('');
  const dis = (b.disruptions || []).map((d) => `${d.url ? `<a class="hb-dep-dis${d.planned ? ' planned' : ''}" href="${esc(d.url)}" target="_blank" rel="noopener">` : `<div class="hb-dep-dis${d.planned ? ' planned' : ''}">`}<b>${esc((d.lines || []).join(', ') || 'All lines')}</b> ${d.planned ? `Planned${d.from ? ` ${esc(depClock(d.from))}` : ''}: ` : ''}${esc(d.title)}${d.url ? '</a>' : '</div>'}`).join('');
  return `${stops}${dis ? `<p class="hb-dep-h">Disruptions</p>${dis}` : ''}<p class="muted tiny">${b.stale ? 'Not live right now · ' : ''}Stops are set in Settings on adrianlam.com.</p>`;
}

// ----- Heads-up banner and the air/UV/fire line (adrianlam.com's headsUp() and local()) -----
const HEADS_KIND = { warning: 'Warning', incident: 'Nearby', fire: 'Fire', air: 'Air' };
export function headsHtml(h) {
  const items = (h && h.heads && h.heads.items) || [];
  if (!items.length) return '';
  return `<section class="hb-card hb-heads${items.some((i) => i.major) ? ' major' : ''}" role="status">${items.map((i) => {
    const lead = i.kind === 'line' ? (i.lines || []).join(', ') || 'Transport' : HEADS_KIND[i.kind] || 'Alert';
    const sub = [i.when ? `from ${depClock(i.when)}` : '', i.text || ''].filter(Boolean).join(' · ');
    const inner = `<b class="hb-hu-k">${esc(lead)}</b><span class="hb-hu-t">${esc(i.title)}</span>${sub ? `<small class="muted">${esc(sub)}</small>` : ''}`;
    const row = i.url ? `<a class="hb-hu k-${esc(i.kind)}${i.major ? ' major' : ''}" href="${esc(i.url)}" target="_blank" rel="noopener">${inner}</a>` : `<div class="hb-hu k-${esc(i.kind)}${i.major ? ' major' : ''}">${inner}</div>`;
    // Transport alerts can be hidden for good (adrianlam.com Settings › Hidden alerts brings them back).
    return i.kind === 'line' ? `<div class="hb-hu-row">${row}<button type="button" class="hb-hu-x" data-act="hb-hide" data-id="${esc(i.id)}" title="Hide this alert" aria-label="Hide: ${esc(i.title)}">×</button></div>` : row;
  }).join('')}</section>`;
}
export function localHtml(h) {
  const l = h && h.local;
  if (!l) return '';
  const bits = [];
  if (l.air) bits.push(`<span class="hb-lc air a${Math.max(0, l.air.level)}" title="${esc(l.air.site || '')} (EPA Victoria)">Air <b>${esc(l.air.advice)}</b></span>`);
  if (l.uv) bits.push(`<span class="hb-lc${l.uv.index >= 3 ? ' sun' : ''}" title="ARPANSA Melbourne">UV <b>${esc(`${l.uv.index} ${l.uv.word}`)}</b></span>`);
  if (l.fire && l.fire.rating) bits.push(`<span class="hb-lc${l.fire.ban || /extreme|catastrophic/i.test(l.fire.rating) ? ' bad' : ''}" title="Fire danger today, ${esc(l.fire.district || 'Central')} district">Fire <b>${esc(l.fire.ban ? `${l.fire.rating} · Total Fire Ban` : l.fire.rating)}</b></span>`);
  return bits.length ? `<p class="hb-lcs small">${bits.join('')}</p>` : '';
}

// No feed card here: articles live in the Feeds tab (Adrian, 13 Dec).
export function mountHome(el, { tasksCard, alertsCard } = {}) {
  let alive = true;
  const needs = new Map();
  el.innerHTML = `${pageBar('🏠 Home')}<div class="hb-home"><header class="hb-top"><span class="hb-wxline"></span><span class="hb-dotslot"></span></header><div class="hb-body"><div class="hb-loading muted">Loading…</div></div></div>`;
  const body = $('.hb-body', el);
  const top = $('.hb-top', el);
  // The same header as the web homepage: Ask bar (idle text = the weather in detail),
  // weather symbol + temperature, and a quiet uptime dot (red with a count when a site is down).
  const ask = askBar(() => last);
  top.prepend(ask.el);
  const drawTop = (d) => {
    const w = d.weather || {};
    const up = d.summary && d.summary.uptime && !d.summary.uptime.error && Array.isArray(d.summary.uptime.sites) ? d.summary.uptime.sites : null;
    if (w.now) {
      const more = [w.now.text, [w.today && w.today.max != null ? `max ${w.today.max}°` : null, w.today && w.today.min != null ? `min ${w.today.min}°` : null].filter(Boolean).join(' · '), w.today && w.today.rain != null ? `rain ${w.today.rain}%` : null].filter(Boolean).join(' · ');
      ask.idle(`${w.place || 'Fairfield'} · ${more}`);
      $('.hb-wxline', top).innerHTML = `<span class="hb-wxi" aria-hidden="true">${WX(w.now.code, w.now.day)}</span><b>${w.now.temp}°</b>`;
      $('.hb-wxline', top).title = `${w.place || 'Fairfield'}: ${w.now.temp}° ${more}`;
    } else $('.hb-wxline', top).textContent = '';
    if (up) {
      const down = up.filter((x) => x.down || x.up === false).length;
      const title = down ? `${down} of ${up.length} sites down` : `All ${up.length} sites up`;
      $('.hb-dotslot', top).innerHTML = `<a class="hb-hdot${down ? ' bad' : ''}" href="https://kennel.adrianlam.com/#health" target="_blank" rel="noopener" title="${title}" aria-label="${title}"><i class="hb-dot${down ? ' bad' : ''}" aria-hidden="true"></i><span>${down ? `${down} down` : `${up.length - down}/${up.length}`}</span></a>`;
    } else $('.hb-dotslot', top).textContent = '';
  };
  const draw = (d) => {
    const s = d.summary || {};
    const w = d.weather || {};
    const major = [...needs.values()].flat().filter((n) => n.level !== 'minor');
    const minor = [...needs.values()].flat().filter((n) => n.level === 'minor');
    const meals = s.meals && s.meals.configured !== false && !s.meals.error ? s.meals : null;
    const parcels = s.parcels && s.parcels.configured !== false && !s.parcels.error ? s.parcels : null;
    const trips = s.trips && s.trips.configured !== false && !s.trips.error ? s.trips : null;
    const away = (trips && trips.away) || [];
    const up = s.uptime && s.uptime.configured !== false && !s.uptime.error ? s.uptime : null;
    const down = up && Array.isArray(up.sites) ? up.sites.filter((x) => x.up === false) : [];
    drawTop(d);
    body.innerHTML = `
      <div class="hb-heads-host">${headsHtml(heads)}</div>
      ${d.briefing ? `<section class="hb-card hb-brief"><p>${esc(d.briefing.text)}</p></section>` : ''}
      ${major.length || minor.length ? `<section class="hb-card hb-needs"><h2>Needs you</h2><ul>${major.map((n) => `<li class="hb-need" data-level="${esc(n.level || '')}">${n.url ? `<a href="${esc(n.url)}" target="_blank" rel="noopener">` : '<span>'}<b>${esc(n.title || '')}</b>${n.text ? ` <span class="muted">${esc(n.text)}</span>` : ''}${n.url ? '</a>' : '</span>'}</li>`).join('')}</ul>
        ${minor.length ? `<p class="muted small hb-minor">${minor.map((n) => esc(n.title || n.text || '')).join(' · ')}</p>` : ''}</section>` : ''}
      <div class="hb-grid">
        <section class="hb-card hb-tasks"><h2><a href="#/tasks">Tasks</a></h2><div class="hb-tasks-host"></div></section>
        ${alertsCard ? '<section class="hb-card hb-alerts"><h2><a href="#/alerts">Alerts</a></h2><div class="hb-alerts-host"></div></section>' : ''}
        ${w.now ? `<section class="hb-card hb-weather"><h2>Weather <span class="muted small">${esc(w.place || '')}</span></h2>
          <p class="hb-wx-line"><span class="hb-wx-big">${WX(w.now.code, w.now.day)}</span><b>${w.now.temp}°</b> <span class="muted">${esc(w.now.text || '')}${w.now.feels != null ? `, feels ${w.now.feels}°` : ''}</span></p>
          <p class="muted small">Today ${w.today.min}° to ${w.today.max}°${w.today.rain != null ? `, ${w.today.rain}% chance of rain` : ''}</p>
          <div class="hb-hours">${(w.hours || []).map((x) => `<div><small>${esc(x.at)}</small><span>${WX(x.code, x.day)}</span><b>${x.temp}°</b>${x.rain ? `<small class="hb-rain">${x.rain}%</small>` : '<small>&nbsp;</small>'}</div>`).join('')}</div>
          <div class="hb-local-host">${localHtml(heads)}</div>
          <ul class="hb-days">${(w.days || []).slice(1).map((x) => `<li><span>${dayName(x.date)}</span><span>${WX(x.code)}</span><span class="muted">${x.min}°</span><b>${x.max}°</b><small class="hb-rain">${x.rain ? `${x.rain}%` : ''}</small></li>`).join('')}</ul>
</section>` : w.error ? `<section class="hb-card"><h2>Weather</h2><p class="muted small">${esc(w.error)}</p></section>` : ''}
        <section class="hb-card hb-deps"><h2>Departures</h2><div class="hb-deps-host">${departuresHtml(deps)}</div></section>
        ${tripsHtml(trips)}
        ${meals ? `<section class="hb-card hb-meals"><h2><a href="#/shop">Meals</a></h2><ul class="hb-list">${meals.meals.length ? meals.meals.map((m) => `<li><span class="hb-tag">${esc(MEAL_DAY(m.day, meals.today))} ${esc(m.type)}</span> ${m.url ? `<a href="${esc(m.url)}" target="_blank" rel="noopener">${esc(m.title)}</a>` : esc(m.title)}${m.totalMin ? ` <small class="muted">${m.totalMin} min</small>` : ''}</li>`).join('') : '<li class="muted">Nothing planned for the next few days.</li>'}</ul></section>` : ''}
        ${parcels && parcels.parcels ? `<section class="hb-card hb-parcels"><h2>Deliveries${parcels.today ? ` <span class="hb-count">${parcels.today} today</span>` : ''}<button type="button" class="hb-add" data-act="hb-parcel-add" aria-label="Add a parcel" title="Add a parcel">+</button></h2><ul class="hb-list">${parcels.parcels.filter((p) => p.status !== 'delivered').slice(0, 6).map((p) => `<li>${p.url ? `<a href="${esc(p.url)}" target="_blank" rel="noopener">` : '<span>'}<b>${esc(p.name)}</b> <small class="muted">${esc(p.label || '')}${p.eta ? ` · ${esc(p.eta)}` : ''}</small>${awayOn(p.eta, away) ? `<small class="hb-away">Arrives while you're away (${esc(awayOn(p.eta, away).name)}): hold it or redirect</small>` : ''}${p.url ? '</a>' : '</span>'}</li>`).join('') || `<li class="muted">${parcels.parcels.length ? 'Everything has arrived.' : 'Nothing on the way.'}</li>`}</ul></section>` : ''}
        ${down.length ? `<section class="hb-card hb-down"><h2>Down</h2><ul class="hb-list">${down.map((x) => `<li>🔴 ${esc(x.host || x.name || '')}</li>`).join('')}</ul></section>` : ''}
      </div>
      <p class="muted tiny hb-updated">Updated ${relTime(Date.parse(d.updated) || Date.now())} · <button type="button" class="linkish" data-act="hb-refresh">Refresh</button></p>`;
    if (tasksCard) tasksCard($('.hb-tasks-host', body));
    if (alertsCard) alertsCard($('.hb-alerts-host', body));
  };
  let last = null;
  let deps = null;
  try { deps = JSON.parse(localStorage.getItem('dogear:hub:deps') || 'null'); } catch { /* ignore */ }
  let heads = null;
  try { heads = JSON.parse(localStorage.getItem('dogear:hub:heads') || 'null'); } catch { /* ignore */ }
  const drawHeads = () => {
    const a = $('.hb-heads-host', body); if (a) a.innerHTML = headsHtml(heads);
    const b = $('.hb-local-host', body); if (b) b.innerHTML = localHtml(heads);
  };
  async function loadHeads() {
    try {
      heads = await api('GET', '/api/v1/hub/headsup');
      try { localStorage.setItem('dogear:hub:heads', JSON.stringify(heads)); } catch { /* full */ }
    } catch { /* keep the last one */ }
    if (alive) drawHeads();
  }
  const drawDeps = () => { const host = $('.hb-deps-host', body); if (host) host.innerHTML = departuresHtml(deps); };
  async function loadDeps() {
    try {
      deps = await api('GET', '/api/v1/hub/departures');
      try { localStorage.setItem('dogear:hub:deps', JSON.stringify(deps)); } catch { /* full */ }
    } catch (err) { if (!deps || deps.error) deps = { error: (err && err.message) || "Departures aren't available right now." }; }
    if (alive) drawDeps();
  }
  async function load(fresh = false) {
    try {
      const d = await api('GET', `/api/v1/hub/home${fresh ? '?fresh=1' : ''}`);
      if (!alive) return;
      last = d; draw(d);
      try { localStorage.setItem('dogear:hub:home', JSON.stringify(d)); } catch { /* full */ }
    } catch (err) { if (alive && !last) body.innerHTML = errorBox(err, 'Home'); }
    // "Needs you", part by part; hidden when nothing needs you.
    const parts = ['sites', 'security', 'domains', 'repos', 'usage', 'backups', 'ci', 'tests'];
    await Promise.all(parts.map(async (p) => {
      try { const r = await api('GET', `/api/v1/hub/needs/${p}${fresh ? '?fresh=1' : ''}`); needs.set(p, r.needs || []); } catch { needs.delete(p); }
    }));
    if (alive && last) draw(last);
  }
  try { const c = JSON.parse(localStorage.getItem('dogear:hub:home') || 'null'); if (c) { last = c; draw(c); } } catch { /* ignore */ }
  load();
  loadDeps();
  loadHeads();
  const onClick = (e) => {
    const a = e.target.closest('[data-act]');
    if (!a) return;
    if (a.dataset.act === 'hb-refresh') { e.preventDefault(); load(true); loadDeps(); loadHeads(); toast('Refreshing…'); }
    if (a.dataset.act === 'hb-retry') { e.preventDefault(); load(true); }
    if (a.dataset.act === 'hb-wx') e.preventDefault();
    if (a.dataset.act === 'hb-parcel-add') { e.preventDefault(); addParcel(); }
    if (a.dataset.act === 'hb-hide') { e.preventDefault(); hideAlert(a.dataset.id); }
  };
  // × on a transport alert: gone here at once, and on the dashboard and in Howl from then on.
  async function hideAlert(id) {
    const items = (heads && heads.heads && heads.heads.items) || [];
    const item = items.find((i) => i.id === id);
    if (!item) return;
    heads = { ...heads, heads: { ...heads.heads, items: items.filter((i) => i.id !== id) } };
    drawHeads();
    try {
      await api('POST', '/api/v1/hub/headsup/hide', { id, title: item.title, lines: item.lines || [] });
      try { localStorage.setItem('dogear:hub:heads', JSON.stringify(heads)); } catch { /* full */ }
      toast('Hidden. adrianlam.com Settings › Hidden alerts brings it back.');
    } catch (err) { toast(err.message || 'Could not hide it'); loadHeads(); }
  }
  // Deliveries card: add a parcel to Paws Parcels (tracking number, then an optional name).
  async function addParcel() {
    const number = await promptDialog('Add a parcel', { placeholder: 'Tracking number', ok: 'Next', label: 'Tracking number' });
    if (!number || !number.trim()) return;
    const name = await promptDialog('Name (optional)', { placeholder: 'e.g. New shoes', ok: 'Add', label: 'Name' });
    if (name === null || name === undefined) return;
    try {
      await api('POST', '/api/v1/hub/parcels/add', { number: number.trim(), name: name.trim() });
      toast('Parcel added'); load(true);
    } catch (err) { toast(err.message || 'Could not add the parcel'); }
  }
  el.addEventListener('click', onClick);
  const timer = setInterval(() => { if (document.visibilityState === 'visible') { load(); loadHeads(); } }, 5 * 60e3);
  // Departures: fetched every minute while visible; the minutes tick every 15 seconds in between.
  const depTimer = setInterval(() => { if (document.visibilityState === 'visible') loadDeps(); }, 60e3);
  const tick = setInterval(() => { for (const x of el.querySelectorAll('[data-dep]')) x.textContent = depWhen(x.dataset.dep); }, 15e3);
  const onVisible = () => { if (document.visibilityState === 'visible') loadDeps(); };
  document.addEventListener('visibilitychange', onVisible);
  return () => { alive = false; clearInterval(timer); clearInterval(depTimer); clearInterval(tick); document.removeEventListener('visibilitychange', onVisible); el.removeEventListener('click', onClick); ask.destroy(); };
}

// ----- Ask bar: the web homepage's quick answers (same engine, copied into assets/ask/) -----
const ASK_FILES = ['places.946d097c', 'time.d6f73cb1', 'money.3f44ba77', 'calc.12defb53', 'extras.f2b73004', 'core.c319dc06'];
let askLoad = null;
function loadAskEngine() {
  if (window.PointerCore) return Promise.resolve();
  if (!askLoad) {
    askLoad = ASK_FILES.reduce((p, f) => p.then(() => new Promise((ok, no) => {
      const sc = document.createElement('script'); sc.src = `/assets/ask/${f}.js`; sc.onload = ok; sc.onerror = no; document.head.append(sc);
    })), Promise.resolve()).catch((e) => { askLoad = null; throw e; });
  }
  return askLoad;
}
const ASK_HINT = 'Ask: 3pm london, 100 usd, next holiday…';
const ASK_TRY = ['100 usd to aud', '3pm melbourne in london', 'tip 15% on 86.40 split 3', "5'11 in cm", 'next holiday', 'weather'];
const ASK_KEY = 'dogear:ask';
const askFeeds = { rates: undefined, holidays: new Map() };

function askBar(getHome) {
  const el = document.createElement('form');
  el.className = 'ask'; el.setAttribute('role', 'search');
  el.innerHTML = `<span class="ask-i" aria-hidden="true">⌕</span><input type="search" class="ask-q" placeholder="${esc(ASK_HINT)}" aria-label="Quick answer" autocomplete="off" spellcheck="false" autocapitalize="off" enterkeyhint="done"><div class="ask-pop" role="status" aria-live="polite" hidden></div>`;
  const input = $('.ask-q', el);
  const pop = $('.ask-pop', el);
  let idleText = '';
  let current = null;
  const recent = () => { try { const r = JSON.parse(localStorage.getItem(ASK_KEY)); return Array.isArray(r) ? r.filter((x) => typeof x === 'string').slice(0, 6) : []; } catch { return []; } };
  const chips = (label, list) => `<p class="ask-try small"><span class="muted">${esc(label)}</span>${list.map((q) => `<button type="button" class="chip" data-q="${esc(q)}">${esc(q)}</button>`).join('')}</p>`;
  const ctx = () => {
    const P = window.PointerPlaces;
    const home = getHome();
    const w = home && home.weather;
    if (askFeeds.rates === undefined) {
      askFeeds.rates = null;
      api('GET', '/api/v1/hub/rates').then((r) => { askFeeds.rates = r; run(); }, () => { askFeeds.rates = false; });
    }
    return {
      now: Date.now(), home: P.lookup('Melbourne'), cities: [], h12: true, currency: 'AUD', currencies: [],
      rates: askFeeds.rates ? { ...askFeeds.rates, fetched: Date.now() } : null,
      holidays: (cc, year) => {
        const k = `${cc}:${year}`;
        if (!askFeeds.holidays.has(k)) {
          askFeeds.holidays.set(k, null);
          api('GET', `/api/v1/hub/holidays/${cc}/${year}`).then((r) => { askFeeds.holidays.set(k, r.holidays || []); run(); }, () => askFeeds.holidays.delete(k));
        }
        return askFeeds.holidays.get(k);
      },
      trains: () => ({ error: 'unavailable', message: 'Train times are on the web homepage.' }),
      weather: () => (!w ? null : w.error || !w.now ? { error: 'unavailable', message: "Weather isn't available." } : {
        place: w.place, now: { temp: w.now.temp, text: w.now.text || '', feels: w.now.feels, wind_kmh: w.now.wind },
        today: { min: w.today && w.today.min, max: w.today && w.today.max, rain_chance: w.today && w.today.rain },
      }),
    };
  };
  function run() {
    const text = input.value.trim();
    if (document.activeElement !== input && !text) { pop.hidden = true; return; }
    if (!window.PointerCore) { pop.innerHTML = '<p class="muted small">Loading quick answers…</p>'; pop.hidden = false; loadAskEngine().then(run, () => { pop.innerHTML = '<p class="muted small">Quick answers didn\'t load.</p>'; }); return; }
    pop.hidden = false;
    if (!text) { current = null; const r = recent(); pop.innerHTML = chips('Try', ASK_TRY) + (r.length ? chips('Recent', r) : ''); return; }
    const res = window.PointerCore.run(text, ctx());
    current = res.best;
    if (!current) { pop.innerHTML = `<p class="muted small">No answer for that yet.</p>${chips('Try', ASK_TRY)}`; return; }
    pop.innerHTML = `<div class="ask-a"><div class="ask-main"><p class="ask-big">${esc(current.main)}</p>${current.sub ? `<p class="muted small">${esc(current.sub)}</p>` : ''}</div>${current.copy ? '<button type="button" class="btn small" data-act="ask-copy">Copy</button>' : ''}</div>${(current.lines || []).length ? `<ul class="ask-lines small">${current.lines.map((l) => `<li>${esc(l)}</li>`).join('')}</ul>` : ''}`;
  }
  function remember() {
    const q = input.value.trim();
    if (!q || !current) return;
    try { localStorage.setItem(ASK_KEY, JSON.stringify([q, ...recent().filter((x) => x !== q)].slice(0, 6))); } catch { /* private mode */ }
  }
  function copy() {
    if (!current || !current.copy) return;
    remember();
    navigator.clipboard.writeText(current.copy).then(() => toast('Copied'), () => toast(current.copy));
  }
  input.addEventListener('focus', () => { input.placeholder = ASK_HINT; run(); });
  input.addEventListener('blur', () => { input.placeholder = idleText || ASK_HINT; setTimeout(() => { if (document.activeElement !== input && !input.value.trim()) pop.hidden = true; }, 150); remember(); });
  input.addEventListener('input', run);
  input.addEventListener('keydown', (e) => { if (e.key === 'Escape') { input.value = ''; input.blur(); pop.hidden = true; } });
  el.addEventListener('submit', (e) => { e.preventDefault(); copy(); });
  pop.addEventListener('mousedown', (e) => e.preventDefault());
  pop.addEventListener('click', (e) => {
    const c = e.target.closest('[data-q]');
    if (c) { input.value = c.dataset.q; input.focus(); run(); return; }
    if (e.target.closest('[data-act="ask-copy"]')) copy();
  });
  return {
    el,
    idle(text) { idleText = text || ''; if (document.activeElement !== input) input.placeholder = idleText || ASK_HINT; },
    destroy() { pop.hidden = true; },
  };
}

// ======================================================================
// Feeds (Paws), Reeder-style: sources, timeline, reader
// ======================================================================
const feedsState = { rowH: 90, subs: null, lists: new Map(), byId: new Map(), scroll: new Map(), counts: {}, countsLoading: {} };
const EDGE = 28; // px from the left edge where a swipe means back (phone)
// Shown when every article is read (Adrian: a random funny line instead of "All caught up"). One pick
// per page load, so redraws don't keep changing it.
const CAUGHT_UP = [
  "You've read the whole internet. Congratulations, it's yours now.",
  "Nothing left. The internet is buffering more for you.",
  "All read. The news will have to try harder.",
  "You beat the feed. The feed demands a rematch tomorrow.",
  "Zero unread. Somewhere, an editor is panicking.",
  "The well is dry. Go drink some actual water.",
  "That's all, folks. The writers are on a tea break.",
  "You've reached the end. There is no secret level.",
  "All clear. Even the typos have been read.",
  "Nothing new. The world is briefly behaving itself.",
  "Inbox zero's cooler cousin: feed zero.",
  "You read everything. Your attention span sends its thanks.",
  "The feed is empty. Touch some grass, it's free.",
  "No more articles. The robots are writing more as we speak.",
  "Done. You are now the most informed person in the room.",
  "All caught up. Time to pretend you were working.",
  "Nothing to see here. Literally.",
  "Every headline has been headlined.",
  "You've out-read the publishers. Impressive and slightly worrying.",
  "Empty. Like a fridge on a Sunday night.",
  "The presses have stopped. Go put the kettle on.",
  "You finished the internet. Please return it in good condition.",
  "All read. The scroll wheel needs a holiday.",
  "No news is good news. Allegedly.",
  "Feed cleared. Achievement unlocked: Well Informed.",
  "That's the lot. Come back when the world has done something.",
  "Nothing new under the sun. Or the RSS.",
  "All done. Your thumb has earned a rest.",
  "The feed is spotless. You could eat off it.",
  "You've read it all. Even the comments, probably.",
  "Nothing left but crumbs and the occasional cookie banner.",
  "Caught up. The news is now officially behind you.",
  "All read. Somewhere, a journalist sheds a single tear.",
  "Empty feed. The calm before the next hot take.",
  "That's everything. The internet will refill in 3, 2, 1...",
  "No unread. Your future self says thanks.",
  "All gone. Like biscuits near a dog.",
  "You win. The feed taps out.",
  "Done reading. Maybe go read a book? We won't tell.",
  "The feed has nothing left to say. Rare, for the internet.",
  "All quiet on the RSS front.",
  "You've hit the bottom. It's nicer down here than expected.",
  "All read. The headlines have run out of exclamation marks.",
  "Feed empty. Go and pat a dog.",
  "No more news. Enjoy the peace while it lasts.",
  "You've reached the edge of the known internet.",
  "Everything read. Even the bits you skimmed. We saw.",
  "All clear. The algorithm is confused you have free time.",
  "Nothing new. Have you tried refreshing your coffee?",
  "Finished. You're now 100% up to date and 0% behind.",
  "Feed: conquered. Kingdom: yours.",
  "All caught up. The news cycle is catching its breath.",
  "That's all there is. There isn't any more.",
  "No unread items. Please enjoy this complimentary silence.",
  "You read so fast the internet can't keep up.",
  "The feed is empty. The dog would like a walk now.",
  "All done. Stretch. Blink. Hydrate.",
  "Nothing left to read. Time to write something?",
  "All articles accounted for. Carry on.",
  "The feed is fresh out. New stock arriving shortly.",
  "You've read everything worth reading, and some things that weren't.",
  "Empty. Even the clickbait gave up.",
  "All caught up. You're basically a news anchor now.",
  "Nothing new. The world must be taking a nap.",
  "Feed empty. Your eyes may now leave the screen.",
  "Done and dusted. Mostly dusted.",
  "No more articles. The servers are sweating to make more.",
  "That's it. You've seen every hot take there is today.",
  "All read. Treat yourself to something with sprinkles.",
  "The feed is clean. Marie Kondo would be proud.",
  "Nothing unread. Not a single sausage.",
  "All caught up. Smug face permitted.",
  "You're at the end of the internet. Mind the gap.",
  "No new posts. The bloggers are all at brunch.",
  "Please collect your gold star at the front desk.",
  "All read. Go stare out a window like it's 1995.",
  "Nothing new. Even the tech news has run out of phones.",
  "Empty feed, full brain.",
  "You've read everything. The internet is now slightly emptier.",
  "All done. Nap recommended, but not required.",
  "No unread. The feed is having a quiet one.",
  "That's all the news that's fit to read.",
  "You're up to date. Time travel no longer needed.",
  "Done. The articles have been read and are resting comfortably.",
  "The feed has been licked clean.",
  "Nothing left. Not even a rumour.",
  "All read. Somewhere a dog wags in approval.",
  "No more stories. Make one of your own today.",
  "All caught up. The world can't surprise you now. Probably.",
  "Fully read. Fully fed.",
  "Empty. The words will be back after this short break.",
  "That's the end of the scroll. Please exit to the left.",
  "Nothing left to read. Even the weather is old news.",
  "All done. You've earned a biscuit. Maybe two.",
  "The feed is resting. Do not disturb.",
  "You read it all before it went cold.",
  "No unread. The internet owes you nothing.",
  "All caught up. Go and do something wonderful.",
  "The end. Fin. Finito. Pau.",
  "You may now return to your regularly scheduled life."
];
let caughtUpPick = null;
// Adrian 18 Dec: "Feed complete" on its own line, a blank line, then the random line.
function caughtUpHtml() { return `<p class="fd-done">Feed complete</p><p>${esc(caughtUp())}</p>`; }
function caughtUp() {
  if (caughtUpPick == null) caughtUpPick = CAUGHT_UP[Math.floor(Math.random() * CAUGHT_UP.length)];
  return caughtUpPick;
}

const STREAM_NAME = (s) => {
  if (s === 'all') return 'All unread';
  if (s === 'today') return 'Today';
  if (s === 'starred') return 'Starred';
  if (s.startsWith('label/')) return s.slice(6);
  const f = feedsState.subs && feedsState.subs.feeds.find((x) => x.id === s);
  return f ? f.title : 'Feed';
};
const imgUrl = (src, base) => { try { const u = new URL(src, base || undefined); return /^https?:$/.test(u.protocol) ? `/api/v1/feeds/img?u=${encodeURIComponent(u.href)}` : null; } catch { return null; } };

// Article HTML, cleaned: a short allowlist of tags and attributes, pictures through
// Dogear, links open outside. The page's CSP blocks scripts and inline handlers anyway.
const KEEP = new Set(['P', 'BR', 'A', 'B', 'STRONG', 'I', 'EM', 'U', 'S', 'DEL', 'INS', 'BLOCKQUOTE', 'UL', 'OL', 'LI', 'H1', 'H2', 'H3', 'H4', 'H5', 'H6', 'PRE', 'CODE', 'IMG', 'FIGURE', 'FIGCAPTION', 'TABLE', 'THEAD', 'TBODY', 'TFOOT', 'TR', 'TD', 'TH', 'CAPTION', 'HR', 'SUP', 'SUB', 'SPAN', 'DIV', 'SMALL', 'MARK', 'DL', 'DT', 'DD', 'ABBR', 'CITE', 'Q', 'KBD', 'TIME', 'SECTION', 'ARTICLE', 'ASIDE', 'HEADER', 'FOOTER', 'DETAILS', 'SUMMARY']);
const DROP = new Set(['SCRIPT', 'STYLE', 'NOSCRIPT', 'TEMPLATE', 'OBJECT', 'EMBED', 'FORM', 'INPUT', 'BUTTON', 'SELECT', 'TEXTAREA', 'LINK', 'META', 'BASE', 'SVG', 'MATH', 'CANVAS']);
// A lazy-loaded picture's real address: src, unless it's a placeholder; else data-src and friends,
// else the biggest srcset entry (also from a <picture>'s <source>).
const LAZY_ATTRS = ['data-src', 'data-lazy-src', 'data-original', 'data-url', 'data-hi-res-src'];
const fromSrcset = (v) => {
  const parts = String(v || '').split(/,\s+(?=\S)/).map((x) => x.trim().split(/\s+/)).filter((x) => x[0]);
  if (!parts.length) return '';
  const size = (d) => parseFloat(d || '1') * (/x$/.test(d || '') ? 1000 : 1) || 0;
  return parts.sort((a, b) => size(b[1]) - size(a[1]))[0][0];
};
function bestSrc(img, picture) {
  const src = img.getAttribute('src') || '';
  if (src && !/^data:/i.test(src) && !/\b(blank|spacer|placeholder|transparent|lazy)\b[^/]*\.(gif|png|svg)/i.test(src)) return src;
  for (const a of LAZY_ATTRS) if (img.getAttribute(a)) return img.getAttribute(a);
  const set = img.getAttribute('srcset') || img.getAttribute('data-srcset');
  if (set) return fromSrcset(set);
  const source = picture && picture.querySelector('source[srcset], source[data-srcset]');
  return source ? fromSrcset(source.getAttribute('srcset') || source.getAttribute('data-srcset')) : '';
}
// Lines that are only an advert marker ("Advertisement", "Story continues below", ...).
// Also The Age / SMH "gift article" and sharing prompts.
const PROMO_LINE = /^(no gift articles left|you('|’)ve used all (of )?your gift articles[^]*|\d+ more will become available[^]*|you have reached your maximum number of saved items[^]*|remove items from your saved list[^]*|\d+ ?\/ ?\d+|gift this article[^]*|you have \d+ gift articles? (left|remaining)[^]*|share this article[^]*|save articles? for later[^]*|add articles to your saved list[^]*|copy link|license this article|we're sorry, this feature is currently unavailable[^]*)\.?$/i;
const AD_LINE = /^(advertisement|advertisment|advert|sponsored( content)?|ad|ads|story continues below( advertisement)?|article continues below( advertisement)?|continue reading below|scroll to continue( with content)?)\.?$/i;

// A post that is just a picture (a comic, a photo of the day): no banner on top, no full-text fetch.
export const pictureOnly = (html) => /<img\b/i.test(html || '') && String(html || '').replace(/<[^>]*>/g, ' ').replace(/&[a-z#0-9]+;/gi, ' ').replace(/\s+/g, ' ').trim().length < 60;

export function cleanArticle(html, base) {
  // Handlers come off as text first, so parsing doesn't log CSP reports (they would be blocked anyway).
  const pre = String(html || '').replace(/\son[a-z]+\s*=\s*("[^"]*"|'[^']*'|[^\s>]+)/gi, '');
  const doc = new DOMParser().parseFromString(`<div>${pre}</div>`, 'text/html');
  const root = doc.body.firstElementChild || doc.body;
  // Pictures that only exist inside <noscript> (lazy loaders): keep them.
  for (const ns of [...root.querySelectorAll('noscript')]) {
    const inner = new DOMParser().parseFromString(`<div>${ns.textContent || ns.innerHTML}</div>`, 'text/html').body.firstElementChild;
    const img = inner && inner.querySelector('img');
    const prev = ns.previousElementSibling;
    if (img && !(prev && prev.tagName === 'IMG' && bestSrc(prev))) ns.replaceWith(doc.importNode(img, true));
  }
  for (const img of [...root.querySelectorAll('img')]) { const b = bestSrc(img, img.closest('picture')); if (b) img.setAttribute('src', b); }
  const walk = (node) => {
    for (const el of [...node.children]) {
      const tag = el.tagName;
      if (DROP.has(tag)) { el.remove(); continue; }
      if (tag === 'IFRAME' || tag === 'VIDEO' || tag === 'AUDIO') {
        const src = el.getAttribute('src') || (el.querySelector('source') && el.querySelector('source').getAttribute('src')) || '';
        let href = null; try { href = new URL(src, base || undefined).href; } catch { /* bad */ }
        if (href && /^https?:/.test(href)) { const a = doc.createElement('a'); a.href = href; a.textContent = tag === 'IFRAME' ? `▶ Open embedded content (${new URL(href).hostname})` : `▶ Play ${tag === 'VIDEO' ? 'video' : 'audio'}`; const p = doc.createElement('p'); p.append(a); el.replaceWith(p); walk(p); } else el.remove();
        continue;
      }
      if (tag === 'PICTURE') { const img = el.querySelector('img'); if (img) { el.replaceWith(img); walk({ children: [img] }); } else el.remove(); continue; }
      if (!KEEP.has(tag)) { el.replaceWith(...el.childNodes); continue; }
      for (const at of [...el.attributes]) {
        const n = at.name.toLowerCase();
        const ok = (tag === 'A' && n === 'href') || (tag === 'IMG' && (n === 'src' || n === 'alt' || n === 'width' || n === 'height')) || ((tag === 'TD' || tag === 'TH') && (n === 'colspan' || n === 'rowspan')) || (n === 'title') || (tag === 'TIME' && n === 'datetime');
        if (!ok) el.removeAttribute(at.name);
      }
      if (tag === 'A') {
        let href = el.getAttribute('href') || '';
        try { href = new URL(href, base || undefined).href; } catch { href = ''; }
        if (/^(https?:|mailto:)/i.test(href)) { el.setAttribute('href', href); el.setAttribute('target', '_blank'); el.setAttribute('rel', 'noopener noreferrer'); } else el.removeAttribute('href');
      }
      if (tag === 'IMG') {
        const src = imgUrl(el.getAttribute('src') || '', base);
        if (!src) { el.remove(); continue; }
        el.setAttribute('src', src); el.setAttribute('loading', 'lazy'); el.setAttribute('decoding', 'async');
        const w = +el.getAttribute('width');
        if (w && w < 3) { el.remove(); continue; } // tracking pixels
      }
      walk(el);
    }
  };
  walk(root);
  // Advert markers left as lines of their own.
  for (const el of [...root.querySelectorAll('p,div,span,small,figcaption,h3,h4,h5,h6,section,aside')]) {
    { const t = (el.textContent || '').trim(); if (el.isConnected && !el.querySelector('img') && (AD_LINE.test(t) || PROMO_LINE.test(t))) el.remove(); }
  }
  const tw = doc.createTreeWalker(root, 4);
  const ads = [];
  while (tw.nextNode()) { const t = tw.currentNode.nodeValue.trim(); if (AD_LINE.test(t) || PROMO_LINE.test(t)) ads.push(tw.currentNode); }
  ads.forEach((n) => n.remove());
  // The same picture twice in a row (placeholder + real copy): keep one.
  const seen = new Set();
  for (const img of [...root.querySelectorAll('img')]) { const k = img.getAttribute('src'); if (seen.has(k)) img.remove(); else seen.add(k); }
  // A picture's title text is its caption (xkcd's hover text, for example).
  for (const img of [...root.querySelectorAll('img[title]')]) {
    const t = (img.getAttribute('title') || '').trim();
    img.removeAttribute('title');
    if (!t || img.closest('figure')) continue;
    const fig = doc.createElement('figure'); const cap = doc.createElement('figcaption'); cap.textContent = t;
    img.replaceWith(fig); fig.append(img, cap);
  }
  // Headings shrink one step so the article's own title stays the biggest.
  for (const hh of [...root.querySelectorAll('h1,h2')]) { const n = doc.createElement('h3'); n.append(...hh.childNodes); hh.replaceWith(n); }
  return root.innerHTML;
}

async function loadSubs(force = false) {
  if (feedsState.subs && !force) return feedsState.subs;
  feedsState.subs = await api('GET', '/api/v1/feeds/subs');
  try { localStorage.setItem('dogear:fd:subs', JSON.stringify(feedsState.subs)); } catch { /* full */ }
  return feedsState.subs;
}
function cachedSubs() { try { return JSON.parse(localStorage.getItem('dogear:fd:subs') || 'null'); } catch { return null; } }
function adjustCounts(item, delta) {
  const subs = feedsState.subs;
  if (!subs || !delta) return;
  subs.unread = Math.max(0, subs.unread + delta);
  const f = subs.feeds.find((x) => x.id === item.feed);
  if (f) { f.unread = Math.max(0, f.unread + delta); const fo = subs.folders.find((x) => x.name === f.folder); if (fo) fo.unread = Math.max(0, fo.unread + delta); }
}

export async function setRead(item, read) {
  if (item.read === read) return;
  item.read = read; adjustCounts(item, read ? -1 : 1); fcache.saveState(item);
  document.dispatchEvent(new CustomEvent('dogear:feeds'));
  try { await api('POST', '/api/v1/feeds/mark', { ids: [item.id], read }); } catch (err) { item.read = !read; adjustCounts(item, read ? 1 : -1); document.dispatchEvent(new CustomEvent('dogear:feeds')); fail(err); }
}
async function setStar(item, starred) {
  item.starred = starred; fcache.saveState(item);
  // Starred lists loaded earlier are out of date now: load them again next time they show.
  for (const k of [...feedsState.lists.keys()]) if (k.startsWith('starred|') || k.includes('|s|')) feedsState.lists.delete(k);
  document.dispatchEvent(new CustomEvent('dogear:feeds'));
  try { await api('POST', '/api/v1/feeds/mark', { ids: [item.id], starred }); } catch (err) { item.starred = !starred; document.dispatchEvent(new CustomEvent('dogear:feeds')); fail(err); }
}
async function markMany(items, read) {
  const todo = items.filter((i) => i.read !== read);
  if (!todo.length) return;
  for (const i of todo) { i.read = read; adjustCounts(i, read ? -1 : 1); }
  document.dispatchEvent(new CustomEvent('dogear:feeds'));
  try { for (let k = 0; k < todo.length; k += 400) await api('POST', '/api/v1/feeds/mark', { ids: todo.slice(k, k + 400).map((i) => i.id), read }); }
  catch (err) { fail(err); }
}

// Phone confirm, Reeder style: a compact dark card with a red pill to go ahead and a grey
// pill to cancel. Tapping outside or Esc cancels.
function sheetConfirm(title, text, ok) {
  return new Promise((resolve) => {
    const wrap = document.createElement('div');
    wrap.className = 'fd-confirm';
    wrap.innerHTML = `<div class="fd-confirm-card" role="alertdialog" aria-modal="true" aria-label="${esc(title)}"><h2>${esc(title)}</h2><p>${esc(text)}</p><button type="button" class="fd-confirm-ok">${esc(ok)}</button><button type="button" class="fd-confirm-cancel">Cancel</button></div>`;
    const done = (v) => { wrap.remove(); document.removeEventListener('keydown', onKey, true); resolve(v); };
    const onKey = (e) => { if (e.key === 'Escape') { e.stopPropagation(); done(false); } };
    wrap.addEventListener('click', (e) => { if (e.target === wrap) done(false); });
    wrap.querySelector('.fd-confirm-ok').addEventListener('click', () => done(true));
    wrap.querySelector('.fd-confirm-cancel').addEventListener('click', () => done(false));
    document.addEventListener('keydown', onKey, true);
    document.body.append(wrap);
    wrap.querySelector('.fd-confirm-ok').focus();
  });
}

export function mountFeeds(el, rest = '') {
  // rest: '' (the main feed: unread) | 'sources' (feeds and folders, phone) | 's/<stream>' | 's/<stream>/a/<id>'
  // On a phone the Feeds tab opens on the main feed. Swiping in from the left edge goes back:
  // article -> its list, list -> feeds and folders.
  const m = /^s\/([^/]+)(?:\/a\/(\d+))?$/.exec(rest) || [];
  const sourcesOnly = rest === 'sources' && PHONE();
  const stream = m[1] ? decodeURIComponent(m[1]) : sourcesOnly ? null : 'all';
  const articleId = m[2] || null;
  const depth = articleId ? 'reader' : stream ? 'list' : 'sources';
  const listHash = (s) => (s === 'all' ? '#/feeds' : `#/feeds/s/${encodeURIComponent(s)}`);
  let query = '';
  let alive = true;
  let fetching = null;
  el.innerHTML = `${pageBar('📰 Feeds')}<div class="fd-wrap" data-depth="${depth}" data-size="${pref('size', 'm')}">
    <aside class="fd-sources" aria-label="Feeds"></aside><section class="fd-list" aria-label="Articles"></section><article class="fd-reader" aria-label="Article"></article></div>`;
  const wrap = $('.fd-wrap', el);
  const srcEl = $('.fd-sources', wrap);
  const listEl = $('.fd-list', wrap);
  const readEl = $('.fd-reader', wrap);
  // The filter (Starred / Unread / All) applies to every feed and folder, and to the counts in
  // the feed list.
  const starredOnly = () => pref('starredOnly', false) && stream !== 'starred';
  const unreadOnly = () => pref('unreadOnly', true) && stream !== 'starred' && !starredOnly();
  const showMode = () => (pref('starredOnly', false) ? 'starred' : pref('unreadOnly', true) ? 'unread' : 'all');
  // Sort order is kept per filter (Unread, Starred, Everything), chosen from the sort button.
  // Everything starts oldest to newest; Unread and Starred start from the old Oldest first switch.
  const orderMode = () => (stream === 'starred' ? 'starred' : showMode());
  const orderOf = (m) => pref(`order_${m}`, m === 'all' || pref('oldest', false) ? 'old' : 'new');
  const oldest = () => orderOf(orderMode()) === 'old';
  function setOrder(v) {
    if (orderOf(orderMode()) === v) return;
    setPref(`order_${orderMode()}`, v);
    feedsState.lists.clear(); listEl.scrollTop = 0; drawList(); loadList();
  }
  function sortMenu(anchor) {
    menu(anchor, [
      { heading: 'Sort' },
      { label: 'Newest first', checked: !oldest(), onClick: () => setOrder('new') },
      { label: 'Oldest first', checked: oldest(), onClick: () => setOrder('old') },
    ]);
  }
  const sortLabel = () => (oldest() ? 'Sort: oldest first' : 'Sort: newest first');
  const key = () => `${stream}|${starredOnly() ? 's' : unreadOnly() ? 'u' : 'a'}|${oldest() ? 'o' : 'n'}`;

  // ----- sources -----
  function drawSources() {
    const subs = feedsState.subs || cachedSubs();
    if (!subs) { srcEl.innerHTML = '<p class="muted fd-pad">Loading…</p>'; return; }
    const open = pref('openFolders', {});
    // Counts follow the filter: unread (from the subscription list), starred or all (asked of Paws).
    const mode = showMode();
    const other = mode === 'unread' ? null : feedsState.counts[mode];
    if (mode !== 'unread' && !other && !feedsState.countsLoading[mode]) {
      feedsState.countsLoading[mode] = true;
      api('GET', `/api/v1/feeds/counts?kind=${mode}`).then((r) => { feedsState.counts[mode] = r.counts || {}; feedsState.countsLoading[mode] = false; if (alive && !stream) drawSources(); }, () => { feedsState.countsLoading[mode] = false; });
    }
    const feedN = (f) => (mode === 'unread' ? f.unread : other ? other[f.id] || 0 : 0);
    const folderN = (fo) => (mode === 'unread' ? fo.unread : subs.feeds.filter((f) => f.folder === fo.name).reduce((a, f) => a + feedN(f), 0));
    const totalN = mode === 'unread' ? subs.unread : subs.feeds.reduce((a, f) => a + feedN(f), 0);
    const link = (s, label, n, icon = '', cls = '') => `<a class="fd-src${s === stream ? ' on' : ''} ${cls}" href="${listHash(s)}" data-stream="${esc(s)}">${icon}<span>${esc(label)}</span>${n ? `<small>${n}</small>` : ''}</a>`;
    const loose = subs.feeds.filter((f) => !f.folder);
    const seg = PHONE() ? `<div class="fd-ptools fd-src-tools"><span></span><div class="fd-seg fd-float" role="group" aria-label="Show">${[['starred', 'Starred', ICON.star], ['unread', 'Unread', ICON.dot], ['all', 'Everything', ICON.lines]].map(([v, l, ic]) => `<button type="button" data-act="fd-show" data-show="${v}" aria-label="${l}" aria-pressed="${mode === v}"${mode === v ? ' class="on"' : ''}>${ic}</button>`).join('')}</div><span></span></div>` : '';
    srcEl.innerHTML = `<div class="fd-src-head"><h2>Feeds</h2><button type="button" class="icon-btn" data-act="fd-add" aria-label="Add a feed" title="Add a feed">${ICONS.plus}</button><button type="button" class="icon-btn" data-act="fd-more" aria-label="Feed options">${ICONS.dots}</button>${homeCirc()}</div>
      <nav class="fd-smart">${link(mode === 'starred' ? 'starred' : 'all', mode === 'starred' ? 'All starred' : mode === 'unread' ? 'All unread' : 'All articles', totalN, `<span class="fd-ic">${mode === 'starred' ? ICONS.star : ICON.unread}</span>`)}${link('today', 'Today', 0, `<span class="fd-ic">${ICONS.calendar}</span>`)}${link('starred', 'Starred', 0, `<span class="fd-ic">${ICONS.star}</span>`)}</nav>
      <nav class="fd-folders">${subs.folders.map((fo) => `<div class="fd-folder${open[fo.name] ? ' open' : ''}" data-folder="${esc(fo.name)}">
        <div class="fd-folder-row"><button type="button" class="icon-btn tiny fd-twist" data-act="fd-twist" aria-label="Show feeds">${ICONS.chevron}</button>${link(`label/${fo.name}`, fo.name, folderN(fo), '', 'fd-folder-link')}</div>
        <div class="fd-folder-feeds">${subs.feeds.filter((f) => f.folder === fo.name).map((f) => link(f.id, f.title, feedN(f), '', 'fd-feed')).join('')}</div></div>`).join('')}
        ${loose.map((f) => link(f.id, f.title, feedN(f), '', 'fd-feed fd-loose')).join('')}</nav>
      ${subs.feeds.length ? '' : '<p class="muted fd-pad">No feeds yet. Add one with +.</p>'}${seg}`;
  }

  // ----- timeline -----
  function items() { return feedsState.lists.get(key()) || null; }
  function drawList() {
    if (!stream) return;
    if (PHONE()) { drawPhoneList(); return; }
    const L = items();
    const name = STREAM_NAME(stream);
    listEl.innerHTML = `<div class="fd-list-head">${PHONE() ? `<a class="icon-btn" href="#/feeds" aria-label="All feeds">${ICONS.back}</a>` : ''}<h2>${esc(name)}</h2>
      ${stream !== 'starred' ? `<button type="button" class="btn small ghost fd-toggle" data-act="fd-unread" title="Show unread only, or everything (U)">${unreadOnly() ? 'Unread' : 'All'}</button>` : ''}
      <button type="button" class="icon-btn fd-sort" data-act="fd-sort" aria-label="${sortLabel()}" title="${sortLabel()}" data-old="${oldest()}">${ICON.sort}</button>
      <button type="button" class="icon-btn" data-act="fd-markall" aria-label="Mark all as read" title="Mark all as read (A)">${ICON.checkAll}</button>
      <button type="button" class="icon-btn" data-act="fd-listmenu" aria-label="More">${ICONS.dots}</button></div>
      <div class="fd-items">${!L ? '<p class="muted fd-pad">Loading…</p>' : L.items.length ? L.items.map(rowHtml).join('') + (L.more ? `<p class="muted small fd-end fd-more-auto">Loading more…</p>${restHtml(L)}` : '<p class="muted small fd-end">That\'s everything.</p>') : `<div class="fd-empty">${unreadOnly() ? caughtUpHtml() : '<p>Nothing here yet.</p>'}</div>`}</div>`;
    const on = articleId && $(`.fd-row[data-id="${articleId}"]`, listEl);
    sizeRest();
    if (on) { on.classList.add('on'); if (!PHONE()) on.scrollIntoView({ block: 'nearest' }); }
    bindSwipes();
  }
  // Phone: the main feed, Reeder style. A round back button (feeds and folders), the title with
  // its unread count, search; articles grouped by day; a floating bar to mark all read and to
  // switch between starred, unread and everything.
  function unreadCount() {
    const subs = feedsState.subs || cachedSubs();
    if (!subs) return null;
    if (stream === 'all' || stream === 'today') return subs.unread;
    if (stream.startsWith('label/')) { const fo = subs.folders.find((x) => x.name === stream.slice(6)); return fo ? fo.unread : null; }
    const f = subs.feeds.find((x) => x.id === stream);
    return f ? f.unread : null;
  }
  const dayLabel = (t) => {
    const d = new Date(t); const now = new Date();
    const start = (x) => new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime();
    const days = Math.round((start(now) - start(d)) / 86400e3);
    if (days === 0) return 'Today';
    if (days === 1) return 'Yesterday';
    return d.toLocaleDateString(undefined, days < 7 ? { weekday: 'long' } : { weekday: 'short', day: 'numeric', month: 'short' });
  };
  const favicon = (it) => {
    let host = '';
    try { host = new URL(it.site || it.url).origin; } catch { host = null; }
    const fid = /^feed\/(\d+)$/.exec(it.feed || '');
    const fallback = host ? imgUrl(`${host}/favicon.ico`) || '' : '';
    // Paws' stored icon first (it finds icons sites declare in their pages); /favicon.ico if none.
    if (fid) return `<img class="fd-fav" alt="" loading="lazy" src="/api/v1/feeds/icon/${fid[1]}" data-fb="${esc(fallback)}">`;
    return host ? `<img class="fd-fav" alt="" loading="lazy" src="${esc(fallback)}">` : '<span class="fd-fav"></span>';
  };
  const phoneRow = (it) => `<a class="fd-row fd-prow${it.read ? ' read' : ''}" href="#/feeds/s/${encodeURIComponent(stream)}/a/${esc(it.id)}" data-id="${esc(it.id)}">
    <span class="fd-pmeta">${favicon(it)}<span class="fd-pfeed">${esc(it.feedTitle)}</span>${it.starred ? `<span class="fd-star">${ICON.star}</span>` : it.read ? '' : '<span class="fd-unread-dot"></span>'}<time>${new Date(it.published).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' })}</time></span>
    <b class="fd-row-title">${esc(it.title)}</b>${pref('previews', true) && it.snippet ? `<span class="fd-row-snip">${esc(it.snippet)}</span>` : ''}</a>`;
  function drawPhoneList() {
    const L = items();
    const show = stream === 'starred' ? 'starred' : showMode();
    const title = stream === 'all' ? (show === 'unread' ? 'Unread' : 'All articles') : STREAM_NAME(stream);
    const n = unreadCount();
    const sub = show === 'starred' ? (L ? `${L.items.length} starred` : '') : n == null ? '' : n === 0 ? 'No unread items' : `${n} unread item${n === 1 ? '' : 's'}`;
    const q = query.trim().toLowerCase();
    const list = L ? L.items.filter((it) => !q || `${it.title} ${it.snippet || ''} ${it.feedTitle}`.toLowerCase().includes(q)) : [];
    let last = '';
    const rows = list.map((it) => { const d = dayLabel(it.published); const head = d !== last ? `<h3 class="fd-day">${esc(d)}</h3>` : ''; last = d; return head + phoneRow(it); }).join('');
    const searchOpen = listEl.dataset.search === '1';
    const keepScroll = listEl.scrollTop;
    listEl.innerHTML = `<div class="fd-phead"><a class="fd-circ" href="#/feeds/sources" aria-label="Feeds and folders">${ICON.back}</a>
        <div class="fd-ptitle"><b>${esc(title)}</b><small>${esc(feedsState.refreshing ? 'Checking for new articles…' : sub)}</small></div>
        <button type="button" class="fd-circ fd-sort" data-act="fd-sort" aria-label="${sortLabel()}" data-old="${oldest()}">${ICON.sort}</button>
        <button type="button" class="fd-circ" data-act="fd-search" aria-label="Search">${ICON.search}</button>${homeCirc()}</div>
      <div class="fd-ptr" aria-hidden="true"><svg viewBox="0 0 24 24"><circle class="fd-ptr-bg" cx="12" cy="12" r="9"/><circle class="fd-ptr-arc" cx="12" cy="12" r="9" pathLength="100"/></svg></div>
      <div class="fd-psearch"${searchOpen ? '' : ' hidden'}><input type="search" placeholder="Search these articles" value="${esc(query)}" aria-label="Search these articles"></div>
      <div class="fd-items">${!L ? '<p class="muted fd-pad">Loading…</p>' : list.length ? rows + (L.more && !q ? `<p class="muted small fd-end fd-more-auto">Loading more…</p>${restHtml(L)}` : '<p class="muted small fd-end">That\'s everything.</p>') : q ? '<p class="muted fd-pad">Nothing matches.</p>' : `<div class="fd-empty">${show === 'unread' ? caughtUpHtml() : '<p>Nothing here yet.</p>'}</div>`}</div>
      <div class="fd-ptools"><button type="button" class="fd-circ fd-float" data-act="fd-markall" aria-label="Mark all as read">${ICON.check}</button>
        <div class="fd-seg fd-float" role="group" aria-label="Show">${[['starred', 'Starred', ICON.star], ['unread', 'Unread', ICON.dot], ['all', 'Everything', ICON.lines]].map(([v, l, ic]) => `<button type="button" data-act="fd-show" data-show="${v}" aria-label="${l}" aria-pressed="${show === v}"${show === v ? ' class="on"' : ''}>${ic}</button>`).join('')}</div></div>`;
    sizeRest();
    listEl.scrollTop = keepScroll;
    const input = $('.fd-psearch input', listEl);
    input.addEventListener('input', () => { query = input.value; const pos = input.selectionStart; drawPhoneList(); const i2 = $('.fd-psearch input', listEl); i2.focus(); try { i2.setSelectionRange(pos, pos); } catch { /* fine */ } });
    bindSwipes();
  }
  function setShow(v) {
    // Switching filters always shows fresh lists (read articles gone from Unread, new stars in Starred).
    feedsState.lists.clear();
    setPref('starredOnly', v === 'starred');
    if (v !== 'starred') setPref('unreadOnly', v === 'unread');
    if (!stream) { drawSources(); return; }
    if (stream === 'starred' && v !== 'starred') { location.hash = '#/feeds'; return; }
    if (stream === 'all' && v === 'starred') { location.hash = listHash('starred'); return; }
    // Read articles stay in the Unread list while you read through it; switching to another
    // filter and back starts it fresh, so the ones you've read are gone.
    feedsState.lists.delete(key());
    drawList(); loadList();
  }

  // Desktop rows look like Paws' list: site icon, one-line title, folder pill; source | time |
  // reading time; then Mark read, Star and Original. Phones keep the Reeder-style rows.
  const folderOf = (it) => { const f = feedsState.subs && feedsState.subs.feeds.find((x) => x.id === it.feed); return f && f.folder; };
  const rowHtml = (it) => { const fo = folderOf(it); return `<a class="fd-row fd-wrow${it.read ? ' read' : ''}" href="#/feeds/s/${encodeURIComponent(stream)}/a/${esc(it.id)}" data-id="${esc(it.id)}">
    <span class="fd-wline">${favicon(it)}<b class="fd-row-title">${esc(it.title)}</b>${fo ? `<span class="fd-pillcat">${esc(fo)}</span>` : ''}</span>
    <small class="fd-wmeta"><span>${esc(it.feedTitle)}</span><span>${relTime(it.published)}</span>${it.minutes ? `<span>${it.minutes} min read</span>` : ''}</small>
    <span class="fd-wacts"><button type="button" data-act="fd-row-read">${it.read ? `${ICON.ring} Mark unread` : `${ICON.tick} Mark read`}</button><button type="button" data-act="fd-row-star" class="${it.starred ? 'fd-on' : ''}">${ICON.star} ${it.starred ? 'Starred' : 'Star'}</button>${it.url ? `<button type="button" data-act="fd-row-open">${ICONS.open} Original</button>` : ''}</span></a>`; };
  // Room kept below the loaded articles for the unread ones not loaded yet, so the scroll bar
  // is sized for the whole list from the start instead of shrinking each time more load.
  // Sized from the unread count taken when the list first loaded (reading doesn't shrink it).
  // Capped at about 30 screens: on iPhone a much taller list shrinks the scroll indicator to
  // nothing (Adrian, 18 Dec: "Feeds scrollbar has disappeared").
  const restPx = (L) => {
    const left = Math.min((L.expected || 0) - L.items.length, 5000);
    const cap = 30 * (listEl.clientHeight || window.innerHeight || 800);
    return left > 0 ? Math.round(Math.min(left * feedsState.rowH, cap)) : 0;
  };
  const restHtml = (L) => {
    const px = restPx(L);
    return px > 0 ? `<div class="fd-rest" aria-hidden="true" style="height:${px}px"></div>` : '';
  };
  function sizeRest() {
    const rest = $('.fd-rest', listEl);
    const rows = listEl.querySelectorAll('.fd-row, .fd-prow');
    if (!rest || !rows.length || !rows[0].offsetHeight) return;
    const L = items();
    const top = rows[0].getBoundingClientRect().top;
    feedsState.rowH = (rows[rows.length - 1].getBoundingClientRect().bottom - top) / rows.length;
    rest.style.height = `${restPx(L)}px`;
  }
  // More articles load by themselves as you near the end of the list (no Load more button).
  let loadingMore = false;
  const nearEnd = () => {
    const L = items();
    if (!L || !L.more || loadingMore || query.trim() || !listEl.clientHeight) return;
    const rest = $('.fd-rest', listEl);
    const left = rest ? rest.getBoundingClientRect().top - listEl.getBoundingClientRect().top - listEl.clientHeight : listEl.scrollHeight - listEl.scrollTop - listEl.clientHeight;
    if (left > 900) return;
    loadingMore = true;
    loadList(true).finally(() => { loadingMore = false; });
  };
  listEl.addEventListener('scroll', nearEnd, { passive: true });
  async function loadList(more = false) {
    if (!stream) return;
    const k = key();
    const cur = feedsState.lists.get(k);
    const q = new URLSearchParams({ s: stream, n: '40' });
    if (unreadOnly()) q.set('unread', '1');
    if (starredOnly()) q.set('starred', '1');
    if (oldest()) q.set('oldest', '1');
    if (more && cur && cur.more) q.set('c', cur.more);
    // Speed (Adrian, 21 Dec "optimise app"): the copy saved on this device shows at once while
    // the fresh list loads, instead of a blank "Loading…" on every start.
    let fetched = false;
    if (!more && !cur) fcache.loadList(k).then((saved) => {
      if (fetched || !alive || !saved || !saved.items.length || feedsState.lists.get(k)) return;
      for (const it of saved.items) if (!feedsState.byId.has(it.id)) feedsState.byId.set(it.id, it);
      const items = saved.items.map((it) => feedsState.byId.get(it.id)).filter((it) => !unreadOnly() || !it.read);
      if (!items.length) return;
      feedsState.lists.set(k, { items, more: null, cached: true });
      if (key() === k) drawList();
    }).catch(() => {});
    try {
      const r = await api('GET', `/api/v1/feeds/items?${q}`);
      fetched = true;
      if (!alive) return;
      for (const it of r.items) feedsState.byId.set(it.id, feedsState.byId.get(it.id) ? Object.assign(feedsState.byId.get(it.id), it) : it);
      const got = r.items.map((it) => feedsState.byId.get(it.id));
      // Items read in this session stay in the unread list until it is reloaded, like Reeder.
      let items = more && cur ? cur.items.concat(got.filter((x) => !cur.items.includes(x))) : got;
      // A reload of the unread list keeps the articles read since it was opened (they'd vanish otherwise).
      if (!more && cur && k.includes('|u|')) {
        const kept = cur.items.filter((x) => x.read && !items.includes(x));
        if (kept.length) {
          const dir = oldest() ? 1 : -1;
          items = items.concat(kept).sort((a, b) => dir * (a.published - b.published));
        }
      }
      const expected = more && cur ? cur.expected : unreadOnly() ? unreadCount() || 0 : 0;
      feedsState.lists.set(k, { items, more: r.more, expected });
      fcache.saveList(k, items, r.more).then(() => { if (!more) fetchAhead(items); });
      drawList();
      // A short list (or a tall screen): keep filling until it scrolls.
      if (r.more) setTimeout(nearEnd, 0);
      if (articleId && !readEl.dataset.shown) drawReader();
    } catch (err) {
      // No signal: show the copy saved on this device, if there is one.
      const saved = !more && !cur ? await fcache.loadList(k).catch(() => null) : null;
      if (alive && saved && saved.items.length) {
        for (const it of saved.items) if (!feedsState.byId.has(it.id)) feedsState.byId.set(it.id, it);
        feedsState.lists.set(k, { items: saved.items.map((it) => feedsState.byId.get(it.id)), more: null, offline: true });
        drawList();
        if (articleId && !readEl.dataset.shown) drawReader();
        toast(`Offline: showing articles saved on this device`);
        return;
      }
      if (alive) $('.fd-items', listEl) ? ($('.fd-items', listEl).innerHTML = errorBox(err, 'Feeds')) : (listEl.innerHTML = errorBox(err, 'Feeds'));
    }
  }

  // ----- reader -----
  function neighbours() {
    const L = items();
    const list = L ? L.items : [];
    const i = list.findIndex((x) => x.id === articleId);
    return { prev: i > 0 ? list[i - 1] : null, next: i >= 0 && i < list.length - 1 ? list[i + 1] : null, i, list };
  }
  function drawReader() {
    if (!articleId) { readEl.innerHTML = PHONE() ? '' : '<div class="fd-reader-empty muted"><p>Pick an article.</p><p class="small">Keys: J/K next and previous, M read, S star, V open, A mark all read.</p></div>'; return; }
    const it = feedsState.byId.get(articleId);
    if (!it) {
      readEl.innerHTML = '<p class="muted fd-pad">Loading…</p>';
      // Not in the list being shown (already read, or opened from Home): fetch it on its own.
      if (!fetching) {
        fetching = api('GET', `/api/v1/feeds/item/${encodeURIComponent(articleId)}`).then((r) => { if (!alive) return; feedsState.byId.set(r.item.id, r.item); drawReader(); }, (err) => fcache.getItem(articleId).then((x) => { if (!alive) return; if (x) { feedsState.byId.set(x.id, { ...x.item, fullHtml: x.fullHtml || undefined }); drawReader(); } else readEl.innerHTML = errorBox(err, 'This article'); }));
      }
      return;
    }
    readEl.dataset.shown = '1';
    const { prev, next } = neighbours();
    if (!it.read && pref('markOnOpen', true)) setRead(it, true);
    if (PHONE()) { drawPhoneReader(it, prev, next); loadFull(it); if (next) loadFull(next); return; }
    readEl.innerHTML = `<div class="fd-reader-bar">
        ${PHONE() ? `<a class="icon-btn" href="${listHash(stream)}" aria-label="Back to the list">${ICONS.back}</a>` : ''}
        <button type="button" class="icon-btn" data-act="fd-read" aria-label="${it.read ? 'Mark unread' : 'Mark read'}" title="${it.read ? 'Mark unread' : 'Mark read'} (M)">${it.read ? ICON.read : ICON.unread}</button>
        <button type="button" class="icon-btn${it.starred ? ' fd-on' : ''}" data-act="fd-star" aria-label="${it.starred ? 'Unstar' : 'Star'}" title="Star (S)">${ICONS.star}</button>
        <span class="de-grow"></span>
        <button type="button" class="icon-btn" data-act="fd-size" aria-label="Text size" title="Text size">${ICON.text}</button>
        ${it.url ? `<button type="button" class="icon-btn" data-act="fd-share" aria-label="Share" title="Share">${ICONS.share}</button><a class="icon-btn" href="${esc(it.url)}" target="_blank" rel="noopener noreferrer" aria-label="Open the original" title="Open the original (V)">${ICONS.open}</a>` : ''}
        <button type="button" class="icon-btn" data-act="fd-prev" aria-label="Previous" title="Previous (K)" ${prev ? '' : 'disabled'}>${ICON.up}</button>
        <button type="button" class="icon-btn" data-act="fd-next" aria-label="Next" title="Next (J)" ${next ? '' : 'disabled'}>${ICON.down}</button></div>
      <div class="fd-article"><p class="fd-art-feed">${esc(it.feedTitle)}</p><h1>${it.url ? `<a href="${esc(it.url)}" target="_blank" rel="noopener noreferrer">${esc(it.title)}</a>` : esc(it.title)}</h1>
        <p class="muted small">${[it.author, new Date(it.published).toLocaleString(undefined, { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' }), `${it.minutes} min read`].filter(Boolean).map(esc).join(' · ')}</p>
        ${it.audio ? `<p><a class="btn small" href="${esc(it.audio)}" target="_blank" rel="noopener noreferrer">▶ Play episode</a></p>` : ''}
        <div class="fd-body">${cleanArticle(it.fullHtml || it.html, it.url)}</div>
        ${next ? `<a class="fd-next-card" href="#/feeds/s/${encodeURIComponent(stream)}/a/${esc(next.id)}"><small class="muted">Next</small><b>${esc(next.title)}</b></a>` : '<p class="muted small fd-end">End of the list.</p>'}</div>`;
    readEl.scrollTop = 0;
    loadFull(it); if (next) loadFull(next);
  }

  // Phone article, Reeder style: round back button and a pill (text size, share) on top; the
  // usual heading, then the article's picture; a floating bar at the bottom for
  // read, star, the original page, and previous / next.
  function drawPhoneReader(it, prev, next) {
    let body = cleanArticle(it.fullHtml || it.html, it.url);
    // The article's picture goes on top; the same picture further down is dropped.
    const solo = pictureOnly(it.html);
    const hero = !solo && it.image && imgUrl(it.image, it.url);
    const showHero = !!hero;
    if (hero) {
      const tag = body.match(new RegExp(`<img[^>]*src="${esc(hero).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}"[^>]*>`));
      if (tag) body = body.replace(tag[0], '').replace(/<figure>\s*<figcaption>.*?<\/figcaption>\s*<\/figure>/s, '');
    }
    readEl.innerHTML = `<div class="fd-rtop"><a class="fd-circ fd-float" href="${listHash(stream)}" aria-label="Back to the list">${ICON.back}</a>
        <div class="fd-pill fd-float"><button type="button" data-act="fd-size" aria-label="Text size"><span class="fd-aa">Aa</span></button>${it.url ? `<button type="button" data-act="fd-share" aria-label="Share">${ICON.share}</button>` : ''}</div></div>
      <div class="fd-article fd-particle${solo ? ' fd-solo' : ''}">
        <header class="fd-phead2">
          <p class="fd-pkick">${esc([it.feedTitle, it.author].filter(Boolean).join(' – '))}</p>
          <h1>${it.url ? `<a href="${esc(it.url)}" target="_blank" rel="noopener noreferrer">${esc(it.title)}</a>` : esc(it.title)}</h1>
          <p class="fd-pwhen">${esc(new Date(it.published).toLocaleString(undefined, { day: 'numeric', month: 'long', year: 'numeric', hour: 'numeric', minute: '2-digit' }))}${it.minutes ? ` · ${it.minutes} min read` : ''}</p>
        </header>
        ${showHero ? `<img class="fd-hero" alt="" src="${esc(hero)}">` : ''}
        ${it.audio ? `<p><a class="btn small" href="${esc(it.audio)}" target="_blank" rel="noopener noreferrer">▶ Play episode</a></p>` : ''}
        <div class="fd-body">${body}</div>
        </div>
      <div class="fd-rtools"><div class="fd-pill fd-float">
          <button type="button" data-act="fd-read" aria-label="${it.read ? 'Mark unread' : 'Mark read'}">${it.read ? ICON.ring : ICON.dot}</button>
          <button type="button" data-act="fd-star" class="${it.starred ? 'fd-on' : ''}" aria-label="${it.starred ? 'Unstar' : 'Star'}">${ICON.star}</button>
          ${it.url ? `<a href="${esc(it.url)}" target="_blank" rel="noopener noreferrer" aria-label="Open the original page">${ICON.page}</a>` : ''}</div>
        <div class="fd-pill fd-float"><button type="button" data-act="fd-prev" aria-label="Previous" ${prev ? '' : 'disabled'}>${ICON.up}</button><button type="button" data-act="fd-next" aria-label="Next" ${next ? '' : 'disabled'}>${ICON.down}</button></div></div>`;
    readEl.scrollTop = 0;
  }

  // Full article text: the feed's copy shows at once; the full text from the original page
  // (fetched by Paws, kept there) replaces it when it arrives. The next article is fetched ahead.
  function loadFull(it) {
    if (!it || !it.url || it.fullHtml !== undefined || !pref('fullText', true) || pictureOnly(it.html)) return;
    it.fullHtml = null;
    const show = () => {
      if (!alive || !it.fullHtml || articleId !== it.id) return;
      const body = $('.fd-body', readEl);
      if (!body) return;
      body.innerHTML = cleanArticle(it.fullHtml, it.url);
      const hero = $('.fd-hero', readEl);
      if (hero) for (const img of body.querySelectorAll('img')) if (img.getAttribute('src') === hero.getAttribute('src')) img.remove();
    };
    // Saved on this device already (read before, or fetched ahead): no need to ask Paws.
    fcache.getItem(it.id).then((x) => {
      if (x && x.fullHtml) { it.fullHtml = x.fullHtml; show(); return; }
      fetchFull(it, show);
    }, () => fetchFull(it, show));
  }
  function fetchFull(it, show) {
    api('POST', `/api/v1/feeds/item/${encodeURIComponent(it.id)}/full`, {}).then((r) => {
      it.fullHtml = r && r.html ? r.html : false;
      if (it.fullHtml) fcache.saveFull(it.id, it.fullHtml);
      show();
    }, () => { it.fullHtml = false; });
  }
  // Full text for the newest unread articles is fetched ahead, a few at a time, so they can be
  // read offline. Paws allows 30 fetches from websites a minute (copies it already has are
  // free, and opening articles shares the rest), so this takes up to 20, one every 3 seconds.
  let aheadRunning = false;
  async function fetchAhead(list) {
    if (aheadRunning || !pref('fullText', true) || !navigator.onLine) return;
    aheadRunning = true;
    try {
      const want = list.filter((it) => !it.read && it.url && !pictureOnly(it.html)).slice(0, 40);
      const ids = (await fcache.missingFull(want.map((it) => it.id))).slice(0, 20);
      for (const id of ids) {
        if (!alive || !navigator.onLine) break;
        const it = feedsState.byId.get(id);
        if (!it || it.fullHtml) continue;
        const r = await api('POST', `/api/v1/feeds/item/${encodeURIComponent(id)}/full`, {}).catch(() => null);
        if (r && r.html) { it.fullHtml = r.html; await fcache.saveFull(id, r.html); }
        await new Promise((res) => setTimeout(res, 3000));
      }
    } finally { aheadRunning = false; }
  }

  // ----- actions -----
  const go = (s, id) => { location.hash = `#/feeds/s/${encodeURIComponent(s)}${id ? `/a/${id}` : ''}`; };
  const step = (d) => { const { prev, next, list } = neighbours(); const t = d > 0 ? (articleId ? next : list[0]) : prev; if (t) go(stream, t.id); };
  // Marks only the articles loaded in the list (and matching a search), not ones further down
  // that haven't loaded yet (Adrian, 18 Dec).
  async function markAll() {
    const L = items();
    const q = query.trim().toLowerCase();
    const shown = L ? L.items.filter((it) => !it.read && (!q || `${it.title} ${it.snippet || ''} ${it.feedTitle}`.toLowerCase().includes(q))) : [];
    if (!shown.length) { toast('Nothing unread here'); return; }
    const what = `${shown.length} ${shown.length === 1 ? 'item' : 'items'}`;
    if (!(await (PHONE() ? sheetConfirm('Please confirm', `Mark these ${what} as read?`, 'Mark read') : confirmDialog(`Mark the ${what} shown as read?`, 'Only the articles loaded in this list are marked read.', { ok: 'Mark read' })))) return;
    await markMany(shown, true);
    await loadSubs(true).catch(() => {});
    // Unread list (Adrian, 18 Dec): the read articles leave the screen, then the unread ones not yet
    // loaded are fetched and shown from the top (or a caught-up line when there are none).
    if (unreadOnly()) {
      const cur = items();
      if (cur) cur.items = cur.items.filter((it) => !it.read);
      listEl.scrollTo({ top: 0 });
      drawSources(); drawList();
      await loadList();
      return;
    }
    drawSources(); drawList();
  }
  async function addFeed() {
    const url = await promptDialog('Add a feed', { placeholder: 'https://example.com or its feed address', ok: 'Add', label: 'Site or feed address' });
    if (!url) return;
    const folders = (feedsState.subs && feedsState.subs.folders) || [];
    let folder = '';
    if (folders.length) folder = (await promptDialog('Folder (optional)', { placeholder: folders.map((f) => f.name).join(', '), ok: 'Add', label: 'Folder name' })) || '';
    try {
      await api('POST', '/api/v1/feeds/subscribe', { url: /^https?:/i.test(url) ? url : `https://${url}`, folder: folder.trim() || undefined });
      toast('Feed added. New articles arrive at the next refresh.');
      await loadSubs(true); drawSources();
    } catch (err) { fail(err); }
  }
  function feedMenu(anchor, s) {
    const subs = feedsState.subs; if (!subs) return;
    const feed = subs.feeds.find((f) => f.id === s);
    const folderName = s.startsWith('label/') ? s.slice(6) : null;
    menu(anchor, [
      { label: 'Mark all as read', icon: ICON.checkAll, onClick: () => { if (s === stream) markAll(); else go(s); } },
      feed ? { label: 'Rename…', icon: '✎', onClick: async () => { const t = await promptDialog('Rename feed', { value: feed.title }); if (t) { await api('POST', '/api/v1/feeds/edit', { id: feed.id, title: t }).catch(fail); await loadSubs(true); drawSources(); } } } : null,
      feed ? { label: 'Move to folder…', icon: '📁', onClick: async () => { const t = await promptDialog('Folder', { value: feed.folder || '', placeholder: 'Leave empty for none' }); if (t !== null && t !== undefined) { await api('POST', '/api/v1/feeds/edit', { id: feed.id, folder: t.trim() }).catch(fail); await loadSubs(true); drawSources(); } } } : null,
      feed && feed.site ? { label: 'Open website', icon: ICONS.open, onClick: () => window.open(feed.site, '_blank', 'noopener') } : null,
      folderName ? { label: 'Rename folder…', icon: '✎', onClick: async () => { const t = await promptDialog('Rename folder', { value: folderName }); if (t && t !== folderName) { await api('POST', '/api/v1/feeds/folder', { from: folderName, to: t }).catch(fail); await loadSubs(true); if (stream === s) go(`label/${t}`); else drawSources(); } } } : null,
      folderName ? { label: 'Remove folder (keep feeds)', icon: ICONS.trash, danger: true, onClick: async () => { if (await confirmDialog(`Remove the folder “${folderName}”?`, 'Its feeds stay, outside any folder.', { ok: 'Remove', danger: true })) { await api('POST', '/api/v1/feeds/folder', { name: folderName, remove: true }).catch(fail); await loadSubs(true); drawSources(); } } } : null,
      feed ? '-' : null,
      feed ? { label: 'Unsubscribe', icon: ICONS.trash, danger: true, onClick: async () => { if (await confirmDialog(`Unsubscribe from “${feed.title}”?`, 'Its articles go too.', { ok: 'Unsubscribe', danger: true })) { await api('POST', '/api/v1/feeds/edit', { id: feed.id, unsubscribe: true }).catch(fail); await loadSubs(true); if (stream === s) go('all'); else drawSources(); } } } : null,
    ]);
  }
  function optionsMenu(anchor) {
    const flip = (k, d) => () => { setPref(k, !pref(k, d)); feedsState.lists.clear(); drawList(); loadList(); };
    menu(anchor, [
      { heading: 'Articles' },
      { label: 'Show unread only', checked: pref('unreadOnly', true), onClick: flip('unreadOnly', true) },
      { label: 'Oldest first', checked: oldest(), onClick: () => setOrder(oldest() ? 'new' : 'old') },
      { label: 'Load full article text', checked: pref('fullText', true), onClick: () => setPref('fullText', !pref('fullText', true)) },
      { label: 'Mark read when opened', checked: pref('markOnOpen', true), onClick: () => setPref('markOnOpen', !pref('markOnOpen', true)) },
      { label: 'Mark read while scrolling', checked: pref('markOnScroll', false), onClick: () => setPref('markOnScroll', !pref('markOnScroll', false)) },
      { label: 'Show previews', checked: pref('previews', true), onClick: () => { setPref('previews', !pref('previews', true)); drawList(); } },
      { label: 'Show pictures', checked: pref('thumbs', true), onClick: () => { setPref('thumbs', !pref('thumbs', true)); drawList(); } },
      { heading: 'Saved for offline reading' },
      ...fcache.KEEP_CHOICES.map((n) => ({ label: `Keep ${n} days`, checked: fcache.keepDays() === n, onClick: () => { fcache.setKeepDays(n); toast(`Articles are kept on this device for ${n} days`); } })),
      { label: 'Clear saved articles', icon: ICONS.trash, onClick: async () => { const n = await fcache.clearAll(); toast(n ? `Cleared ${n} saved article${n === 1 ? '' : 's'}` : 'Nothing saved yet'); } },
      '-',
      { label: 'Refresh feeds and counts', icon: ICONS.history, onClick: async () => { feedsState.lists.clear(); await loadSubs(true).catch(fail); drawSources(); loadList(); } },
      { label: 'Open Paws', icon: ICONS.open, onClick: () => window.open('https://paws.adrianlam.com/', '_blank', 'noopener') },
    ]);
  }
  function rowMenu(anchor, it) {
    const { list } = neighbours();
    const i = (items() ? items().items : []).indexOf(it);
    menu(anchor, [
      // The mark-all options come first (Adrian uses them most).
      { label: 'Mark all above as read', icon: ICON.up, onClick: () => markMany((items() || { items: [] }).items.slice(0, i), true) },
      { label: 'Mark all below as read', icon: ICON.down, onClick: () => markMany((items() || { items: [] }).items.slice(i + 1), true) },
      '-',
      { label: it.read ? 'Mark unread' : 'Mark read', icon: it.read ? ICON.unread : ICON.read, onClick: () => setRead(it, !it.read) },
      { label: it.starred ? 'Unstar' : 'Star', icon: ICONS.star, onClick: () => setStar(it, !it.starred) },
      '-',
      it.url ? { label: 'Open the original', icon: ICONS.open, onClick: () => window.open(it.url, '_blank', 'noopener') } : null,
      it.url ? { label: 'Copy link', icon: ICONS.link, onClick: () => navigator.clipboard.writeText(it.url).then(() => toast('Link copied'), fail) } : null,
      { label: 'Add to my to-dos', icon: ICONS.check || ICON.check, onClick: () => addTodo(it) },
    ].filter(Boolean), { align: 'end' });
    void list;
  }
  // A to-do in Dogear's Inbox with the article's title, and its link in the notes.
  async function addTodo(it) {
    try {
      await api('POST', '/api/v1/quick/tasks', { title: it.title, notes: it.url || '' });
      toast('Added to your to-dos');
    } catch (err) { fail(err); }
  }
  function sizeMenu(anchor) {
    const set = (v) => () => { setPref('size', v); wrap.dataset.size = v; };
    const cur = pref('size', 'm');
    menu(anchor, [['s', 'Small'], ['m', 'Medium'], ['l', 'Large'], ['xl', 'Extra large']].map(([v, l]) => ({ label: l, checked: cur === v, onClick: set(v) })), { align: 'end' });
  }

  // Swipe a row on touch: right = read/unread, left = star.
  function bindSwipes() {
    if (!('ontouchstart' in window)) return;
    for (const row of $$('.fd-row', listEl)) {
      let x0 = 0, y0 = 0, dx = 0, moving = false;
      row.addEventListener('touchstart', (e) => { x0 = e.touches[0].clientX; y0 = e.touches[0].clientY; dx = 0; moving = false; }, { passive: true });
      row.addEventListener('touchmove', (e) => {
        if (x0 < EDGE) return; // from the edge: that swipe means back
        const x = e.touches[0].clientX - x0, y = e.touches[0].clientY - y0;
        if (!moving && Math.abs(x) > 12 && Math.abs(x) > Math.abs(y) * 1.5) moving = true;
        if (moving) { dx = Math.max(-110, Math.min(110, x)); row.style.transform = `translateX(${dx}px)`; row.dataset.swipe = dx > 60 ? 'read' : dx < -60 ? 'star' : ''; }
      }, { passive: true });
      row.addEventListener('touchend', () => {
        row.style.transform = ''; const act = row.dataset.swipe; row.dataset.swipe = '';
        if (!moving) return;
        row.addEventListener('click', (e) => e.preventDefault(), { once: true, capture: true });
        const it = feedsState.byId.get(row.dataset.id);
        if (it && act === 'read') setRead(it, !it.read);
        if (it && act === 'star') setStar(it, !it.starred);
      });
    }
  }

  // Mark read while scrolling: rows that scroll off the top.
  let io = null;
  function watchScroll() {
    if (io) io.disconnect();
    if (!pref('markOnScroll', false) || !('IntersectionObserver' in window)) return;
    io = new IntersectionObserver((ents) => {
      for (const e of ents) if (!e.isIntersecting && e.boundingClientRect.bottom < (e.rootBounds ? e.rootBounds.top : 0) + 4) { const it = feedsState.byId.get(e.target.dataset.id); if (it && !it.read) setRead(it, true); }
    }, { root: listEl, threshold: 0 });
    for (const r of $$('.fd-row', listEl)) io.observe(r);
  }

  // Tap a picture in an article: it opens on its own with its caption. Tap it, or swipe right,
  // to go back to the article.
  function openPicture(img) {
    const fig = img.closest('figure');
    const cap = (fig && fig.querySelector('figcaption') && fig.querySelector('figcaption').textContent.trim()) || img.getAttribute('alt') || '';
    const box = document.createElement('div');
    box.className = 'fd-lightbox';
    box.setAttribute('role', 'dialog'); box.setAttribute('aria-label', 'Picture');
    box.innerHTML = `<img alt="${esc(img.getAttribute('alt') || '')}" src="${esc(img.currentSrc || img.src)}">${cap ? `<p>${esc(cap)}</p>` : ''}`;
    let sx = null, sy = 0;
    const close = () => { box.remove(); document.removeEventListener('keydown', onEsc, true); };
    const onEsc = (ev) => { if (ev.key === 'Escape') { ev.stopPropagation(); close(); } };
    box.addEventListener('click', close);
    box.addEventListener('touchstart', (ev) => { ev.stopPropagation(); sx = ev.touches[0].clientX; sy = ev.touches[0].clientY; }, { passive: true });
    box.addEventListener('touchmove', (ev) => ev.stopPropagation(), { passive: true });
    box.addEventListener('touchend', (ev) => {
      ev.stopPropagation();
      const t = ev.changedTouches[0];
      if (sx != null && t.clientX - sx > 60 && Math.abs(t.clientY - sy) < 80) { ev.preventDefault(); close(); }
      sx = null;
    });
    document.addEventListener('keydown', onEsc, true);
    document.body.append(box);
  }
  const onClick = (e) => {
    // Tap the header (not one of its buttons) = back to the top, like tapping the status bar in Reeder.
    if (e.target.closest('.fd-phead') && !e.target.closest('a, button, input')) {
      e.preventDefault();
      listEl.scrollTo({ top: 0, behavior: 'smooth' });
      return;
    }
    const pic = e.target.closest('.fd-body img, img.fd-hero');
    if (pic && !e.target.closest('a')) { e.preventDefault(); openPicture(pic); return; }
    const a = e.target.closest('[data-act]');
    if (!a) {
      const row = e.target.closest('.fd-row');
      if (row && (e.metaKey || e.ctrlKey)) { const it = feedsState.byId.get(row.dataset.id); if (it && it.url) { e.preventDefault(); window.open(it.url, '_blank', 'noopener'); } }
      return;
    }
    const rowEl = a.closest('.fd-row');
    if (rowEl && /^fd-row-/.test(a.dataset.act)) {
      e.preventDefault(); e.stopPropagation();
      const ri = feedsState.byId.get(rowEl.dataset.id);
      if (!ri) return;
      if (a.dataset.act === 'fd-row-read') setRead(ri, !ri.read);
      else if (a.dataset.act === 'fd-row-star') setStar(ri, !ri.starred);
      else if (ri.url) window.open(ri.url, '_blank', 'noopener');
      return;
    }
    const it = articleId && feedsState.byId.get(articleId);
    switch (a.dataset.act) {
      case 'fd-add': e.preventDefault(); addFeed(); break;
      case 'fd-more': e.preventDefault(); optionsMenu(a); break;
      case 'fd-twist': { e.preventDefault(); const f = a.closest('.fd-folder'); f.classList.toggle('open'); const o = pref('openFolders', {}); o[f.dataset.folder] = f.classList.contains('open'); setPref('openFolders', o); break; }
      case 'fd-unread': e.preventDefault(); setPref('unreadOnly', !pref('unreadOnly', true)); drawList(); if (!items()) loadList(); break;
      case 'fd-markall': e.preventDefault(); markAll(); break;
      case 'fd-show': e.preventDefault(); setShow(a.dataset.show); break;
      case 'fd-home': e.preventDefault(); try { window.webkit.messageHandlers.dogear.postMessage({ type: 'home' }); } catch { location.hash = '#/home'; } break;
      case 'fd-search': { e.preventDefault(); const open = listEl.dataset.search !== '1'; listEl.dataset.search = open ? '1' : ''; if (!open) query = ''; drawList(); if (open) $('.fd-psearch input', listEl).focus(); break; }
      case 'fd-listmenu': e.preventDefault(); optionsMenu(a); break;
      case 'fd-sort': e.preventDefault(); sortMenu(a); break;
      case 'fd-loadmore': e.preventDefault(); a.disabled = true; a.textContent = 'Loading…'; loadList(true); break;
      case 'fd-read': if (it) setRead(it, !it.read); break;
      case 'fd-star': if (it) setStar(it, !it.starred); break;
      case 'fd-size': sizeMenu(a); break;
      case 'fd-share': if (it) { if (navigator.share) navigator.share({ title: it.title, url: it.url }).catch(() => {}); else navigator.clipboard.writeText(it.url).then(() => toast('Link copied'), fail); } break;
      case 'fd-prev': step(-1); break;
      case 'fd-next': step(1); break;
      case 'hb-retry': e.preventDefault(); loadSubs(true).then(drawSources, () => {}); loadList(); break;
      default:
    }
  };
  const onContext = (e) => {
    const row = e.target.closest('.fd-row');
    if (row) { e.preventDefault(); const it = feedsState.byId.get(row.dataset.id); if (it) rowMenu({ left: e.clientX, top: e.clientY, right: e.clientX, bottom: e.clientY, width: 0, height: 0 }, it); return; }
    const src = e.target.closest('.fd-src[data-stream]');
    if (src && !['all', 'today', 'starred'].includes(src.dataset.stream)) { e.preventDefault(); feedMenu({ left: e.clientX, top: e.clientY, right: e.clientX, bottom: e.clientY, width: 0, height: 0 }, src.dataset.stream); }
  };
  // Long press = the same menus on touch.
  // Quick (350 ms) and only cancelled by a real move, not finger wobble; the row shows it's held.
  let pressT = 0, pressAt = null, pressEl = null;
  const onTouchStart = (e) => {
    const t = e.target.closest('.fd-row, .fd-src[data-stream]');
    if (!t) return;
    const touch = e.touches[0];
    pressAt = { x: touch.clientX, y: touch.clientY }; pressEl = t;
    t.classList.add('fd-held');
    pressT = setTimeout(() => {
      pressAt = null; t.classList.remove('fd-held');
      if (navigator.vibrate) navigator.vibrate(10);
      t.addEventListener('click', (ev) => ev.preventDefault(), { once: true, capture: true });
      onContext({ target: t, clientX: touch.clientX, clientY: touch.clientY, preventDefault() {} });
    }, 350);
  };
  const cancelPress = (e) => {
    if (e && e.type === 'touchmove' && pressAt) {
      const m = e.touches[0];
      if (Math.abs(m.clientX - pressAt.x) < 10 && Math.abs(m.clientY - pressAt.y) < 10) return;
    }
    clearTimeout(pressT); pressAt = null;
    if (pressEl) { pressEl.classList.remove('fd-held'); pressEl = null; }
  };
  const onKey = (e) => {
    if (e.target.closest('input, textarea, [contenteditable="true"]') || e.metaKey || e.ctrlKey || e.altKey) return;
    const it = articleId && feedsState.byId.get(articleId);
    const k = e.key.toLowerCase();
    if (k === 'j' || k === 'arrowdown' && !articleId) { e.preventDefault(); step(1); }
    else if (k === 'k') { e.preventDefault(); step(-1); }
    else if (k === 'm' && it) setRead(it, !it.read);
    else if (k === 's' && it) setStar(it, !it.starred);
    else if (k === 'v' && it && it.url) window.open(it.url, '_blank', 'noopener');
    else if (k === 'a' && e.shiftKey === false && stream) markAll();
    else if (k === 'u' && stream !== 'starred') { setPref('unreadOnly', !pref('unreadOnly', true)); drawList(); if (!items()) loadList(); }
    else if (k === 'r') { feedsState.lists.clear(); loadSubs(true).then(drawSources, () => {}); loadList(); }
  };
  const onChange = () => { if (!alive) return; drawSources(); if (stream) drawList(); if (articleId) { const it = feedsState.byId.get(articleId); const r = $('[data-act="fd-read"]', readEl); if (it && r) r.innerHTML = it.read ? ICON.read : ICON.unread; const s = $('[data-act="fd-star"]', readEl); if (it && s) s.classList.toggle('fd-on', it.starred); } watchScroll(); };
  // Swipe in from the left edge = back (article -> list, list -> feeds and folders). The page
  // follows the finger, like iOS.
  const backHash = () => (articleId ? listHash(stream) : stream ? '#/feeds/sources' : null);
  let edge = null;
  const onEdgeStart = (e) => {
    const t = e.touches[0];
    if (!PHONE() || t.clientX > EDGE || !backHash()) { edge = null; return; }
    edge = { x: t.clientX, y: t.clientY, dx: 0, on: false, raf: 0, pane: articleId ? readEl : listEl };
  };
  // Smooth (Adrian, 18 Dec): the pane moves once per frame, and a finished swipe slides it the
  // rest of the way off in the same .18 s before going back, instead of jumping.
  const paint = (ed) => {
    ed.raf = 0; ed.pane.style.transform = `translate3d(${ed.dx}px,0,0)`;
    if (ed.under) ed.under.style.transform = `translate3d(${Math.round((ed.dx - (ed.pane.offsetWidth || window.innerWidth)) * 0.3)}px,0,0)`;
  };
  const onEdgeMove = (e) => {
    if (!edge) return;
    const t = e.touches[0];
    const dx = t.clientX - edge.x, dy = t.clientY - edge.y;
    if (!edge.on) { if (Math.abs(dy) > 14 && Math.abs(dy) > dx) { edge = null; return; } if (dx > 10) edge.on = true; else return; }
    if (!edge.dx) {
      edge.pane.style.transition = 'none'; edge.pane.style.willChange = 'transform';
      // Show the screen we're going back to underneath, like iOS (when it has been drawn).
      const under = articleId ? listEl : $('.fd-sources', el);
      if (under && under.childElementCount) { edge.under = under; under.closest('.fd-wrap').dataset.peek = articleId ? 'list' : 'sources'; under.style.transition = 'none'; }
    }
    edge.dx = Math.max(0, dx);
    if (!edge.raf) edge.raf = requestAnimationFrame(() => edge && paint(edge));
  };
  const onEdgeEnd = () => {
    if (!edge) return;
    const { pane, dx, on, raf, under } = edge; edge = null;
    if (raf) cancelAnimationFrame(raf);
    if (!on) return;
    const ease = 'transform .18s cubic-bezier(.2,.7,.3,1)';
    pane.style.transition = ease;
    if (under) under.style.transition = ease;
    const w = pane.offsetWidth || window.innerWidth;
    const done = () => {
      pane.style.willChange = '';
      if (under) { under.style.transition = ''; under.style.transform = ''; const wr = under.closest('.fd-wrap'); if (wr) delete wr.dataset.peek; }
    };
    if (dx > Math.min(110, window.innerWidth * 0.28)) {
      const to = backHash();
      pane.style.transform = `translate3d(${w}px,0,0)`;
      if (under) under.style.transform = 'translate3d(0,0,0)';
      setTimeout(() => { done(); location.hash = to; }, 180);
    } else {
      pane.style.transform = '';
      if (under) under.style.transform = `translate3d(${Math.round(-w * 0.3)}px,0,0)`;
      setTimeout(done, 180);
    }
  };
  // Pull down at the top of the phone list to refresh. A ring fills in as you pull; let go
  // once it's full and Paws checks the feeds, then the list reloads.
  let pull = null;
  const PULL_AT = 64;
  const ptrParts = () => ({ ring: $('.fd-ptr', listEl), body: $('.fd-items', listEl) });
  const setPull = (d, anim) => {
    const { ring, body } = ptrParts();
    if (!ring || !body) return;
    for (const n of [ring, body]) n.style.transition = anim ? 'transform .2s ease-out, opacity .2s' : 'none';
    body.style.transform = d ? `translateY(${d}px)` : '';
    ring.style.transform = `translateY(${Math.min(d, PULL_AT) - 34}px)`;
    ring.style.opacity = d ? '1' : '0';
    ring.style.setProperty('--fill', String(Math.min(100, Math.round((d / PULL_AT) * 100))));
  };
  async function refreshFeeds() {
    if (feedsState.refreshing) return;
    feedsState.refreshing = true;
    const { ring } = ptrParts();
    if (ring) ring.classList.add('spin');
    const small = $('.fd-ptitle small', listEl); if (small) small.textContent = 'Checking for new articles…';
    try {
      await api('POST', '/api/v1/feeds/refresh', {}).catch(() => {});
      // Paws fetches through its queue; give it a moment, then load the list again.
      await new Promise((r) => setTimeout(r, 2500));
      for (const k of [...feedsState.lists.keys()]) if (k !== key()) feedsState.lists.delete(k);
      await Promise.all([loadSubs(true).catch(() => {}), loadList()]);
    } finally {
      feedsState.refreshing = false;
      if (alive) { drawList(); setPull(0, true); }
    }
  }
  const onPullStart = (e) => {
    if (!PHONE() || !stream || articleId || feedsState.refreshing || !listEl.contains(e.target) || listEl.scrollTop > 0 || e.touches[0].clientX < 24) return;
    pull = { y: e.touches[0].clientY, d: 0 };
  };
  const onPullMove = (e) => {
    if (!pull) return;
    const dy = e.touches[0].clientY - pull.y;
    if (dy <= 0 || listEl.scrollTop > 0) { if (pull.d) setPull(0, false); pull.d = 0; return; }
    pull.d = Math.min(130, dy * 0.55);
    setPull(pull.d, false);
  };
  const onPullEnd = () => {
    if (!pull) return;
    const { d } = pull; pull = null;
    if (d >= PULL_AT) { setPull(52, true); refreshFeeds(); } else setPull(0, true);
  };
  el.addEventListener('touchstart', onPullStart, { passive: true });
  el.addEventListener('touchmove', onPullMove, { passive: true });
  el.addEventListener('touchend', onPullEnd);
  el.addEventListener('touchcancel', onPullEnd);
  el.addEventListener('touchstart', onEdgeStart, { passive: true });
  el.addEventListener('touchmove', onEdgeMove, { passive: true });
  el.addEventListener('touchend', onEdgeEnd);
  el.addEventListener('touchcancel', onEdgeEnd);
  // Sites with no favicon, pictures that won't load: hide them.
  const onImgError = (e) => {
    const t = e.target; const c = t.classList;
    if (c && c.contains('fd-fav') && t.dataset.fb) { const fb = t.dataset.fb; delete t.dataset.fb; t.src = fb; return; }
    if (c && c.contains('fd-fav')) t.style.visibility = 'hidden'; else if (c && c.contains('fd-hero')) t.style.display = 'none';
  };
  el.addEventListener('error', onImgError, true);
  el.addEventListener('click', onClick);
  el.addEventListener('contextmenu', onContext);
  el.addEventListener('touchstart', onTouchStart, { passive: true });
  el.addEventListener('touchend', cancelPress);
  el.addEventListener('touchcancel', cancelPress);
  el.addEventListener('touchmove', cancelPress, { passive: true });
  document.addEventListener('keydown', onKey);
  document.addEventListener('dogear:feeds', onChange);

  fcache.prune();
  drawSources();
  if (stream) drawList();
  // Back from an article: the list opens where it was (kept in memory, no wait).
  if (depth === 'list' && items() && feedsState.scroll.has(key())) listEl.scrollTop = feedsState.scroll.get(key());
  drawReader();
  loadSubs(!feedsState.subs).then(() => { if (alive) drawSources(); }, (err) => { if (alive && !feedsState.subs && !cachedSubs()) srcEl.innerHTML = errorBox(err, 'Feeds'); if (alive && err && err.code === 'not_set_up') listEl.innerHTML = errorBox(err, 'Feeds'); });
  if (stream && !items()) loadList(); else { watchScroll(); }
  return () => { document.querySelectorAll('.fd-lightbox').forEach((x) => x.remove()); if (depth === 'list') feedsState.scroll.set(key(), listEl.scrollTop); alive = false; if (io) io.disconnect(); document.removeEventListener('keydown', onKey); document.removeEventListener('dogear:feeds', onChange); el.removeEventListener('click', onClick); el.removeEventListener('contextmenu', onContext); el.removeEventListener('error', onImgError, true); };
}

// ======================================================================
// Shopping (Satchel's lists)
// ======================================================================
export function mountShop(el, rest = '') {
  let alive = true;
  let listId = rest ? decodeURIComponent(rest) : pref('shopList', null);
  let data = null;
  let lists = null;
  let rev = 0;
  el.innerHTML = `${pageBar('🛒 Shopping')}<div class="sh-wrap"><p class="muted fd-pad">Loading…</p></div>`;
  const wrap = $('.sh-wrap', el);

  function drawPicker() {
    wrap.innerHTML = `<div class="sh-head"><h1>Shopping</h1></div>
      <ul class="sh-lists">${lists.map((l) => `<li><a href="#/shop/${esc(l.id)}"><b>${esc(l.name)}</b><small class="muted">${esc(l.household || '')}</small><span class="sh-open">${l.open || ''}</span></a></li>`).join('') || '<li class="muted">No lists yet. Make one in Satchel.</li>'}</ul>
      <p class="small"><a href="https://satchel.adrianlam.com/#/lists" target="_blank" rel="noopener">Open Satchel ↗</a></p>`;
  }
  function draw() {
    if (!data) return;
    const groups = new Map();
    const open = data.items.filter((i) => !i.checked);
    const done = data.items.filter((i) => i.checked);
    for (const i of open) { const a = i.aisle || 'Other'; if (!groups.has(a)) groups.set(a, []); groups.get(a).push(i); }
    const order = [...(data.aisles || []), ...[...groups.keys()].filter((a) => !(data.aisles || []).includes(a))].filter((a) => groups.has(a));
    const row = (i) => `<li class="sh-item${i.checked ? ' done' : ''}" data-id="${esc(i.id)}"><label><input type="checkbox" ${i.checked ? 'checked' : ''} data-act="sh-tick"><span><span class="sh-text">${esc(i.text)}</span>${i.note ? ` <small class="muted">${esc(i.note)}</small>` : ''}</span></label><button type="button" class="icon-btn tiny sh-del" data-act="sh-del" aria-label="Remove">${ICONS.close}</button></li>`;
    wrap.innerHTML = `<div class="sh-head">${lists && lists.length > 1 ? `<a class="icon-btn" href="#/shop" data-act="sh-all" data-back aria-label="All lists">${ICONS.back}</a>` : ''}<h1>${esc(data.list.name)}</h1><span class="de-grow"></span>
        <a class="icon-btn" href="${esc(data.list.url || 'https://satchel.adrianlam.com/#/lists')}" target="_blank" rel="noopener" aria-label="Open in Satchel" title="Open in Satchel">${ICONS.open}</a></div>
      <form class="sh-add" data-act="sh-add"><input type="text" name="t" placeholder="Add an item, e.g. 2 kg potatoes" autocomplete="off" enterkeyhint="done" aria-label="Add an item"><button type="submit" class="btn primary small">Add</button></form>
      ${data.list.recipes && data.list.recipes.length ? `<p class="muted small sh-recipes">For: ${data.list.recipes.map(esc).join(', ')}</p>` : ''}
      ${order.map((a) => `<section class="sh-aisle"><h2>${esc(a)}</h2><ul>${groups.get(a).map(row).join('')}</ul></section>`).join('') || '<p class="muted">Nothing to buy. 🎉</p>'}
      ${done.length ? `<details class="sh-done"${pref('shopDoneOpen', false) ? ' open' : ''}><summary>In the trolley (${done.length})</summary><ul>${done.map(row).join('')}</ul></details>` : ''}`;
    const d = $('.sh-done', wrap);
    if (d) d.addEventListener('toggle', () => setPref('shopDoneOpen', d.open));
  }
  async function load() {
    try {
      if (!lists) lists = (await api('GET', '/api/v1/shop/lists')).lists;
      if (!alive) return;
      if (!listId || !lists.some((l) => l.id === listId)) listId = lists.length === 1 ? lists[0].id : null;
      if (!listId) { drawPicker(); return; }
      setPref('shopList', listId);
      data = await api('GET', `/api/v1/shop/lists/${encodeURIComponent(listId)}`);
      rev = data.list.rev;
      if (alive) draw();
    } catch (err) { if (alive) wrap.innerHTML = errorBox(err, 'Shopping'); }
  }
  async function poll() {
    if (!alive || !listId || !data || document.visibilityState !== 'visible' || busy) return;
    try { const r = await api('GET', `/api/v1/shop/lists/${encodeURIComponent(listId)}/rev`); if (r.rev !== rev) { const keep = $('.sh-add input', wrap); const typed = keep ? keep.value : ''; data = await api('GET', `/api/v1/shop/lists/${encodeURIComponent(listId)}`); rev = data.list.rev; draw(); if (typed) { const i = $('.sh-add input', wrap); i.value = typed; } } } catch { /* offline */ }
  }
  let busy = 0;
  const onClick = async (e) => {
    const a = e.target.closest('[data-act]');
    if (!a) return;
    const li = a.closest('.sh-item');
    const it = li && data && data.items.find((x) => x.id === li.dataset.id);
    if (a.dataset.act === 'sh-tick' && it) {
      it.checked = a.checked; draw(); busy++;
      try { await api('PUT', `/api/v1/shop/items/${encodeURIComponent(it.id)}`, { checked: it.checked }); rev = -1; } catch (err) { it.checked = !it.checked; draw(); fail(err); } finally { busy--; }
    }
    if (a.dataset.act === 'sh-del' && it) {
      data.items = data.items.filter((x) => x !== it); draw(); busy++;
      try { await api('DELETE', `/api/v1/shop/items/${encodeURIComponent(it.id)}`); rev = -1; } catch (err) { fail(err); load(); } finally { busy--; }
    }
    if (a.dataset.act === 'sh-all') { e.preventDefault(); listId = null; setPref('shopList', null); data = null; location.hash = '#/shop/'; drawPicker(); }
    if (a.dataset.act === 'hb-retry') { lists = null; load(); }
  };
  const onSubmit = async (e) => {
    if (!e.target.matches('.sh-add')) return;
    e.preventDefault();
    const input = $('input', e.target);
    const text = input.value.trim();
    if (!text) return;
    input.value = ''; busy++;
    try { data = await api('POST', `/api/v1/shop/lists/${encodeURIComponent(listId)}/items`, { text }); rev = data.list.rev; draw(); $('.sh-add input', wrap).focus(); }
    catch (err) { input.value = text; fail(err); } finally { busy--; }
  };
  el.addEventListener('click', onClick);
  el.addEventListener('submit', onSubmit);
  const timer = setInterval(poll, 8000);
  load();
  return () => { alive = false; clearInterval(timer); el.removeEventListener('click', onClick); el.removeEventListener('submit', onSubmit); };
}
void IN_APP;
