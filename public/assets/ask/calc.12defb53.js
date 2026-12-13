/* Pointer everyday maths with no DOM: units, a calculator with percentages, tip and
   bill split, GST/VAT, and date and duration maths. Each tool reads a query and returns
   null or an answer { tool, score, main, sub, lines, copy }.
   Loaded by the page as window.PointerCalc and by the unit tests through require(). */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.PointerCalc = factory();
})(this, function () {
  'use strict';

  function num(n, d) {
    if (!isFinite(n)) return String(n);
    if (d === undefined) {
      var a = Math.abs(n);
      d = a === 0 ? 0 : a >= 1000 ? 2 : a >= 1 ? 4 : a >= 0.001 ? 6 : 10;
    }
    var s = n.toLocaleString('en-AU', { maximumFractionDigits: d });
    return s === '-0' ? '0' : s;
  }
  function money(n) { return n.toLocaleString('en-AU', { minimumFractionDigits: 2, maximumFractionDigits: 2 }); }
  function clean(q) { return String(q).toLowerCase().replace(/[’']/g, "'").replace(/\s+/g, ' ').replace(/\?$/, '').trim(); }
  var NUM = '(-?\\d[\\d,]*(?:\\.\\d+)?|-?\\.\\d+)';
  function parseNum(s) { return parseFloat(String(s).replace(/,/g, '')); }

  // ---------- Units ----------
  // [factor to the base unit, names...]; temperature is special-cased.
  var UNITS = {
    length: { base: 'm', u: {
      mm: [0.001, 'mm', 'millimetre', 'millimetres', 'millimeter', 'millimeters'],
      cm: [0.01, 'cm', 'centimetre', 'centimetres', 'centimeter', 'centimeters'],
      m: [1, 'm', 'metre', 'metres', 'meter', 'meters'],
      km: [1000, 'km', 'kms', 'kilometre', 'kilometres', 'kilometer', 'kilometers', 'k'],
      in: [0.0254, 'in', 'inch', 'inches', '"'],
      ft: [0.3048, 'ft', 'foot', 'feet', "'"],
      yd: [0.9144, 'yd', 'yard', 'yards'],
      mi: [1609.344, 'mi', 'mile', 'miles'],
      nmi: [1852, 'nmi', 'nautical mile', 'nautical miles']
    }, pair: { mm: 'in', cm: 'in', m: 'ft', km: 'mi', in: 'cm', ft: 'm', yd: 'm', mi: 'km', nmi: 'km' } },
    mass: { base: 'kg', u: {
      mg: [1e-6, 'mg', 'milligram', 'milligrams'],
      g: [0.001, 'g', 'gram', 'grams', 'gm'],
      kg: [1, 'kg', 'kgs', 'kilo', 'kilos', 'kilogram', 'kilograms'],
      t: [1000, 't', 'tonne', 'tonnes', 'metric ton', 'metric tons'],
      oz: [0.028349523125, 'oz', 'ounce', 'ounces'],
      lb: [0.45359237, 'lb', 'lbs', 'pound', 'pounds'],
      st: [6.35029318, 'st', 'stone', 'stones']
    }, pair: { mg: 'oz', g: 'oz', kg: 'lb', t: 'lb', oz: 'g', lb: 'kg', st: 'kg' } },
    volume: { base: 'l', u: {
      ml: [0.001, 'ml', 'millilitre', 'millilitres', 'milliliter', 'milliliters'],
      l: [1, 'l', 'litre', 'litres', 'liter', 'liters', 'ltr'],
      tsp: [0.005, 'tsp', 'teaspoon', 'teaspoons'],
      tbsp: [0.02, 'tbsp', 'tablespoon', 'tablespoons'],
      cup: [0.25, 'cup', 'cups'],
      floz: [0.0295735295625, 'fl oz', 'floz', 'fluid ounce', 'fluid ounces'],
      pt: [0.473176473, 'pt', 'pint', 'pints', 'us pint', 'us pints'],
      ukpt: [0.56826125, 'uk pint', 'uk pints', 'imperial pint', 'imperial pints'],
      qt: [0.946352946, 'qt', 'quart', 'quarts'],
      gal: [3.785411784, 'gal', 'gallon', 'gallons', 'us gallon', 'us gallons'],
      ukgal: [4.54609, 'uk gallon', 'uk gallons', 'imperial gallon', 'imperial gallons']
    }, pair: { ml: 'floz', l: 'gal', tsp: 'ml', tbsp: 'ml', cup: 'ml', floz: 'ml', pt: 'ml', ukpt: 'ml', qt: 'l', gal: 'l', ukgal: 'l' } },
    speed: { base: 'm/s', u: {
      kmh: [1 / 3.6, 'km/h', 'kmh', 'kph', 'kmph', 'km per hour', 'kilometres per hour', 'kilometers per hour'],
      mph: [0.44704, 'mph', 'miles per hour', 'mi/h'],
      ms: [1, 'm/s', 'metres per second', 'meters per second', 'mps'],
      kn: [0.514444, 'knot', 'knots', 'kn', 'kt']
    }, pair: { kmh: 'mph', mph: 'kmh', ms: 'kmh', kn: 'kmh' } },
    area: { base: 'm²', u: {
      cm2: [1e-4, 'cm²', 'cm2', 'sq cm', 'square centimetres'],
      in2: [0.00064516, 'in²', 'in2', 'sq in', 'square inch', 'square inches'],
      m2: [1, 'm²', 'm2', 'sqm', 'sq m', 'square metre', 'square metres', 'square meter', 'square meters'],
      km2: [1e6, 'km²', 'km2', 'sq km', 'square kilometres', 'square kilometers'],
      ft2: [0.09290304, 'ft²', 'ft2', 'sq ft', 'sqft', 'square foot', 'square feet'],
      ha: [1e4, 'ha', 'hectare', 'hectares'],
      acre: [4046.8564224, 'acre', 'acres', 'ac'],
      mi2: [2589988.110336, 'mi²', 'mi2', 'sq mi', 'square mile', 'square miles']
    }, pair: { cm2: 'in2', in2: 'cm2', m2: 'ft2', km2: 'mi2', ft2: 'm2', ha: 'acre', acre: 'ha', mi2: 'km2' } },
    data: { base: 'B', u: {
      b: [1, 'b', 'byte', 'bytes'],
      kb: [1e3, 'kb', 'kilobyte', 'kilobytes'], mb: [1e6, 'mb', 'megabyte', 'megabytes'],
      gb: [1e9, 'gb', 'gigabyte', 'gigabytes'], tb: [1e12, 'tb', 'terabyte', 'terabytes'],
      kib: [1024, 'kib', 'kibibyte'], mib: [1048576, 'mib', 'mebibyte'], gib: [1073741824, 'gib', 'gibibyte'], tib: [1099511627776, 'tib', 'tebibyte']
    }, pair: { b: 'kb', kb: 'kib', mb: 'mib', gb: 'gib', tb: 'tib', kib: 'kb', mib: 'mb', gib: 'gb', tib: 'tb' } }
  };
  var TEMPS = { c: ['°C', 'c', '°c', 'celsius', 'centigrade', 'deg c', 'degrees c', 'degrees celsius'], f: ['°F', 'f', '°f', 'fahrenheit', 'deg f', 'degrees f', 'degrees fahrenheit'], k: ['K', 'kelvin', 'kelvins'] };
  var UNIT_INDEX = Object.create(null);
  Object.keys(UNITS).forEach(function (cat) {
    Object.keys(UNITS[cat].u).forEach(function (key) {
      UNITS[cat].u[key].slice(1).forEach(function (name) { if (!UNIT_INDEX[name]) UNIT_INDEX[name] = { cat: cat, key: key }; });
    });
  });
  Object.keys(TEMPS).forEach(function (key) { TEMPS[key].forEach(function (name) { UNIT_INDEX[name] = { cat: 'temp', key: key }; }); });
  var DATA_LABEL = { b: 'B', kb: 'kB', mb: 'MB', gb: 'GB', tb: 'TB', kib: 'KiB', mib: 'MiB', gib: 'GiB', tib: 'TiB' };
  function label(cat, key) { return cat === 'temp' ? TEMPS[key][0] : cat === 'data' ? DATA_LABEL[key] : UNITS[cat].u[key][1]; }
  function unitOf(s) { s = String(s || '').trim().replace(/\.$/, ''); return UNIT_INDEX[s] || null; }
  function toBase(cat, key, v) { return v * UNITS[cat].u[key][0]; }
  function fromBase(cat, key, v) { return v / UNITS[cat].u[key][0]; }
  function convTemp(v, from, to) {
    var c = from === 'c' ? v : from === 'f' ? (v - 32) * 5 / 9 : v - 273.15;
    return to === 'c' ? c : to === 'f' ? c * 9 / 5 + 32 : c + 273.15;
  }

  function units(q) {
    var s = clean(q).replace(/^(?:convert|how many|what is|what's)\s+/, '');
    var from, to, v, m;
    // 5'11", 5 ft 11 in, 5ft11
    m = /^(\d+)\s*(?:'|ft|feet|foot)\s*(\d+(?:\.\d+)?)\s*(?:"|in|inches)?(?:\s+(?:in|to|as)\s+(.+))?$/.exec(s);
    if (m) {
      v = +m[1] * 0.3048 + +m[2] * 0.0254;
      to = m[3] ? unitOf(m[3]) : { cat: 'length', key: 'cm' };
      if (!to || to.cat !== 'length') return null;
      var outFt = fromBase('length', to.key, v);
      return { tool: 'units', score: 0.85, main: num(outFt, to.key === 'cm' || to.key === 'mm' ? 1 : 3) + ' ' + label('length', to.key), sub: m[1] + ' ft ' + m[2] + ' in', lines: [], copy: num(outFt, 1) + ' ' + label('length', to.key) };
    }
    m = new RegExp('^' + NUM + '\\s*([a-z°"\'²/][a-z°"\'²/ 2.]*?)(?:\\s+(?:in|to|into|as|=)\\s+(?:how many\\s+)?([a-z°"\'²/][a-z°"\'²/ 2.]*?))?$').exec(s);
    if (!m) {
      // "how many cm in an inch"
      m = /^(?:how many\s+)?([a-z°²/ 2]+?) (?:in|per) (?:a|an|one|1) ([a-z°²/ 2]+)$/.exec(s);
      if (!m) return null;
      to = unitOf(m[1]); from = unitOf(m[2]);
      if (!to || !from || to.cat !== from.cat) return null;
      v = 1;
    } else {
      v = parseNum(m[1]); from = unitOf(m[2]); to = m[3] ? unitOf(m[3]) : null;
      if (!from || (m[3] && !to)) return null;
    }
    if (!to) {
      if (from.cat === 'temp') to = { cat: 'temp', key: from.key === 'c' ? 'f' : 'c' };
      else to = { cat: from.cat, key: UNITS[from.cat].pair[from.key] };
    }
    if (from.cat !== to.cat) return null;
    var out, lines = [];
    if (from.cat === 'temp') out = convTemp(v, from.key, to.key);
    else {
      out = fromBase(to.cat, to.key, toBase(from.cat, from.key, v));
      // A second reading for feet and inches, stone and pounds.
      if (to.key === 'ft' && out < 10) { var ft = Math.floor(out + 1e-9), inch = (out - ft) * 12; lines.push(ft + ' ft ' + num(inch, 1) + ' in'); }
      if (to.key === 'cm' && from.cat === 'length' && v && out >= 100 && out < 250 && from.key !== 'm') lines.push(num(out / 100, 2) + ' m');
      if (to.key === 'lb' && out > 14 && out < 600) { var st = Math.floor(out / 14); lines.push(st + ' st ' + num(out - st * 14, 1) + ' lb'); }
    }
    var a = Math.abs(out);
    var main = num(out, from.cat === 'temp' ? 1 : a >= 1000 ? 2 : a >= 100 ? 1 : a >= 1 ? 3 : undefined) + ' ' + label(to.cat, to.key);
    var single = !m[3] && m.length > 3;
    return { tool: 'units', score: single ? 0.6 : 0.85, main: main, sub: num(v) + ' ' + label(from.cat, from.key), lines: lines, copy: main };
  }

  // ---------- Calculator with percentages ----------
  // A small recursive-descent parser: + - * / ^ ( ), "x", "×", "÷", and % as "of the
  // left-hand side" after + or - ("80 + 15%"), otherwise "/100".
  function evaluate(expr) {
    var s = expr.replace(/×|x(?=\s*[\d.(])/g, '*').replace(/÷/g, '/').replace(/,(?=\d{3})/g, '').replace(/\s+/g, '');
    if (!/^[\d.+\-*/^()%]+$/.test(s) || !/\d/.test(s)) return null;
    var i = 0;
    function peek() { return s[i]; }
    function number() {
      var m = /^\d*\.?\d+(?:e[+-]?\d+)?/i.exec(s.slice(i));
      if (!m) throw new Error('number');
      i += m[0].length;
      return parseFloat(m[0]);
    }
    function atom() {
      if (peek() === '(') { i++; var v = sum(); if (peek() !== ')') throw new Error(')'); i++; return post(v); }
      if (peek() === '-') { i++; return -atom(); }
      if (peek() === '+') { i++; return atom(); }
      return post(number());
    }
    function post(v) { return v; }
    function power() { var b = atom(); if (peek() === '^') { i++; return Math.pow(b, power()); } return b; }
    function pct(v) { if (peek() === '%') { i++; return { pct: v }; } return v; }
    function val(x) { return typeof x === 'object' ? x.pct / 100 : x; }
    function product() {
      var v = pct(power());
      while (peek() === '*' || peek() === '/') {
        var op = s[i++]; var r = val(pct(power()));
        v = op === '*' ? val(v) * r : val(v) / r;
      }
      return v;
    }
    function sum() {
      var v = val(product());
      while (peek() === '+' || peek() === '-') {
        var op = s[i++]; var r = product();
        var rv = typeof r === 'object' ? v * r.pct / 100 : r;
        v = op === '+' ? v + rv : v - rv;
      }
      return v;
    }
    try {
      var out = sum();
      if (i !== s.length || !isFinite(out)) return null;
      return out;
    } catch (e) { return null; }
  }

  function calc(q) {
    var s = clean(q).replace(/^(?:what is|what's|calc|calculate|=)\s*/, '');
    var m;
    // 17% of 2300
    if ((m = new RegExp('^' + NUM + '\\s*% of ' + NUM + '$').exec(s))) {
      var r = parseNum(m[1]) / 100 * parseNum(m[2]);
      return { tool: 'calc', score: 0.9, main: num(r), sub: m[1] + '% of ' + m[2], lines: [], copy: num(r).replace(/,/g, '') };
    }
    // 15% off 80
    if ((m = new RegExp('^' + NUM + '\\s*% off ' + NUM + '$').exec(s))) {
      var base = parseNum(m[2]), off = base * parseNum(m[1]) / 100;
      return { tool: 'calc', score: 0.9, main: num(base - off), sub: m[1] + '% off ' + m[2], lines: ['You save ' + num(off)], copy: num(base - off).replace(/,/g, '') };
    }
    // 30 is what % of 120 / 30 of 120 as a %
    if ((m = new RegExp('^' + NUM + ' (?:is what (?:%|percent) of|as a (?:%|percent) of|of) ' + NUM + '(?: as a (?:%|percent))?$').exec(s)) && /%|percent/.test(s)) {
      var p = parseNum(m[1]) / parseNum(m[2]) * 100;
      return { tool: 'calc', score: 0.9, main: num(p, 2) + '%', sub: m[1] + ' of ' + m[2], lines: [], copy: num(p, 2) + '%' };
    }
    // % change from 80 to 100
    if ((m = new RegExp('^(?:% |percent(?:age)? )?change (?:from )?' + NUM + ' to ' + NUM + '$').exec(s))) {
      var a = parseNum(m[1]), b = parseNum(m[2]), c = (b - a) / a * 100;
      return { tool: 'calc', score: 0.9, main: (c > 0 ? '+' : '') + num(c, 2) + '%', sub: 'From ' + m[1] + ' to ' + m[2], lines: [], copy: num(c, 2) + '%' };
    }
    if (!/[+\-*/^x×÷%()]/.test(s.replace(/^-/, ''))) return null;
    var v = evaluate(s);
    if (v === null) return null;
    return { tool: 'calc', score: 0.7, main: num(v), sub: s.replace(/\*/g, '×').replace(/\//g, '÷'), lines: [], copy: String(+v.toPrecision(12)) };
  }

  // ---------- Tip and split ----------
  function tip(q) {
    var s = clean(q).replace(/\$/g, '').replace(/ (?:people|persons|ways|way|of us)\b/g, '');
    var m, total, pct = 0, ways = 1;
    // "tip 15% on 86.40 split 3", "86.40 tip 15% split 3", "split 120 4", "120 split 4", "tip 20 50"
    var t = /\btip (\d+(?:\.\d+)?)\s*%?/.exec(s) || /(\d+(?:\.\d+)?)\s*% tip\b/.exec(s);
    var sp = /\b(?:split|between|among)\s*(?:by |in |into )?(\d+)\b/.exec(s);
    if (!t && !sp) return null;
    var rest = s.replace(t ? t[0] : '', ' ').replace(sp ? sp[0] : '', ' ').replace(/\b(?:on|of|for|the|bill|and|with|total)\b/g, ' ').trim();
    if (t) pct = +t[1];
    if (sp) ways = +sp[1];
    m = new RegExp('^' + NUM + '$').exec(rest.replace(/\s+/g, ''));
    if (!m) return null;
    total = parseNum(m[1]);
    if (!(total > 0) || ways < 1 || ways > 100 || pct > 100) return null;
    var tipAmt = total * pct / 100, all = total + tipAmt, each = all / ways;
    var lines = [];
    if (pct) lines.push('Tip ' + pct + '%: ' + money(tipAmt) + ' · total ' + money(all));
    if (ways > 1) lines.push('Split ' + ways + ' ways, rounded up: ' + money(Math.ceil(each)) + ' each');
    if (pct) [10, 15, 20].filter(function (x) { return x !== pct; }).forEach(function (x) { lines.push('At ' + x + '%: ' + money((total * (1 + x / 100)) / ways) + (ways > 1 ? ' each' : ' total')); });
    return { tool: 'tip', score: 0.9, main: money(ways > 1 ? each : all) + (ways > 1 ? ' each' : ''), sub: money(total) + (pct ? ' + ' + pct + '% tip' : '') + (ways > 1 ? ', split ' + ways + ' ways' : ''), lines: lines, copy: money(ways > 1 ? each : all) };
  }

  // ---------- GST and VAT ----------
  var TAX = {
    au: ['Australia', 'GST', 10], nz: ['New Zealand', 'GST', 15], sg: ['Singapore', 'GST', 9], ca: ['Canada', 'GST', 5],
    uk: ['United Kingdom', 'VAT', 20], ie: ['Ireland', 'VAT', 23], de: ['Germany', 'VAT', 19], fr: ['France', 'VAT', 20],
    it: ['Italy', 'VAT', 22], es: ['Spain', 'VAT', 21], nl: ['Netherlands', 'VAT', 21], jp: ['Japan', 'consumption tax', 10],
    in: ['India', 'GST', 18], ae: ['UAE', 'VAT', 5], ch: ['Switzerland', 'VAT', 8.1], se: ['Sweden', 'VAT', 25], za: ['South Africa', 'VAT', 15]
  };
  var TAX_WORDS = { australia: 'au', aus: 'au', 'new zealand': 'nz', nz: 'nz', singapore: 'sg', canada: 'ca', uk: 'uk', gb: 'uk', britain: 'uk', england: 'uk', ireland: 'ie', germany: 'de', france: 'fr', italy: 'it', spain: 'es', netherlands: 'nl', japan: 'jp', india: 'in', uae: 'ae', dubai: 'ae', switzerland: 'ch', sweden: 'se', 'south africa': 'za' };
  function gst(q) {
    var s = clean(q).replace(/\$/g, '');
    if (!/\b(gst|vat|tax)\b/.test(s)) return null;
    var country = 'au', rate = null, m;
    Object.keys(TAX_WORDS).forEach(function (w) { if (new RegExp('\\b' + w + '\\b').test(s)) { country = TAX_WORDS[w]; s = s.replace(new RegExp('\\b' + w + '\\b'), ' '); } });
    if (/\bvat\b/.test(s) && country === 'au') country = 'uk';
    var r = /(\d+(?:\.\d+)?)\s*%/.exec(s);
    if (r) { rate = +r[1]; s = s.replace(r[0], ' '); }
    var info = TAX[country];
    rate = rate === null ? info[2] : rate;
    var name = /\bvat\b/.test(s) ? 'VAT' : /\bgst\b/.test(s) ? 'GST' : info[1];
    var mode = /\b(inc|incl|including|inclusive|with|includes)\b/.test(s) ? 'inc' : /\b(ex|excl|excluding|exclusive|plus|\+|add|before)\b/.test(s) ? 'ex' : /\b(remove|minus|less|take off|without|from)\b/.test(s) ? 'inc' : /\bon\b/.test(s) ? 'on' : 'both';
    m = new RegExp(NUM).exec(s.replace(/\b(gst|vat|tax)\b/g, ' '));
    if (!m) return null;
    var n = parseNum(m[1]), f = rate / 100;
    var exFromInc = n / (1 + f), taxIn = n - exFromInc, taxOn = n * f, incFromEx = n + taxOn;
    var where = info[0] + ' ' + name + ' ' + rate + '%';
    if (mode === 'inc') return { tool: 'gst', score: 0.9, main: money(exFromInc) + ' ex ' + name, sub: money(n) + ' including ' + name, lines: [name + ': ' + money(taxIn), where], copy: money(exFromInc) };
    if (mode === 'ex') return { tool: 'gst', score: 0.9, main: money(incFromEx) + ' inc ' + name, sub: money(n) + ' plus ' + name, lines: [name + ': ' + money(taxOn), where], copy: money(incFromEx) };
    if (mode === 'on') return { tool: 'gst', score: 0.9, main: money(taxOn) + ' ' + name, sub: name + ' on ' + money(n), lines: ['Total ' + money(incFromEx), where], copy: money(taxOn) };
    return { tool: 'gst', score: 0.85, main: money(incFromEx) + ' inc ' + name, sub: money(n) + ' plus ' + name + ' (' + name + ' ' + money(taxOn) + ')',
      lines: ['If ' + money(n) + ' already includes ' + name + ': ' + money(exFromInc) + ' ex ' + name + ', ' + name + ' ' + money(taxIn), where], copy: money(incFromEx) };
  }

  // ---------- Dates and durations ----------
  var DAY = 864e5;
  var WD = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
  var WDL = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
  var MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  var MONTHS = { jan: 0, feb: 1, mar: 2, apr: 3, may: 4, jun: 5, jul: 6, aug: 7, sep: 8, oct: 9, nov: 10, dec: 11 };
  function dayLabel(t) { var d = new Date(t); return WD[d.getUTCDay()] + ' ' + d.getUTCDate() + ' ' + MON[d.getUTCMonth()] + ' ' + d.getUTCFullYear(); }
  // A day as midnight UTC of that calendar date. today: { y, mo, d }
  function readDate(s, today, keepYear) {
    s = s.trim().replace(/^the /, '');
    var base = Date.UTC(today.y, today.mo, today.d), m;
    if (/^(today|now)$/.test(s)) return base;
    if (/^(tomorrow|tmrw)$/.test(s)) return base + DAY;
    if (s === 'yesterday') return base - DAY;
    if ((m = /^(\d{4})-(\d{1,2})-(\d{1,2})$/.exec(s))) return Date.UTC(+m[1], +m[2] - 1, +m[3]);
    if ((m = /^(\d{1,2})\/(\d{1,2})(?:\/(\d{2,4}))?$/.exec(s))) { // day first (Australia)
      var y = m[3] ? (+m[3] < 100 ? 2000 + +m[3] : +m[3]) : today.y;
      var tn = Date.UTC(y, +m[2] - 1, +m[1]);
      if (!m[3] && !keepYear && tn < base - 7 * DAY) tn = Date.UTC(y + 1, +m[2] - 1, +m[1]);
      return tn;
    }
    var mm = /^(?:(\d{1,2})(?:st|nd|rd|th)? ([a-z]{3})[a-z]*|([a-z]{3})[a-z]* (\d{1,2})(?:st|nd|rd|th)?),?(?: (\d{4}))?$/.exec(s);
    if (mm) {
      var mon = MONTHS[mm[2] || mm[3]], d = +(mm[1] || mm[4]);
      if (mon === undefined || d < 1 || d > 31) return null;
      var yy = mm[5] ? +mm[5] : today.y;
      var t = Date.UTC(yy, mon, d);
      if (!mm[5] && !keepYear && t < base - 7 * DAY) t = Date.UTC(yy + 1, mon, d);
      return t;
    }
    if ((m = /^(?:next |this )?(sun|mon|tue|wed|thu|fri|sat)[a-z]*$/.exec(s))) {
      var wd = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'].indexOf(m[1]);
      var gap = (wd - new Date(base).getUTCDay() + 7) % 7 || 7;
      return base + gap * DAY;
    }
    if ((m = /^christmas$/.exec(s))) return readDate('25 dec', today);
    if (s === 'new year' || s === "new year's day" || s === 'new years') return Date.UTC(today.y + 1, 0, 1);
    return null;
  }
  var SPAN_RE = /(\d+(?:\.\d+)?)\s*(days?|d|weeks?|wks?|w|months?|mos?|years?|yrs?|y|business days?|working days?|weekdays?)\b/;
  function addSpan(t, n, unit, sign) {
    var d = new Date(t);
    if (/^(business|working|weekday)/.test(unit)) {
      var left = n;
      while (left > 0) { t += sign * DAY; var wd = new Date(t).getUTCDay(); if (wd !== 0 && wd !== 6) left--; }
      return t;
    }
    if (/^(months?|mos?)$/.test(unit)) { d.setUTCMonth(d.getUTCMonth() + sign * n); return d.getTime(); }
    if (/^(years?|yrs?|y)$/.test(unit)) { d.setUTCFullYear(d.getUTCFullYear() + sign * n); return d.getTime(); }
    var days = /^(weeks?|wks?|w)$/.test(unit) ? n * 7 : n;
    return t + sign * days * DAY;
  }
  function spanWords(days) {
    var a = Math.abs(days), w = Math.floor(a / 7), r = a % 7;
    var out = a + (a === 1 ? ' day' : ' days');
    if (w) out += ' (' + w + (w === 1 ? ' week' : ' weeks') + (r ? ' ' + r + (r === 1 ? ' day' : ' days') : '') + ')';
    return out;
  }
  function businessDays(a, b) {
    var n = 0, s = Math.min(a, b), e = Math.max(a, b);
    for (var t = s; t < e; t += DAY) { var wd = new Date(t).getUTCDay(); if (wd !== 0 && wd !== 6) n++; }
    return n;
  }
  function hmToMin(s) {
    var m = /^(\d{1,2})(?::(\d{2}))?\s*(am|pm)?$/.exec(s.trim());
    if (!m) return null;
    var h = +m[1], mi = +(m[2] || 0);
    if (m[3]) { if (h < 1 || h > 12) return null; h = h % 12 + (m[3] === 'pm' ? 12 : 0); }
    else if (!m[2]) return null;
    if (h > 23 || mi > 59) return null;
    return h * 60 + mi;
  }
  function durMin(s) {
    var re = /(\d+(?:\.\d+)?)\s*(hours?|hrs?|h|minutes?|mins?|m)(?![a-z])/g, m, total = 0, found = false, left = s;
    while ((m = re.exec(s))) { found = true; total += /^h/.test(m[2]) ? +m[1] * 60 : +m[1]; left = left.replace(m[0], ''); }
    if (!found && (m = /^(\d+):(\d{2})$/.exec(s.trim()))) return +m[1] * 60 + +m[2];
    return found && !left.trim() ? total : null;
  }
  function hmWords(min) { var h = Math.floor(min / 60), m = Math.round(min % 60); return (h ? h + ' h' : '') + (h && m ? ' ' : '') + (m || !h ? m + ' min' : ''); }

  // ctx.today: { y, mo, d } in the home zone
  function dates(q, ctx) {
    var s = clean(q);
    var whatDay = /^what day (?:is|was|will be) /.test(s);
    s = s.replace(/^(?:what is|what's|what date is|what day (?:is|was|will be))\s+/, '');
    s = s.replace(/^countdown(?: to)? /, 'days until ');
    var today = ctx.today, base = Date.UTC(today.y, today.mo, today.d), m;
    // 90 days from today / 2 weeks after 1 mar / 3 months before christmas / 10 business days from now
    if ((m = new RegExp('^' + SPAN_RE.source + ' (from|after|before|until|since)(?: (.+))?$').exec(s))) {
      var from = m[4] ? readDate(m[4], today) : base;
      if (from === null || /until|since/.test(m[3])) return null;
      var t = addSpan(from, +m[1], m[2], m[3] === 'before' ? -1 : 1);
      return { tool: 'dates', score: 0.9, main: dayLabel(t), sub: m[1] + ' ' + m[2] + ' ' + m[3] + ' ' + (m[4] ? dayLabel(from) : 'today'), lines: [spanWords(Math.round((t - base) / DAY)) + (t >= base ? ' from today' : ' ago')], copy: dayLabel(t) };
    }
    // 3 weeks ago / in 10 days
    if ((m = new RegExp('^(?:in )?' + SPAN_RE.source + '( ago)?$').exec(s)) && (m[3] || /^in /.test(s))) {
      var t2 = addSpan(base, +m[1], m[2], m[3] ? -1 : 1);
      return { tool: 'dates', score: 0.85, main: dayLabel(t2), sub: (m[3] ? m[1] + ' ' + m[2] + ' ago' : 'In ' + m[1] + ' ' + m[2]), lines: [], copy: dayLabel(t2) };
    }
    // days until 25 dec / how long until christmas / weeks until ...
    if ((m = /^(?:how (?:many )?(days|weeks|long) |(days|weeks|business days|working days) )?(?:until|till|til|to|before) (.+)$/.exec(s)) && (m[1] || m[2] || /^(?:until|till|til) /.test(s))) {
      var t3 = readDate(m[3], today), name = '';
      // A named countdown: "days until japan trip 14 mar", "countdown mum's birthday on 3 may".
      if (t3 === null) {
        var w = m[3].split(' ');
        for (var k = 1; k < w.length && t3 === null; k++) {
          var at = readDate(w.slice(k).join(' '), today);
          if (at !== null) { t3 = at; name = w.slice(0, k).join(' ').replace(/ (?:on|is|-|:)$|:$/, ''); }
        }
      }
      if (t3 === null) return null;
      var days = Math.round((t3 - base) / DAY);
      var label = name ? name.charAt(0).toUpperCase() + name.slice(1) : '';
      var lines = [dayLabel(t3) + ' · ' + businessDays(base, t3) + ' business days (Mon to Fri)'];
      return { tool: 'dates', score: 0.9, main: spanWords(days).replace(/ \(.*/, ''), sub: (days >= 0 ? 'until ' : 'since ') + (label ? label + ', ' : '') + dayLabel(t3), lines: [spanWords(days)].concat(lines), copy: Math.abs(days) + ' days' + (label ? ' until ' + label : ''), countdown: label };
    }
    // days between 1 jan and 25 dec / from 1 jan to 25 dec
    if ((m = /^(?:(?:days|weeks|business days|working days|time) )?(?:between|from) (.+?) (?:and|to|until|-) (.+)$/.exec(s))) {
      var a = readDate(m[1], today, true), b = readDate(m[2], today, true);
      if (a !== null && b !== null) {
        var d2 = Math.round((b - a) / DAY);
        return { tool: 'dates', score: 0.9, main: spanWords(d2).replace(/ \(.*/, ''), sub: dayLabel(a) + ' to ' + dayLabel(b), lines: [spanWords(d2), businessDays(a, b) + ' business days (Mon to Fri)'], copy: Math.abs(d2) + ' days' };
      }
      // from 9:15 to 17:40
      var x = hmToMin(m[1]), y = hmToMin(m[2]);
      if (x !== null && y !== null) { var diff = (y - x + 1440) % 1440; return { tool: 'dates', score: 0.9, main: hmWords(diff), sub: m[1] + ' to ' + m[2], lines: [num(diff / 60, 2) + ' hours'], copy: hmWords(diff) }; }
    }
    // 14:10 to 17:45 / 9am - 5:30pm
    if ((m = /^(.+?)\s*(?: to |-|–| until )\s*(.+)$/.exec(s))) {
      var x2 = hmToMin(m[1]), y2 = hmToMin(m[2]);
      if (x2 !== null && y2 !== null) { var df = (y2 - x2 + 1440) % 1440; return { tool: 'dates', score: 0.85, main: hmWords(df), sub: m[1] + ' to ' + m[2], lines: [num(df / 60, 2) + ' hours (decimal)'], copy: hmWords(df) }; }
    }
    // 3h20m + 45m, 2:30 + 1:45, 7.5 hours in minutes
    if (/[+]/.test(s)) {
      var parts = s.split(/\s*\+\s*/), sum = 0, ok = true;
      parts.forEach(function (p) { var v = durMin(p); if (v === null) ok = false; else sum += v; });
      if (ok && parts.length > 1) return { tool: 'dates', score: 0.85, main: hmWords(sum), sub: parts.join(' + '), lines: [num(sum / 60, 2) + ' hours (decimal) · ' + num(sum) + ' min'], copy: hmWords(sum) };
    }
    // what day is 25 dec / day of week 1 jan 2027
    if ((m = whatDay ? [s, s] : /^(?:day (?:of (?:the )?week )?(?:for |is |on )?)(.+)$/.exec(s))) {
      var t4 = readDate(m[1], today);
      if (t4 !== null) return { tool: 'dates', score: 0.85, main: WDL[new Date(t4).getUTCDay()], sub: dayLabel(t4), lines: [], copy: WDL[new Date(t4).getUTCDay()] };
    }
    // today's date
    if (/^(?:today|date|today's date|todays date|the date)$/.test(s)) return { tool: 'dates', score: 0.8, main: dayLabel(base), sub: 'Today', lines: [], copy: dayLabel(base) };
    return null;
  }

  return { units: units, calc: calc, tip: tip, gst: gst, dates: dates, evaluate: evaluate, readDate: readDate, num: num, TAX: TAX };
});
