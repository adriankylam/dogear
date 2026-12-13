/* Pointer time maths with no DOM: zone offsets, wall-clock conversion, formatting,
   and the time-zone tool that reads queries like "3pm sydney in london".
   Uses only the browser's built-in time zone data (Intl), so it works offline.
   Loaded by the page as window.PointerTime and by the unit tests through require(). */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory((function (n) { var fs = require('fs'); return require(require('path').join(__dirname, fs.readdirSync(__dirname).find(function (f) { return new RegExp('^' + n + '(\\.[0-9a-f]{8})?\\.js$').test(f); }))); })('places'));  // asset names carry a content hash
  else root.PointerTime = factory(root.PointerPlaces);
})(this, function (Places) {
  'use strict';

  var DAY = 864e5;
  var WD = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
  var MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

  // ---------- Offsets ----------
  var fmtCache = Object.create(null);
  function fmt(zone) {
    return fmtCache[zone] || (fmtCache[zone] = new Intl.DateTimeFormat('en-US', {
      timeZone: zone, hourCycle: 'h23', year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric', second: 'numeric'
    }));
  }
  // Minutes ahead of UTC for a place ({zone} or {fixed}) at an instant.
  function offset(place, ts) {
    if (typeof place === 'string') place = { zone: place };
    if (place.fixed !== undefined) return place.fixed;
    var p = {};
    fmt(place.zone).formatToParts(new Date(ts)).forEach(function (x) { p[x.type] = +x.value; });
    var wall = Date.UTC(p.year, p.month - 1, p.day, p.hour % 24, p.minute, p.second);
    return Math.round((wall - Math.floor(ts / 1000) * 1000) / 6e4);
  }
  // Wall-clock parts (y, mo 0-11, d, h, mi, wd) of an instant in a place.
  function parts(place, ts) {
    var d = new Date(ts + offset(place, ts) * 6e4);
    return { y: d.getUTCFullYear(), mo: d.getUTCMonth(), d: d.getUTCDate(), h: d.getUTCHours(), mi: d.getUTCMinutes(), wd: d.getUTCDay() };
  }
  // The instant a wall-clock time happens in a place. In a DST gap it moves
  // forward; in the repeated hour it takes the first one.
  function fromWall(place, y, mo, d, h, mi) {
    var wall = Date.UTC(y, mo, d, h, mi);
    var o1 = offset(place, wall);
    var t = wall - o1 * 6e4;
    var o2 = offset(place, t);
    if (o2 !== o1) {
      var t2 = wall - o2 * 6e4;
      if (offset(place, t2) === o2) t = t2;
    }
    return t;
  }
  // Whole days between two local dates (b - a).
  function dayGap(a, b) { return Math.round((Date.UTC(b.y, b.mo, b.d) - Date.UTC(a.y, a.mo, a.d)) / DAY); }

  // ---------- Formatting ----------
  function clock(p, h12) {
    var mm = (p.mi < 10 ? '0' : '') + p.mi;
    if (!h12) return (p.h < 10 ? '0' : '') + p.h + ':' + mm;
    return ((p.h + 11) % 12 + 1) + ':' + mm + (p.h < 12 ? ' am' : ' pm');
  }
  function dateLabel(p) { return WD[p.wd] + ' ' + p.d + ' ' + MON[p.mo]; }
  function hm(mins) {
    mins = Math.abs(mins);
    var h = Math.floor(mins / 60), m = mins % 60;
    if (!m) return h + (h === 1 ? ' hour' : ' hours');
    return (h ? h + ' h ' : '') + m + ' min';
  }
  function utcLabel(mins) {
    var s = mins < 0 ? '−' : '+', a = Math.abs(mins);
    return 'UTC' + s + Math.floor(a / 60) + (a % 60 ? ':' + (a % 60 < 10 ? '0' : '') + (a % 60) : '');
  }
  // "London is 11 hours behind Sydney"
  function gapSentence(a, b, ts) {
    var diff = offset(b, ts) - offset(a, ts);
    if (diff === 0) return b.name + ' is on the same time as ' + a.name;
    return b.name + ' is ' + hm(diff) + (diff > 0 ? ' ahead of ' : ' behind ') + a.name;
  }
  function relDay(gap) { return gap === 0 ? '' : gap === 1 ? 'next day' : gap === -1 ? 'previous day' : (gap > 0 ? '+' : '') + gap + ' days'; }

  // ---------- Reading times and days ----------
  var TIME_RE = /(^|\s)(?:(\d{1,2})(?:[:.](\d{2}))?\s*(am|pm|a\.m\.?|p\.m\.?|a|p)(?=\s|$)|(\d{1,2})[:h](\d{2})(?:\s*h)?(?=\s|$)|(\d{2})(\d{2})\s*h(?:rs)?(?=\s|$)|(noon|midday|midnight|now))/;
  function readTime(s) {
    var m = TIME_RE.exec(s);
    if (!m) return null;
    var h, mi = 0, now = false;
    if (m[2]) {
      h = +m[2]; mi = +(m[3] || 0);
      if (h < 1 || h > 12 || mi > 59) return null;
      var pm = m[4][0] === 'p';
      h = h % 12 + (pm ? 12 : 0);
    } else if (m[5]) { h = +m[5]; mi = +m[6]; if (h > 24 || mi > 59) return null; h %= 24; }
    else if (m[7]) { h = +m[7]; mi = +m[8]; if (h > 23 || mi > 59) return null; }
    else if (m[9] === 'now') now = true;
    else { h = m[9] === 'midnight' ? 0 : 12; }
    return { h: h, mi: mi, now: now, rest: (s.slice(0, m.index) + m[1] + ' ' + s.slice(m.index + m[0].length)).trim() };
  }

  var WDAYS = { sun: 0, sunday: 0, mon: 1, monday: 1, tue: 2, tues: 2, tuesday: 2, wed: 3, weds: 3, wednesday: 3, thu: 4, thur: 4, thurs: 4, thursday: 4, fri: 5, friday: 5, sat: 6, saturday: 6 };
  var MONTHS = { jan: 0, january: 0, feb: 1, february: 1, mar: 2, march: 2, apr: 3, april: 3, may: 4, jun: 5, june: 5, jul: 6, july: 6, aug: 7, august: 7, sep: 8, sept: 8, september: 8, oct: 9, october: 9, nov: 10, november: 10, dec: 11, december: 11 };
  var MONTH_WORD = '(jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sept?(?:ember)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)';
  var DAY_RES = [
    [/(^|\s)(today|tonight|this evening|this morning)(?=\s|$)/, function () { return { add: 0 }; }],
    [/(^|\s)(tomorrow|tmrw|tmr|tomorow)(?=\s|$)/, function () { return { add: 1 }; }],
    [/(^|\s)(yesterday)(?=\s|$)/, function () { return { add: -1 }; }],
    [/(^|\s)(?:on |next )?(sun(?:day)?|mon(?:day)?|tue(?:s|sday)?|wed(?:s|nesday)?|thu(?:r|rs|rsday)?|fri(?:day)?|sat(?:urday)?)(?=\s|$)/, function (m) { return { wd: WDAYS[m[2]] }; }],
    [new RegExp('(^|\\s)(?:on )?(\\d{1,2})(?:st|nd|rd|th)? ' + MONTH_WORD + '(?: (\\d{4}))?(?=\\s|$)'), function (m) { return { d: +m[2], mo: MONTHS[m[3]], y: m[4] && +m[4] }; }],
    [new RegExp('(^|\\s)(?:on )?' + MONTH_WORD + ' (\\d{1,2})(?:st|nd|rd|th)?(?:,? (\\d{4}))?(?=\\s|$)'), function (m) { return { d: +m[3], mo: MONTHS[m[2]], y: m[4] && +m[4] }; }],
    [/(^|\s)(\d{4})-(\d{2})-(\d{2})(?=\s|$)/, function (m) { return { y: +m[2], mo: +m[3] - 1, d: +m[4] }; }]
  ];
  function readDay(s) {
    for (var i = 0; i < DAY_RES.length; i++) {
      var m = DAY_RES[i][0].exec(s);
      if (m) {
        var v = DAY_RES[i][1](m);
        v.rest = (s.slice(0, m.index) + m[1] + ' ' + s.slice(m.index + m[0].length)).trim();
        return v;
      }
    }
    return null;
  }
  // The local date a day word means, seen from "today" in that place.
  function resolveDay(day, today) {
    var base = Date.UTC(today.y, today.mo, today.d);
    var t = base;
    if (!day) t = base;
    else if (day.add !== undefined) t = base + day.add * DAY;
    else if (day.wd !== undefined) t = base + ((day.wd - today.wd + 7) % 7) * DAY;
    else {
      t = Date.UTC(day.y || today.y, day.mo, day.d);
      if (!day.y && t < base - DAY) t = Date.UTC(today.y + 1, day.mo, day.d);
    }
    var d = new Date(t);
    return { y: d.getUTCFullYear(), mo: d.getUTCMonth(), d: d.getUTCDate() };
  }

  // Splits "sydney london" or "new york tokyo" into two places, if it can.
  function twoPlaces(words) {
    var w = words.split(' ');
    for (var i = 1; i < w.length; i++) {
      var a = Places.lookup(w.slice(0, i).join(' ')), b = Places.lookup(w.slice(i).join(' '));
      if (a && b) return [a, b];
    }
    return null;
  }

  // ---------- The time-zone tool ----------
  // ctx: { now, home: place, cities: [place], h12 }
  // Returns null, or { tool, score, main, sub, lines, copy, rows }.
  function answer(q, ctx) {
    if (!Places.norm(q)) return null;
    var raw = q.toLowerCase().replace(/→|->|=>/g, ' to ').replace(/[,?!]/g, ' ').replace(/\s+/g, ' ').trim();
    raw = raw.replace(/^(?:what(?:'s| is)? (?:the )?time (?:is it )?(?:in |at )?|current time in |time (?:now )?in |time at |convert |when is )/, '');
    raw = raw.replace(/\s+(?:time|now)$/, function (x) { return /now/.test(x) ? ' now' : ''; });
    var t = readTime(raw);
    var rest = t ? t.rest : raw;
    var day = readDay(rest);
    if (day) rest = day.rest;
    rest = Places.norm(rest).replace(/^(?:at|on) /, '');

    var from = null, to = null, toward = false;
    var m = /^(.*?) (?:in|to|into|as|for|vs|and|=) (.+)$/.exec(rest);
    if (/^(?:in|to|for) /.test(rest)) { to = Places.lookup(rest.replace(/^(?:in|to|for) /, '')); toward = true; if (!to) return null; }
    else if (m && Places.lookup(m[1]) && Places.lookup(m[2])) { from = Places.lookup(m[1]); to = Places.lookup(m[2]); }
    else if (rest && Places.lookup(rest)) { from = Places.lookup(rest); }
    else if (rest && twoPlaces(rest)) { var two = twoPlaces(rest); from = two[0]; to = two[1]; }
    else if (rest) return null;

    var home = ctx.home, now = ctx.now, h12 = ctx.h12;
    var timed = t && !t.now;
    if (!from && !to && !timed && !day) return null;

    var score = 0.5 + (timed ? 0.2 : 0) + (from ? 0.15 : 0) + (to ? 0.15 : 0);

    // Just a city: what time is it there, and how far from home.
    if (from && !to && !timed && !day) {
      var p = parts(from, now), hp = parts(home, now);
      var gap = dayGap(hp, p);
      return {
        tool: 'time', score: score,
        main: clock(p, h12), sub: dateLabel(p) + ' in ' + from.name + (relDay(gap) ? ' (' + relDay(gap) + ')' : ''),
        lines: [same(from, home) ? from.name + ' is on your home time' : gapSentence(home, from, now) + (from.fixed === undefined ? ' · ' + utcLabel(offset(from, now)) : '')],
        copy: clock(p, h12) + ' ' + dateLabel(p) + ' in ' + from.name,
        rows: rowsAt(now, ctx, [from])
      };
    }

    // Two places, no time: now in both, and the gap.
    if (from && to && !timed && !day) {
      var pa = parts(from, now), pb = parts(to, now);
      return {
        tool: 'time', score: score,
        main: clock(pb, h12), sub: dateLabel(pb) + ' in ' + to.name,
        lines: [clock(pa, h12) + ' ' + dateLabel(pa) + ' in ' + from.name, gapSentence(from, to, now)],
        copy: gapSentence(from, to, now),
        rows: rowsAt(now, ctx, [from, to])
      };
    }

    // A time (and maybe a day) somewhere, converted somewhere else.
    var src = toward ? home : (from || home);
    var dst = to || (from ? home : null);
    var ts;
    if (timed) {
      var date = resolveDay(day, parts(src, now));
      ts = fromWall(src, date.y, date.mo, date.d, t.h, t.mi);
    } else {
      var dd = resolveDay(day, parts(src, now)), np = parts(src, now);
      ts = fromWall(src, dd.y, dd.mo, dd.d, np.h, np.mi);
    }
    var ps = parts(src, ts);
    if (!dst || same(src, dst)) {
      // "3pm" alone: that home time around your saved cities.
      return {
        tool: 'time', score: dst ? score : 0.45, at: ts,
        main: clock(ps, h12), sub: dateLabel(ps) + ' in ' + src.name,
        lines: dst ? [] : ['Your saved cities at that moment are listed below.'],
        copy: clock(ps, h12) + ' ' + dateLabel(ps) + ' in ' + src.name,
        rows: rowsAt(ts, ctx, [src])
      };
    }
    var pd = parts(dst, ts);
    var rel = relDay(dayGap(ps, pd));
    return {
      tool: 'time', score: score, at: ts,
      main: clock(pd, h12), sub: dateLabel(pd) + ' in ' + dst.name + (rel ? ' (' + rel + ')' : ''),
      lines: [clock(ps, h12) + ' ' + dateLabel(ps) + ' in ' + src.name, gapSentence(src, dst, ts)],
      copy: clock(ps, h12) + ' ' + src.name + ' (' + dateLabel(ps) + ') = ' + clock(pd, h12) + ' ' + dst.name + ' (' + dateLabel(pd) + ')',
      rows: rowsAt(ts, ctx, [src, dst])
    };
  }

  function same(a, b) { return a.zone === b.zone && a.fixed === b.fixed; }

  // Home + saved cities (+ the places in the answer) at one instant.
  function rowsAt(ts, ctx, extra) {
    var out = [], seen = new Set();
    [ctx.home].concat(extra || [], ctx.cities || []).forEach(function (pl) {
      var key = pl.name + '|' + pl.zone;
      if (seen.has(key)) return;
      seen.add(key);
      var p = parts(pl, ts);
      out.push({ name: pl.name, time: clock(p, ctx.h12), date: dateLabel(p), gap: relDay(dayGap(parts(ctx.home, ts), p)), hour: p.h + p.mi / 60 });
    });
    return out;
  }

  // ---------- ISO week ----------
  function isoWeek(p) {
    var d = new Date(Date.UTC(p.y, p.mo, p.d));
    var wd = d.getUTCDay() || 7;
    d.setUTCDate(d.getUTCDate() + 4 - wd);
    var y0 = Date.UTC(d.getUTCFullYear(), 0, 1);
    return { week: Math.ceil(((d - y0) / DAY + 1) / 7), year: d.getUTCFullYear() };
  }
  function weekAnswer(q, ctx) {
    if (!/^(?:what )?(?:iso )?week(?: number| no)?(?: is it)?(?: today| now)?$|^what week is it$/.test(Places.norm(q))) return null;
    var w = isoWeek(parts(ctx.home, ctx.now));
    return { tool: 'week', score: 0.9, main: 'Week ' + w.week, sub: 'ISO week of ' + w.year + ', in ' + ctx.home.name, lines: [], copy: 'Week ' + w.week };
  }

  return {
    offset: offset, parts: parts, fromWall: fromWall, clock: clock, dateLabel: dateLabel, hm: hm, utcLabel: utcLabel,
    gapSentence: gapSentence, readTime: readTime, readDay: readDay, resolveDay: resolveDay, isoWeek: isoWeek,
    answer: answer, weekAnswer: weekAnswer, rowsAt: rowsAt, dayGap: dayGap
  };
});
