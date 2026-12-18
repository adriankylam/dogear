// Stand-ins for Paws (Google Reader API), Kennel (KennelHome) and Chow (ChowShop), so the
// Home, Feeds and Shopping tabs can be tried locally: HUB=1 node .github/serve.mjs
const LONG = 'tag:google.com,2005:reader/item/';
const R = 'user/-/state/com.google/';
const H = 3600e3;

const FEEDS = [
  { id: 3, title: 'The Verge', url: 'https://www.theverge.com/rss/index.xml', site: 'https://www.theverge.com', folder: 'Tech' },
  { id: 4, title: 'Ars Technica', url: 'https://feeds.arstechnica.com/arstechnica/index', site: 'https://arstechnica.com', folder: 'Tech' },
  { id: 5, title: 'RecipeTin Eats', url: 'https://www.recipetineats.com/feed/', site: 'https://www.recipetineats.com', folder: 'Food' },
  { id: 6, title: 'Daring Fireball', url: 'https://daringfireball.net/feeds/main', site: 'https://daringfireball.net', folder: null },
];
const TITLES = [
  'Apple releases a new update for iPhone with better battery life', 'The best mechanical keyboards of the year', 'How to make crispy roast potatoes every time',
  'A closer look at the new Pixel camera', 'Slow cooker beef ragu', 'Linux 7.2 brings faster file systems', 'Why passkeys are finally taking off',
  'Lemon garlic chicken traybake', 'The state of web browsers in 2026', 'Notes on the new MacBook Air', 'Thai green curry from scratch',
  'Cloudflare Workers adds new limits', 'Review: the quietest dishwasher we tested', 'A guide to sourdough starters', 'What to expect from WWDC',
];
export function fakePaws() {
  const now = Date.now();
  const items = TITLES.map((t, i) => {
    const f = FEEDS[i % FEEDS.length];
    const pic = i % 3 !== 2;
    return { id: 100 + i, feed: f, title: t, published: now - (i * 2.3 + 0.2) * H, read: i > 10, starred: i === 1 || i === 6, author: ['Sam Lee', 'Ana Ruiz', '', 'J. Gruber'][i % 4],
      html: i === 0 ? '<img src="https://imgs.example.com/comics/sticks.png" title="The caption under the comic, as its hover text." alt="Sticks">' : `<p>${t}. This is the opening paragraph of the article, with enough words to give a preview in the list and to show how the reader lays out text.</p>${pic ? `<figure><img src="https://images.example.com/photo-${i}.jpg" width="1200" height="800"><figcaption>A picture for the story.</figcaption></figure>` : ''}<h2>A heading inside</h2><p>More text with <a href="https://example.com/link">a link</a>, <b>bold</b> and <code>code</code>.</p><blockquote>A quote from someone.</blockquote><script>alert(1)</script><img src="https://t.example.com/pixel.gif" width="1" height="1"><p onclick="alert(1)">Last paragraph.</p>` };
  });
  const j = (d) => new Response(JSON.stringify(d), { headers: { 'content-type': 'application/json' } });
  const label = (f) => (f.folder ? [`user/-/label/${f.folder}`] : []);
  const itemJson = (e) => ({ id: LONG + e.id.toString(16).padStart(16, '0'), title: e.title, published: Math.floor(e.published / 1000), author: e.author, alternate: [{ href: `${e.feed.site}/story-${e.id}` }], content: { content: e.html }, origin: { streamId: `feed/${e.feed.id}`, title: e.feed.title, htmlUrl: e.feed.site }, categories: [`${R}reading-list`, ...(e.read ? [`${R}read`] : []), ...(e.starred ? [`${R}starred`] : []), ...label(e.feed)] });
  const parseId = (s) => parseInt(String(s).replace(LONG, ''), 16);
  // Full article text (PawsReader.full): a longer copy of the article.
  const full = async (id) => {
    const e = items.find((x) => x.id === Number(id));
    return e ? { ok: true, html: `${e.html}<p>Full text: the rest of the article, fetched from the original page.</p>` } : { ok: false, status: 404, code: 'not_found', error: 'Not found' };
  };
  return {
    full,
    async fetch(req) {
      const u = new URL(req.url);
      if (u.pathname === '/parcels/add' && req.method === 'POST') { const b = await req.json(); return j({ parcel: { id: 'p9', number: b.number, name: b.name || b.number } }); }
      const p = req.method === 'POST' ? new URLSearchParams(await req.text()) : u.searchParams;
      if (u.pathname === '/counts') {
        const kind = u.searchParams.get('kind');
        const counts = {};
        for (const e of items) if (kind === 'all' || e.starred) counts[`feed/${e.feed.id}`] = (counts[`feed/${e.feed.id}`] || 0) + 1;
        return j({ counts });
      }
      if (u.pathname.startsWith('/icons/')) return new Response('No icon', { status: 404 });
      const api = u.pathname.replace('/api/greader', '').replace('/reader/api/0', '');
      if (api === '/subscription/list') return j({ subscriptions: FEEDS.map((f) => ({ id: `feed/${f.id}`, title: f.title, url: f.url, htmlUrl: f.site, categories: f.folder ? [{ id: `user/-/label/${f.folder}`, label: f.folder }] : [] })) });
      if (api === '/tag/list') return j({ tags: [{ id: `${R}starred` }, { id: 'user/-/label/Tech', type: 'folder' }, { id: 'user/-/label/Food', type: 'folder' }] });
      if (api === '/unread-count') {
        const counts = [];
        for (const f of FEEDS) counts.push({ id: `feed/${f.id}`, count: items.filter((e) => e.feed === f && !e.read).length });
        for (const name of ['Tech', 'Food']) counts.push({ id: `user/-/label/${name}`, count: items.filter((e) => e.feed.folder === name && !e.read).length });
        counts.push({ id: `${R}reading-list`, count: items.filter((e) => !e.read).length });
        return j({ unreadcounts: counts });
      }
      if (api.startsWith('/stream/contents/')) {
        const s = decodeURIComponent(api.slice('/stream/contents/'.length));
        let list = items.filter((e) => (s === `${R}starred` ? e.starred : s.startsWith('feed/') ? `feed/${e.feed.id}` === s : s.startsWith('user/-/label/') ? e.feed.folder === s.slice(13) : true));
        if (p.getAll('xt').includes(`${R}read`)) list = list.filter((e) => !e.read);
        if (p.getAll('it').includes(`${R}starred`)) list = list.filter((e) => e.starred);
        if (p.get('ot')) list = list.filter((e) => e.published >= +p.get('ot') * 1000);
        list.sort((a, b) => (p.get('r') === 'o' ? a.published - b.published : b.published - a.published));
        const n = +p.get('n') || 20, skip = +(/^o(\d+)$/.exec(p.get('c') || '') || [0, 0])[1];
        return j({ items: list.slice(skip, skip + n).map(itemJson), ...(list.length > skip + n ? { continuation: `o${skip + n}` } : {}) });
      }
      if (api === '/stream/items/contents') { const ids = p.getAll('i').map(parseId); return j({ items: items.filter((e) => ids.includes(e.id)).map(itemJson) }); }
      if (api === '/edit-tag') {
        const ids = p.getAll('i').map(parseId);
        for (const e of items.filter((x) => ids.includes(x.id))) {
          if (p.getAll('a').includes(`${R}read`)) e.read = true;
          if (p.getAll('r').includes(`${R}read`)) e.read = false;
          if (p.getAll('a').includes(`${R}starred`)) e.starred = true;
          if (p.getAll('r').includes(`${R}starred`)) e.starred = false;
        }
        return new Response('OK');
      }
      if (api === '/mark-all-as-read') {
        const s = p.get('s');
        for (const e of items) if (s.endsWith('reading-list') || `feed/${e.feed.id}` === s || (s.startsWith('user/-/label/') && e.feed.folder === s.slice(13))) e.read = true;
        return new Response('OK');
      }
      return new Response('OK');
    },
  };
}

