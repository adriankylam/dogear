/* Pointer extras with no DOM: public holidays, number bases and words, Roman numerals,
   shoe and dress sizes, and paper sizes. Each tool returns null or an answer.
   Holidays come from the app's own /api/v1/holidays/<CC>/<year>; ctx.holidays(cc, year)
   returns the cached list, or null after asking the page to fetch it.
   Loaded by the page as window.PointerExtras and by the unit tests through require(). */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.PointerExtras = factory();
})(this, function () {
  'use strict';

  function clean(q) { return String(q).toLowerCase().replace(/[’']/g, "'").replace(/\s+/g, ' ').replace(/\?$/, '').trim(); }
  var WD = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
  var MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  function dayLabel(iso) { var d = new Date(iso + 'T00:00:00Z'); return WD[d.getUTCDay()] + ' ' + d.getUTCDate() + ' ' + MON[d.getUTCMonth()]; }

  // ---------- Public holidays ----------
  var REGIONS = {
    nsw: ['AU', 'AU-NSW', 'NSW'], vic: ['AU', 'AU-VIC', 'Victoria'], victoria: ['AU', 'AU-VIC', 'Victoria'], qld: ['AU', 'AU-QLD', 'Queensland'], queensland: ['AU', 'AU-QLD', 'Queensland'],
    wa: ['AU', 'AU-WA', 'WA'], sa: ['AU', 'AU-SA', 'SA'], tas: ['AU', 'AU-TAS', 'Tasmania'], tasmania: ['AU', 'AU-TAS', 'Tasmania'], act: ['AU', 'AU-ACT', 'ACT'], nt: ['AU', 'AU-NT', 'NT'],
    sydney: ['AU', 'AU-NSW', 'NSW'], melbourne: ['AU', 'AU-VIC', 'Victoria'], brisbane: ['AU', 'AU-QLD', 'Queensland'], perth: ['AU', 'AU-WA', 'WA'], adelaide: ['AU', 'AU-SA', 'SA'], hobart: ['AU', 'AU-TAS', 'Tasmania'], canberra: ['AU', 'AU-ACT', 'ACT'], darwin: ['AU', 'AU-NT', 'NT'],
    australia: ['AU', null, 'Australia'], au: ['AU', null, 'Australia'], aus: ['AU', null, 'Australia'],
    uk: ['GB', null, 'UK'], england: ['GB', 'GB-ENG', 'England'], scotland: ['GB', 'GB-SCT', 'Scotland'], wales: ['GB', 'GB-WLS', 'Wales'], london: ['GB', 'GB-ENG', 'England'],
    us: ['US', null, 'US'], usa: ['US', null, 'US'], 'new york': ['US', null, 'US'], nz: ['NZ', null, 'New Zealand'], 'new zealand': ['NZ', null, 'New Zealand'],
    canada: ['CA', null, 'Canada'], ireland: ['IE', null, 'Ireland'], japan: ['JP', null, 'Japan'], singapore: ['SG', null, 'Singapore'], 'hong kong': ['HK', null, 'Hong Kong'],
    germany: ['DE', null, 'Germany'], france: ['FR', null, 'France'], spain: ['ES', null, 'Spain'], italy: ['IT', null, 'Italy'], netherlands: ['NL', null, 'Netherlands'], china: ['CN', null, 'China'], india: ['IN', null, 'India']
  };
  // Home city's region from its time zone.
  var ZONE_REGION = { 'Australia/Sydney': 'nsw', 'Australia/Melbourne': 'vic', 'Australia/Brisbane': 'qld', 'Australia/Perth': 'wa', 'Australia/Adelaide': 'sa', 'Australia/Hobart': 'tas', 'Australia/Darwin': 'nt', 'Europe/London': 'uk', 'America/New_York': 'us', 'America/Chicago': 'us', 'America/Los_Angeles': 'us', 'Pacific/Auckland': 'nz', 'Asia/Tokyo': 'japan', 'Asia/Singapore': 'singapore', 'Asia/Hong_Kong': 'hong kong' };

  function holidays(q, ctx) {
    var s = clean(q);
    var m = /^(?:(next|upcoming) )?(?:public |bank )?holidays?(?: in| for)?(?: (.+?))?(?: (\d{4}))?$/.exec(s) ||
      /^(?:(next) )?(.+?) (?:public |bank )?holidays?(?: (\d{4}))?$/.exec(s);
    if (!m) return null;
    var next = !!m[1], where = (m[2] || '').trim(), year = m[3] ? +m[3] : ctx.today.y;
    if (where === 'next' || where === 'upcoming') { next = true; where = ''; }
    var reg = where ? REGIONS[where] : REGIONS[ZONE_REGION[ctx.home.zone] || 'nsw'];
    if (!reg) return null;
    var list = ctx.holidays ? ctx.holidays(reg[0], year) : null;
    var title = 'Public holidays · ' + reg[2] + ' ' + year;
    if (list === null || list === undefined) return { tool: 'holidays', score: 0.9, main: 'Loading holidays…', sub: title, lines: ['Needs a connection the first time; then kept on this device.'], copy: '' };
    var todayIso = new Date(Date.UTC(ctx.today.y, ctx.today.mo, ctx.today.d)).toISOString().slice(0, 10);
    var mine = list.filter(function (h) { return !reg[1] || !h.regions || !h.regions.length || h.regions.indexOf(reg[1]) >= 0; });
    var upcoming = mine.filter(function (h) { return h.date >= todayIso; });
    if (next || !m[3]) {
      if (!upcoming.length && !m[3] && ctx.holidays) {
        var nextYear = ctx.holidays(reg[0], year + 1);
        if (nextYear) upcoming = nextYear.filter(function (h) { return !reg[1] || !h.regions || !h.regions.length || h.regions.indexOf(reg[1]) >= 0; });
      }
      var h0 = upcoming[0];
      if (!h0) return { tool: 'holidays', score: 0.85, main: 'No more this year', sub: title, lines: [], copy: '' };
      var days = Math.round((Date.parse(h0.date) - Date.parse(todayIso)) / 864e5);
      return { tool: 'holidays', score: 0.9, main: h0.name, sub: dayLabel(h0.date) + (days === 0 ? ' · today' : days === 1 ? ' · tomorrow' : ' · in ' + days + ' days') + ' · ' + reg[2],
        lines: upcoming.slice(1, 6).map(function (h) { return dayLabel(h.date) + ' ' + h.name; }), copy: h0.name + ', ' + dayLabel(h0.date) };
    }
    return { tool: 'holidays', score: 0.9, main: mine.length + ' public holidays', sub: title, lines: mine.map(function (h) { return dayLabel(h.date) + ' ' + h.name; }), copy: mine.map(function (h) { return h.date + ' ' + h.name; }).join('\n') };
  }

  // ---------- Numbers: bases, words, scientific, Roman ----------
  var ONES = ['zero', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten', 'eleven', 'twelve', 'thirteen', 'fourteen', 'fifteen', 'sixteen', 'seventeen', 'eighteen', 'nineteen'];
  var TENS = ['', '', 'twenty', 'thirty', 'forty', 'fifty', 'sixty', 'seventy', 'eighty', 'ninety'];
  var SCALES = ['', 'thousand', 'million', 'billion', 'trillion', 'quadrillion'];
  function words(n) {
    if (n === 0) return 'zero';
    if (n < 0) return 'minus ' + words(-n);
    var parts = [], i = 0;
    while (n > 0) {
      var chunk = n % 1000;
      if (chunk) {
        var w = [], h = Math.floor(chunk / 100), r = chunk % 100;
        if (h) w.push(ONES[h] + ' hundred');
        if (r) { if (h || (i === 0 && parts.length === 0 && n >= 1000)) w.push('and'); w.push(r < 20 ? ONES[r] : TENS[Math.floor(r / 10)] + (r % 10 ? '-' + ONES[r % 10] : '')); }
        parts.unshift(w.join(' ') + (SCALES[i] ? ' ' + SCALES[i] : ''));
      }
      n = Math.floor(n / 1000); i++;
    }
    return parts.join(', ').replace(/^and /, '');
  }
  var ROMAN = [[1000, 'M'], [900, 'CM'], [500, 'D'], [400, 'CD'], [100, 'C'], [90, 'XC'], [50, 'L'], [40, 'XL'], [10, 'X'], [9, 'IX'], [5, 'V'], [4, 'IV'], [1, 'I']];
  function toRoman(n) { var out = ''; ROMAN.forEach(function (p) { while (n >= p[0]) { out += p[1]; n -= p[0]; } }); return out; }
  function fromRoman(s) {
    s = s.toUpperCase();
    if (!/^M{0,3}(CM|CD|D?C{0,3})(XC|XL|L?X{0,3})(IX|IV|V?I{0,3})$/.test(s) || !s) return null;
    var map = { I: 1, V: 5, X: 10, L: 50, C: 100, D: 500, M: 1000 }, n = 0;
    for (var i = 0; i < s.length; i++) { var v = map[s[i]], nx = map[s[i + 1]] || 0; n += v < nx ? -v : v; }
    return n;
  }
  function group(s, size) { return s.replace(new RegExp('\\B(?=(.{' + size + '})+$)', 'g'), ' '); }

  function numbers(q) {
    var s = clean(q), m, n, lines;
    // 0x1f, 0b1010, 0o17
    if ((m = /^0([xbo])([0-9a-f_]+)$/.exec(s))) {
      n = parseInt(m[2].replace(/_/g, ''), { x: 16, b: 2, o: 8 }[m[1]]);
      if (!isFinite(n)) return null;
      return { tool: 'numbers', score: 0.9, main: n.toLocaleString('en-AU'), sub: s + ' in decimal', lines: ['hex 0x' + n.toString(16).toUpperCase() + ' · binary ' + group(n.toString(2), 4) + ' · octal 0o' + n.toString(8)], copy: String(n) };
    }
    // 255 in hex / binary / octal
    if ((m = /^(\d+) (?:in|to|as) (hex|hexadecimal|binary|bin|octal|oct)$/.exec(s))) {
      n = +m[1];
      var base = /^h/.test(m[2]) ? 16 : /^b/.test(m[2]) ? 2 : 8;
      var out = n.toString(base).toUpperCase();
      var pre = base === 16 ? '0x' : base === 2 ? '0b' : '0o';
      return { tool: 'numbers', score: 0.9, main: pre + (base === 2 ? group(out, 4) : out), sub: n.toLocaleString('en-AU') + ' in ' + (base === 16 ? 'hex' : base === 2 ? 'binary' : 'octal'), lines: [], copy: pre + out };
    }
    // 1234567 in words
    if ((m = /^(-?[\d,]+) (?:in|as|to) words$/.exec(s))) {
      n = parseInt(m[1].replace(/,/g, ''), 10);
      if (Math.abs(n) >= 1e18) return null;
      var w = words(n);
      return { tool: 'numbers', score: 0.9, main: w.charAt(0).toUpperCase() + w.slice(1), sub: n.toLocaleString('en-AU'), lines: [], copy: w };
    }
    // 2026 in roman / mmxxvi
    if ((m = /^(\d+) (?:in|as|to) roman(?: numerals?)?$/.exec(s))) {
      n = +m[1];
      if (n < 1 || n > 3999) return null;
      return { tool: 'numbers', score: 0.9, main: toRoman(n), sub: n + ' in Roman numerals', lines: [], copy: toRoman(n) };
    }
    if (/^[mdclxvi]+$/.test(s) && s.length >= 2 && (n = fromRoman(s)) !== null) {
      return { tool: 'numbers', score: 0.5, main: String(n), sub: s.toUpperCase() + ' in Roman numerals', lines: [], copy: String(n) };
    }
    // 1.2e6, 3.5 million, 2 billion
    if ((m = /^(-?\d+(?:\.\d+)?)\s*(?:e([+-]?\d+)|(thousand|million|billion|trillion|mil|bn|k|m))$/.exec(s)) && (m[2] || m[3])) {
      var mult = m[2] !== undefined ? Math.pow(10, +m[2]) : { thousand: 1e3, k: 1e3, million: 1e6, mil: 1e6, m: 1e6, billion: 1e9, bn: 1e9, trillion: 1e12 }[m[3]];
      n = +m[1] * mult;
      if (!isFinite(n)) return null;
      return { tool: 'numbers', score: m[3] && /^(k|m|bn)$/.test(m[3]) ? 0.4 : 0.8, main: n.toLocaleString('en-AU', { maximumFractionDigits: 10 }), sub: s, lines: [n.toExponential().replace('e+', ' × 10^').replace('e-', ' × 10^-')], copy: String(n) };
    }
    return null;
  }

  // ---------- Shoe and dress sizes ----------
  // Rows line up across systems. Approximate: brands differ.
  var SHOES = {
    men: { cols: ['US', 'UK', 'AU', 'EU', 'cm'], rows: [[6, 5.5, 5.5, 39, 24], [6.5, 6, 6, 39.5, 24.5], [7, 6.5, 6.5, 40, 25], [7.5, 7, 7, 40.5, 25.5], [8, 7.5, 7.5, 41, 26], [8.5, 8, 8, 42, 26.5], [9, 8.5, 8.5, 42.5, 27], [9.5, 9, 9, 43, 27.5], [10, 9.5, 9.5, 44, 28], [10.5, 10, 10, 44.5, 28.5], [11, 10.5, 10.5, 45, 29], [11.5, 11, 11, 45.5, 29.5], [12, 11.5, 11.5, 46, 30], [13, 12.5, 12.5, 47.5, 31]] },
    women: { cols: ['US', 'UK', 'AU', 'EU', 'cm'], rows: [[5, 3, 3.5, 35.5, 22], [5.5, 3.5, 4, 36, 22.5], [6, 4, 4.5, 36.5, 23], [6.5, 4.5, 5, 37, 23.5], [7, 5, 5.5, 37.5, 24], [7.5, 5.5, 6, 38, 24.5], [8, 6, 6.5, 38.5, 25], [8.5, 6.5, 7, 39, 25.5], [9, 7, 7.5, 40, 26], [9.5, 7.5, 8, 40.5, 26.5], [10, 8, 8.5, 41, 27], [11, 9, 9.5, 42, 28]] }
  };
  var DRESS = { cols: ['AU', 'UK', 'US', 'EU'], rows: [[6, 6, 2, 34], [8, 8, 4, 36], [10, 10, 6, 38], [12, 12, 8, 40], [14, 14, 10, 42], [16, 16, 12, 44], [18, 18, 14, 46], [20, 20, 16, 48], [22, 22, 18, 50]] };
  function sizes(q) {
    var s = clean(q).replace(/\b(?:size|sizes)\b/g, ' ').replace(/\s+/g, ' ').trim();
    var m = /^(?:(mens?|men's|womens?|women's|ladies) )?(us|uk|au|eu|eur|aus)\s*(\d+(?:\.5)?)\s*(?:(mens?|men's|womens?|women's|ladies) )?(shoes?|dress|dresses|clothing)(?: (?:(mens?|men's|womens?|women's|ladies) ))?(?:\s+(?:in|to|as)\s+(us|uk|au|eu|eur|aus))?$/.exec(s);
    if (!m) return null;
    var sys = m[2].toUpperCase().replace('EUR', 'EU').replace('AUS', 'AU'), n = +m[3], target = m[7] ? m[7].toUpperCase().replace('EUR', 'EU').replace('AUS', 'AU') : null;
    var who = /wom|lad/.test((m[1] || '') + (m[4] || '') + (m[6] || '')) ? 'women' : 'men';
    var table = /dress|cloth/.test(m[5]) ? DRESS : SHOES[who];
    var col = table.cols.indexOf(sys);
    if (col < 0) return null;
    var row = null;
    table.rows.forEach(function (r) { if (r[col] === n) row = r; });
    if (!row) return { tool: 'sizes', score: 0.7, main: 'Not in the size chart', sub: sys + ' ' + n, lines: ['Charts cover common sizes only.'], copy: '' };
    var kind = table === DRESS ? "women's dress" : who === 'women' ? "women's shoe" : "men's shoe";
    var others = table.cols.map(function (c, i) { return c + ' ' + row[i]; }).filter(function (x, i) { return i !== col; });
    var tcol = target ? table.cols.indexOf(target) : -1;
    return { tool: 'sizes', score: 0.9, main: tcol >= 0 ? target + ' ' + row[tcol] : others.slice(0, 3).join(' · '), sub: sys + ' ' + n + ' ' + kind, lines: [others.join(' · '), 'Approximate; brands differ.'], copy: tcol >= 0 ? target + ' ' + row[tcol] : others.join(', ') };
  }

  // ---------- Paper sizes ----------
  var PAPER = {
    a0: [841, 1189], a1: [594, 841], a2: [420, 594], a3: [297, 420], a4: [210, 297], a5: [148, 210], a6: [105, 148], a7: [74, 105],
    b4: [250, 353], b5: [176, 250], letter: [215.9, 279.4], legal: [215.9, 355.6], tabloid: [279.4, 431.8], dl: [110, 220], c5: [162, 229], c4: [229, 324], 'business card': [90, 55]
  };
  function paper(q) {
    var s = clean(q).replace(/\b(?:paper|size|sheet|envelope|us)\b/g, ' ').replace(/\s+/g, ' ').trim();
    var m = /^(a[0-7]|b[45]|letter|legal|tabloid|dl|c[45]|business card)(?:\s+(?:in|to|as)\s+(mm|cm|inches|inch|in|px|pixels|points|pt))?$/.exec(s);
    if (!m || (!/paper|size|sheet|envelope/.test(q.toLowerCase()) && !m[2] && m[1].length < 3 && !/^a[0-7]$/.test(m[1]))) return null;
    var p = PAPER[m[1]], unit = m[2] || 'mm', w = p[0], h = p[1], out;
    var fmt = function (v, d) { return v.toLocaleString('en-AU', { maximumFractionDigits: d }); };
    if (/^in/.test(unit)) out = fmt(w / 25.4, 2) + ' × ' + fmt(h / 25.4, 2) + ' in';
    else if (unit === 'cm') out = fmt(w / 10, 1) + ' × ' + fmt(h / 10, 1) + ' cm';
    else if (/^(px|pixels)$/.test(unit)) out = Math.round(w / 25.4 * 300) + ' × ' + Math.round(h / 25.4 * 300) + ' px at 300 dpi';
    else if (/^(points|pt)$/.test(unit)) out = Math.round(w / 25.4 * 72) + ' × ' + Math.round(h / 25.4 * 72) + ' pt';
    else out = fmt(w, 1) + ' × ' + fmt(h, 1) + ' mm';
    var name = m[1].length <= 2 ? m[1].toUpperCase() : m[1].charAt(0).toUpperCase() + m[1].slice(1);
    return { tool: 'paper', score: 0.85, main: out, sub: name + ' paper', lines: [fmt(w, 1) + ' × ' + fmt(h, 1) + ' mm · ' + fmt(w / 25.4, 2) + ' × ' + fmt(h / 25.4, 2) + ' in · ' + Math.round(w / 25.4 * 300) + ' × ' + Math.round(h / 25.4 * 300) + ' px at 300 dpi'], copy: out };
  }

  // ---------- Trains ----------
  // ctx.trains(): the latest /api/v1/trains answer ({ station, toward, departures, ... }),
  // { error } when not available, or null while loading (the page fetches it).
  function trains(q, ctx) {
    var s = clean(q);
    if (!/^(?:(?:the )?next trains?|trains?|train times?|when'?s the next train|metro|trains? (?:to|into) (?:the )?city|next train (?:to|into) (?:the )?city)$/.test(s)) return null;
    var t = ctx.trains ? ctx.trains() : null;
    if (!t) return { tool: 'trains', score: 0.9, main: 'Loading trains…', sub: 'Next trains to the city', lines: [], copy: '' };
    if (t.error) return { tool: 'trains', score: 0.9, main: t.error === 'not_set_up' ? 'Waiting for a PTV key' : 'Train times unavailable', sub: t.message || '', lines: [], copy: '' };
    var d = t.departures || [];
    if (!d.length) return { tool: 'trains', score: 0.9, main: 'No trains soon', sub: t.station + ' to ' + t.toward, lines: [], copy: '' };
    var mins = function (x) { return x.minutes <= 0 ? 'now' : x.minutes + ' min'; };
    var at = function (x) { var dt = new Date(x.estimated || x.scheduled); return dt.toLocaleTimeString('en-AU', { hour: 'numeric', minute: '2-digit', timeZone: 'Australia/Melbourne' }); };
    return {
      tool: 'trains', score: 0.9,
      main: mins(d[0]), sub: at(d[0]) + ' from ' + t.station + (d[0].platform ? ', platform ' + d[0].platform : '') + ' to ' + d[0].destination,
      lines: d.slice(1, 4).map(function (x) { return 'Then ' + at(x) + ' (' + mins(x) + ')' + (x.disruption ? ' · disruption' : ''); }).concat((t.disruptions || []).map(function (x) { return '⚠ ' + x.title; })),
      copy: 'Next train ' + at(d[0]) + ' from ' + t.station
    };
  }

  // ---------- Weather ----------
  // ctx.weather(): the latest /api/v1/weather answer for the home city, { error } or null.
  function weather(q, ctx) {
    var s = clean(q);
    if (!/^(?:weather|weather (?:now|today)|forecast|temperature|temp|is it (?:going to )?rain(?:ing)?|will it rain(?: today)?|rain|sunset|sunrise|sunrise sunset)$/.test(s)) return null;
    var w = ctx.weather ? ctx.weather() : null;
    if (!w) return { tool: 'weather', score: 0.9, main: 'Loading weather…', sub: '', lines: [], copy: '' };
    if (w.error) return { tool: 'weather', score: 0.9, main: 'Weather unavailable', sub: w.message || '', lines: [], copy: '' };
    var hm = function (iso) { if (!iso) return ''; var h = +iso.slice(11, 13), mi = iso.slice(14, 16); return ctx.h12 === false ? iso.slice(11, 16) : ((h + 11) % 12 + 1) + ':' + mi + (h < 12 ? ' am' : ' pm'); };
    var t = w.today, n = w.now;
    if (/sun(rise|set)/.test(s)) {
      return { tool: 'weather', score: 0.9, main: /rise/.test(s) && !/set/.test(s) ? hm(t.sunrise) : hm(t.sunset), sub: (/rise/.test(s) && !/set/.test(s) ? 'Sunrise' : 'Sunset') + ' today' + (w.place ? ' in ' + w.place : ''), lines: ['Sunrise ' + hm(t.sunrise) + ' · sunset ' + hm(t.sunset)], copy: 'Sunrise ' + hm(t.sunrise) + ', sunset ' + hm(t.sunset) };
    }
    return {
      tool: 'weather', score: 0.9,
      main: n.temp + '° ' + n.text.toLowerCase(),
      sub: (w.place || 'Your location') + ' now · feels ' + n.feels + '°' + (w.stale ? ' · last known' : ''),
      lines: ['Today ' + t.min + '° to ' + t.max + '°, rain chance ' + t.rain_chance + '%', 'Sunrise ' + hm(t.sunrise) + ' · sunset ' + hm(t.sunset) + ' · wind ' + n.wind_kmh + ' km/h'],
      copy: (w.place || 'Here') + ': ' + n.temp + '°, ' + n.text.toLowerCase() + ', today ' + t.min + '–' + t.max + '°'
    };
  }

  return { weather: weather, trains: trains, holidays: holidays, numbers: numbers, sizes: sizes, paper: paper, words: words, toRoman: toRoman, fromRoman: fromRoman, REGIONS: REGIONS };
});
