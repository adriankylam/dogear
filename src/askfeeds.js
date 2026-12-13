// Exchange rates and public holidays for the Home tab's Ask bar (the same quick-answer engine
// as the web homepage). Copied from adrianlam.com feeds.js (buildRates, buildHolidays).
// Both are public, keyless sources, cached at the edge: rates 6 hours, holidays 7 days.
const FRANKFURTER = 'https://api.frankfurter.dev/v1/latest?base=EUR';
const ERAPI = 'https://open.er-api.com/v6/latest/EUR';
const TTL = 6 * 3600;
const HOL_TTL = 7 * 86400;

async function getJSON(url, ttl = TTL) {
  const res = await fetch(url, { headers: { accept: 'application/json' }, cf: { cacheTtl: ttl, cacheEverything: true } });
  if (!res.ok) throw new Error(url + ' ' + res.status);
  return res.json();
}

export async function buildRates(fetchJSON = getJSON, now = Date.now()) {
  const [fr, er] = await Promise.allSettled([fetchJSON(FRANKFURTER), fetchJSON(ERAPI)]);
  const rates = { EUR: 1 }, sources = { EUR: 'ecb' };
  let date = null;
  if (fr.status === 'fulfilled' && fr.value && fr.value.rates) {
    date = fr.value.date;
    for (const [k, v] of Object.entries(fr.value.rates)) if (/^[A-Z]{3}$/.test(k) && v > 0) { rates[k] = v; sources[k] = 'ecb'; }
  }
  if (er.status === 'fulfilled' && er.value && er.value.result === 'success' && er.value.rates) {
    const erDate = new Date(er.value.time_last_update_unix * 1000).toISOString().slice(0, 10);
    if (!date) date = erDate;
    for (const [k, v] of Object.entries(er.value.rates)) if (/^[A-Z]{3}$/.test(k) && v > 0 && !(k in rates)) { rates[k] = v; sources[k] = 'era'; }
  }
  if (Object.keys(rates).length < 2) throw new Error('no rates');
  return { base: 'EUR', date, fetched: now, rates, sources };
}

export async function buildHolidays(cc, year, fetchJSON = (u) => getJSON(u, HOL_TTL)) {
  const urls = [`https://date.nager.at/api/v3/PublicHolidays/${year}/${cc}`, `https://nagerholidays.com/api/v4/Holidays/${cc}/${year}`];
  for (const url of urls) {
    try {
      const data = await fetchJSON(url);
      const list = Array.isArray(data) ? data : data && Array.isArray(data.holidays) ? data.holidays : null;
      if (!list) continue;
      const out = list.map((h) => ({
        date: String(h.date || '').slice(0, 10),
        name: String(h.name || h.englishName || h.localName || ''),
        regions: Array.isArray(h.counties) ? h.counties : Array.isArray(h.subdivisionCodes) ? h.subdivisionCodes : Array.isArray(h.regions) ? h.regions : [],
      })).filter((h) => /^\d{4}-\d{2}-\d{2}$/.test(h.date) && h.name);
      const seen = new Map();
      for (const h of out) {
        const k = h.date + '|' + h.name;
        if (!seen.has(k)) seen.set(k, h);
        else { const a = seen.get(k); a.regions = a.regions.length && h.regions.length ? [...new Set([...a.regions, ...h.regions])] : []; }
      }
      return [...seen.values()].sort((a, b) => a.date.localeCompare(b.date));
    } catch { /* try the next source */ }
  }
  throw new Error('no holidays');
}