export function fakeKennel(dogearItems = () => []) {
  return {
    async summary() {
      return {
        paws: { configured: true, unread: 11, latest: dogearItems() },
        meals: { configured: true, today: new Intl.DateTimeFormat('en-CA', { timeZone: 'Australia/Melbourne' }).format(new Date()), household: 'Home', url: 'https://satchel.adrianlam.com/#/plan', meals: [
          { day: new Intl.DateTimeFormat('en-CA', { timeZone: 'Australia/Melbourne' }).format(new Date()), type: 'dinner', title: 'Lemon garlic chicken traybake', url: 'https://satchel.adrianlam.com/#/r/lemon', totalMin: 45 },
          { day: new Intl.DateTimeFormat('en-CA', { timeZone: 'Australia/Melbourne' }).format(new Date(Date.now() + 86400e3)), type: 'dinner', title: 'Slow cooker beef ragu', url: null, totalMin: 240 },
        ] },
        parcels: { configured: true, arriving: 2, today: 1, parcels: [{ id: 'p1', name: 'Keyboard', carrier: 'AusPost', status: 'out_for_delivery', label: 'Out for delivery', eta: 'Today' }, { id: 'p2', name: 'Books', carrier: 'DHL', status: 'in_transit', label: 'In transit', eta: 'Tue' }] },
        uptime: { configured: true, sites: Array.from({ length: 14 }, (_, i) => ({ host: `site${i}.example`, up: true })) },
      };
    },
    async todayNeeds(part) {
      if (part === 'repos') return { part, needs: [{ level: 'major', title: '2 open pull requests', text: 'dogear, chow', url: 'https://github.com/adriankylam' }] };
      if (part === 'usage') return { part, needs: [{ level: 'minor', title: 'D1 reads at 62%' }] };
      return { part, needs: [] };
    },
  };
}

export function fakeChow() {
  const items = [
    ['i1', 'Milk', 'Dairy'], ['i2', '2 kg potatoes', 'Produce'], ['i3', 'Lemons', 'Produce'], ['i4', 'Chicken thighs', 'Meat'], ['i5', 'Sourdough', 'Bakery'], ['i6', 'Dog food', null],
  ].map(([id, text, aisle], k) => ({ id, text, note: k === 3 ? 'skin on' : '', checked: k === 4, aisle }));
  let rev = 1;
  const lists = [{ id: 'L1', name: 'Groceries', household: 'Home' }, { id: 'L2', name: 'Hardware', household: 'Home' }];
  return {
    async lists() { return { ok: true, lists: lists.map((l) => ({ ...l, open: l.id === 'L1' ? items.filter((i) => !i.checked).length : 0, rev })) }; },
    async list(id) { const l = lists.find((x) => x.id === id); return l ? { ok: true, list: { id, name: l.name, rev, url: `https://satchel.adrianlam.com/#/lists/${id}`, recipes: id === 'L1' ? ['Lemon garlic chicken traybake'] : [] }, aisles: ['Produce', 'Meat', 'Dairy', 'Bakery'], items: id === 'L1' ? items : [] } : { ok: false, status: 404, code: 'not_found', error: 'No such list' }; },
    async rev() { return { ok: true, rev }; },
    async add(id, text) { items.push({ id: `n${items.length}`, text, note: '', checked: false, aisle: null }); rev++; return this.list(id); },
    async tick(id, checked) { const i = items.find((x) => x.id === id); if (i) i.checked = checked; rev++; return { ok: true, id, checked }; },
    async remove(id) { const k = items.findIndex((x) => x.id === id); if (k >= 0) items.splice(k, 1); rev++; return { ok: true, id, gone: true }; },
  };
}

// adrianlam.com's HomeDepartures: departures, the Heads-up banner and conditions (QUIET=1: all clear).
export function fakeDepartures() {
  const at = (m) => new Date(Date.now() + m * 60e3).toISOString();
  return {
    async board() { return { updated: at(0), stale: false, disruptions: [], stops: [
      { mode: 'train', name: 'Fairfield', toward: 'city', departures: [{ line: 'Hurstbridge', destination: 'Flinders Street', scheduled: at(2), estimated: at(4), platform: '1' }, { line: 'Hurstbridge', destination: 'Flinders Street', scheduled: at(12), estimated: null, cancelled: true }, { line: 'Hurstbridge', destination: 'Flinders Street', scheduled: at(22), estimated: null, platform: '1' }] },
      { mode: 'bus', name: 'Station St/Darebin Rd', departures: [{ line: '546', destination: 'Melbourne University', scheduled: at(5), estimated: at(5), away_m: 950 }, { line: '510', destination: 'Ivanhoe', scheduled: at(9) }] },
    ] }; },
    async headsUp() { return { updated: at(0), items: process.env.QUIET ? [] : [
      { id: 'train:a1', kind: 'line', major: true, title: 'Buses replace trains between Clifton Hill and Eltham', lines: ['Hurstbridge'], url: 'https://www.ptv.vic.gov.au/disruptions/' },
      { id: 'fire:x', kind: 'fire', major: true, title: 'Total Fire Ban today · Extreme fire danger', text: 'Central district', lines: [] },
    ] }; },
    async hideAlert(i) { return { ok: Boolean(i && i.id), hidden: 1 }; },
    async local() { return { air: { site: 'Alphington', advice: 'Good', level: 0 }, uv: { index: 8.2, word: 'Very high' }, fire: { rating: process.env.QUIET ? 'Moderate' : 'Extreme', ban: !process.env.QUIET, district: 'Central' }, warnings: [] }; },
  };
}

// Weather and feed pictures without the internet.
export function fakeOutside() {
  const real = globalThis.fetch;
  const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');
  globalThis.fetch = async (u, init) => {
    const url = String(u && u.url ? u.url : u);
    if (url.startsWith('https://api.open-meteo.com/')) {
      const t0 = new Date(); t0.setMinutes(0, 0, 0);
      const pad = (n) => String(n).padStart(2, '0');
      const iso = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:00`;
      const hours = Array.from({ length: 48 }, (_, k) => new Date(t0.getTime() + k * H));
      const days = Array.from({ length: 6 }, (_, k) => iso(new Date(t0.getTime() + k * 86400e3)).slice(0, 10));
      return new Response(JSON.stringify({ current: { time: iso(t0), temperature_2m: 22.4, apparent_temperature: 21, weather_code: 2, is_day: 1, wind_speed_10m: 14 },
        hourly: { time: hours.map(iso), temperature_2m: hours.map((d, k) => 22 + Math.sin(k / 4) * 4), precipitation_probability: hours.map((d, k) => (k % 7 === 0 ? 30 : 0)), weather_code: hours.map((d, k) => [2, 3, 61, 1][k % 4]), is_day: hours.map((d) => (d.getHours() > 6 && d.getHours() < 20 ? 1 : 0)) },
        daily: { time: days, temperature_2m_max: [25, 27, 19, 22, 30, 24], temperature_2m_min: [12, 14, 11, 10, 16, 13], precipitation_probability_max: [10, 0, 80, 20, 0, 40], weather_code: [2, 0, 63, 3, 1, 80] } }), { headers: { 'content-type': 'application/json' } });
    }
    if (url.startsWith('https://images.example.com/') || url.startsWith('https://covers.openlibrary.org/')) return new Response(png, { headers: { 'content-type': 'image/png' } });
    if (url.startsWith('https://openlibrary.org/search.json')) return new Response(JSON.stringify({ docs: [
      { key: '/works/OL27448W', title: 'The Lord of the Rings', author_name: ['J.R.R. Tolkien'], first_publish_year: 1954, cover_i: 1, number_of_pages_median: 1216 },
      { key: '/works/OL262758W', title: 'The Hobbit', author_name: ['J.R.R. Tolkien'], first_publish_year: 1937, cover_i: 2, number_of_pages_median: 310 },
    ] }), { headers: { 'content-type': 'application/json' } });
    return real(u, init);
  };
}
