/* Pointer currency tool with no DOM: reads "100 usd to aud", "€50 in aud", "50 eur",
   "aud jpy", "1.5k yen" and converts with the cached daily reference rates in ctx.rates
   ({ base, date, fetched, rates, sources } from /api/rates).
   Loaded by the page as window.PointerMoney and by the unit tests through require(). */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.PointerMoney = factory();
})(this, function () {
  'use strict';

  // code: [name, symbol, decimals, words people type]
  var CUR = {
    AUD: ['Australian dollar', 'A$', 2, 'aussie dollar|aussie dollars|australian dollar|australian dollars|a$|au$'],
    USD: ['US dollar', 'US$', 2, 'us dollar|us dollars|usd|us$|american dollar|american dollars|greenback|greenbacks'],
    EUR: ['Euro', '€', 2, 'euro|euros|€'],
    GBP: ['British pound', '£', 2, 'pound|pounds|quid|sterling|pound sterling|£|gbp'],
    JPY: ['Japanese yen', '¥', 0, 'yen|¥|jp¥'],
    NZD: ['New Zealand dollar', 'NZ$', 2, 'nz dollar|nz dollars|kiwi dollar|kiwi dollars|nz$'],
    CAD: ['Canadian dollar', 'C$', 2, 'canadian dollar|canadian dollars|c$|ca$'],
    CHF: ['Swiss franc', 'CHF', 2, 'swiss franc|swiss francs|franc|francs'],
    CNY: ['Chinese yuan', 'CN¥', 2, 'yuan|rmb|renminbi|cn¥'],
    HKD: ['Hong Kong dollar', 'HK$', 2, 'hong kong dollar|hong kong dollars|hk dollar|hk dollars|hk$'],
    SGD: ['Singapore dollar', 'S$', 2, 'singapore dollar|singapore dollars|sing dollar|sg$|s$'],
    INR: ['Indian rupee', '₹', 2, 'rupee|rupees|indian rupee|indian rupees|₹'],
    KRW: ['South Korean won', '₩', 0, 'won|korean won|₩'],
    THB: ['Thai baht', '฿', 2, 'baht|฿'],
    MYR: ['Malaysian ringgit', 'RM', 2, 'ringgit|rm'],
    IDR: ['Indonesian rupiah', 'Rp', 0, 'rupiah|rp'],
    PHP: ['Philippine peso', '₱', 2, 'philippine peso|philippine pesos|₱'],
    VND: ['Vietnamese dong', '₫', 0, 'dong|₫'],
    TWD: ['New Taiwan dollar', 'NT$', 0, 'taiwan dollar|taiwan dollars|nt$|ntd'],
    MXN: ['Mexican peso', 'MX$', 2, 'peso|pesos|mexican peso|mexican pesos|mx$'],
    BRL: ['Brazilian real', 'R$', 2, 'real|reais|brazilian real|r$'],
    ZAR: ['South African rand', 'R', 2, 'rand'],
    AED: ['UAE dirham', 'AED', 2, 'dirham|dirhams'],
    SAR: ['Saudi riyal', 'SAR', 2, 'riyal|riyals'],
    TRY: ['Turkish lira', '₺', 2, 'lira|turkish lira|₺'],
    SEK: ['Swedish krona', 'kr', 2, 'swedish krona|swedish kronor'],
    NOK: ['Norwegian krone', 'kr', 2, 'norwegian krone|norwegian kroner'],
    DKK: ['Danish krone', 'kr', 2, 'danish krone|danish kroner'],
    PLN: ['Polish zloty', 'zł', 2, 'zloty|zł'],
    CZK: ['Czech koruna', 'Kč', 2, 'koruna|kč'],
    HUF: ['Hungarian forint', 'Ft', 0, 'forint'],
    ILS: ['Israeli shekel', '₪', 2, 'shekel|shekels|₪'],
    ISK: ['Icelandic krona', 'kr', 0, 'icelandic krona'],
    RON: ['Romanian leu', 'lei', 2, 'leu|lei'],
    BGN: ['Bulgarian lev', 'лв', 2, 'lev'],
    FJD: ['Fijian dollar', 'FJ$', 2, 'fiji dollar|fiji dollars|fijian dollar'],
    PKR: ['Pakistani rupee', '₨', 0, 'pakistani rupee|pakistani rupees'],
    LKR: ['Sri Lankan rupee', 'Rs', 0, 'sri lankan rupee|sri lankan rupees'],
    EGP: ['Egyptian pound', 'E£', 2, 'egyptian pound|egyptian pounds'],
    QAR: ['Qatari riyal', 'QR', 2, 'qatari riyal'],
    KWD: ['Kuwaiti dinar', 'KD', 3, 'kuwaiti dinar'],
    ARS: ['Argentine peso', 'AR$', 2, 'argentine peso|argentine pesos'],
    CLP: ['Chilean peso', 'CLP$', 0, 'chilean peso|chilean pesos'],
    COP: ['Colombian peso', 'COL$', 0, 'colombian peso|colombian pesos'],
    PEN: ['Peruvian sol', 'S/', 2, 'sol|soles'],
    RUB: ['Russian ruble', '₽', 2, 'ruble|rubles|rouble|roubles|₽'],
    UAH: ['Ukrainian hryvnia', '₴', 2, 'hryvnia|₴'],
    KES: ['Kenyan shilling', 'KSh', 2, 'kenyan shilling|kenyan shillings'],
    NGN: ['Nigerian naira', '₦', 2, 'naira|₦'],
    XPF: ['CFP franc', 'XPF', 0, 'cfp franc|cfp francs'],
    PGK: ['Papua New Guinean kina', 'K', 2, 'kina'],
    MOP: ['Macanese pataca', 'MOP$', 2, 'pataca']
  };
  var WORDS = Object.create(null);
  Object.keys(CUR).forEach(function (code) {
    WORDS[code.toLowerCase()] = code;
    CUR[code][3].split('|').forEach(function (w) { if (!WORDS[w]) WORDS[w] = code; });
  });
  var DOLLAR_HOMES = { AUD: 1, USD: 1, NZD: 1, CAD: 1, SGD: 1, HKD: 1, TWD: 1, FJD: 1 };

  // A currency for a typed word: "usd", "euros", "£". "$", "dollars" and "bucks"
  // mean the home currency when it is a dollar, otherwise US dollars.
  function currency(word, home, codes) {
    var w = String(word || '').toLowerCase().trim();
    if (!w) return null;
    if (w === '$' || w === 'dollar' || w === 'dollars' || w === 'bucks' || w === 'buck') return DOLLAR_HOMES[home] ? home : 'USD';
    if (WORDS[w]) return WORDS[w];
    if (/^[a-z]{3}$/.test(w) && codes && codes[w.toUpperCase()]) return w.toUpperCase();
    return null;
  }

  // "1,234.5", "1.5k", "2m", "10 000"
  function amount(s) {
    var m = /^(\d{1,3}(?:[, ]\d{3})+|\d+)(\.\d+)?\s*(k|m|bn|b)?$/i.exec(String(s).trim());
    if (!m) { m = /^(\.\d+)()\s*(k|m|bn|b)?$/i.exec(String(s).trim()); if (!m) return null; }
    var n = parseFloat((m[1] || '0').replace(/[, ]/g, '') + (m[2] || ''));
    var mult = { k: 1e3, m: 1e6, b: 1e9, bn: 1e9 }[(m[3] || '').toLowerCase()] || 1;
    return n * mult;
  }

  function convert(n, from, to, rates) {
    var r = rates.rates;
    if (!r[from] || !r[to]) return null;
    return n / r[from] * r[to];
  }

  function decimals(code) { return CUR[code] ? CUR[code][2] : 2; }
  function money(n, code, d) {
    if (d === undefined) d = decimals(code) === 0 && Math.abs(n) < 10 ? 2 : decimals(code);
    if (Math.abs(n) > 0 && Math.abs(n) < 0.01) d = 4;
    return n.toLocaleString('en-AU', { minimumFractionDigits: d, maximumFractionDigits: d }) + ' ' + code;
  }
  function rate(n) {
    var d = n >= 100 ? 2 : n >= 10 ? 3 : n >= 0.01 ? 4 : 6;
    return n.toLocaleString('en-AU', { minimumFractionDigits: d, maximumFractionDigits: d });
  }
  function nameOf(code) { return CUR[code] ? CUR[code][0] : code; }

  var MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  function dateLabel(iso) { var p = String(iso || '').split('-'); return p.length === 3 ? +p[2] + ' ' + MON[+p[1] - 1] + (+p[0] !== new Date().getFullYear() ? ' ' + p[0] : '') : 'unknown date'; }
  // "ECB reference rates of 10 Dec" plus a warning when they are old.
  function sourceLine(rates, codes, now) {
    var era = codes.some(function (c) { return rates.sources && rates.sources[c] === 'era'; });
    var line = (era ? 'Daily rates' : 'ECB reference rates') + ' of ' + dateLabel(rates.date);
    var ageDays = (now - Date.parse(rates.date + 'T16:00:00Z')) / 864e5;
    if (ageDays > 4) line += ' · old: rates refresh when you are online';
    return line;
  }

  // ---------- Reading queries ----------
  // One side: optional symbol, amount, currency word ("$100", "100 usd", "usd 100", "€50", "1.5k yen").
  var SYM = '(us\\$|a\\$|au\\$|nz\\$|c\\$|ca\\$|hk\\$|s\\$|sg\\$|nt\\$|r\\$|mx\\$|\\$|€|£|¥|₹|₩|฿|₱|₫|₺|₪|₽|₴|₦)';
  var SIDE_RE = new RegExp('^' + SYM + '?\\s*([\\d.,]+(?:\\s?(?:k|m|bn|b)\\b)?)?\\s*([a-z$€£¥₹₩฿₱₫₺₪₽₴₦ ]*?)$', 'i');

  function readSide(s, home, codes) {
    s = s.trim();
    var m = SIDE_RE.exec(s);
    var word, num = null;
    if (m && (m[1] || m[2] || m[3])) {
      num = m[2] ? amount(m[2]) : null;
      if (m[2] && num === null) return null;
      word = (m[3] || '').trim();
      var sym = m[1] ? currency(m[1], home, codes) : null;
      var cur = word ? currency(word, home, codes) : null;
      if (word && !cur) return null;
      if (sym && cur && sym !== cur && m[1] !== '$') return null;
      var code = cur || sym;
      if (!code) return num === null ? null : { n: num, code: null };
      return { n: num, code: code, explicit: !!cur || (m[1] && m[1] !== '$') };
    }
    // "usd 100"
    var m2 = /^([a-z]{3})\s+([\d.,]+\s?(?:k|m|bn|b)?)$/i.exec(s);
    if (m2) { var c2 = currency(m2[1], home, codes); var n2 = amount(m2[2]); if (c2 && n2 !== null) return { n: n2, code: c2, explicit: true }; }
    return null;
  }

  // ctx: { rates, currency (home code), currencies (saved codes), now }
  function answer(q, ctx) {
    var rates = ctx.rates;
    var home = ctx.currency || 'AUD';
    var s = String(q).toLowerCase().replace(/→|->|=>/g, ' to ').replace(/\s+/g, ' ').trim()
      .replace(/^(?:convert|how much is|what is|what's)\s+/, '').replace(/\?$/, '').trim();
    if (!s) return null;
    var codes = rates ? rates.rates : CUR;
    var from, to, pairOnly = false;
    var m = /^(.+?)\s+(?:to|in|into|as|=|vs)\s+(.+)$/.exec(s);
    if (m) {
      from = readSide(m[1], home, codes);
      to = readSide(m[2], home, codes);
      if (!from || !to || !from.code || !to.code || to.n !== null) return null;
    } else {
      from = readSide(s, home, codes);
      if (!from) {
        // "aud jpy", "usd/aud": the rate
        var p = /^([a-z]{3})\s*[ /]\s*([a-z]{3})$/.exec(s);
        if (!p) return null;
        var a = currency(p[1], home, codes), b = currency(p[2], home, codes);
        if (!a || !b) return null;
        from = { n: 1, code: a, explicit: true }; to = { code: b }; pairOnly = true;
      } else {
        if (!from.code) return null;
        if (from.n === null && !from.explicit) return null;
        to = { code: from.code === home ? (ctx.currencies && ctx.currencies[0]) || 'USD' : home };
      }
    }
    if (from.n === null) { from.n = 1; pairOnly = true; }
    var score = 0.6 + (m ? 0.25 : 0) + (from.explicit ? 0.1 : 0);
    if (!rates) {
      return { tool: 'currency', score: score, main: 'Rates need a connection', sub: 'Open Pointer online once to download today’s exchange rates; after that they work offline.', lines: [], copy: '' };
    }
    var out = convert(from.n, from.code, to.code, rates);
    if (out === null) return { tool: 'currency', score: score - 0.2, main: 'No rate for ' + (rates.rates[from.code] ? to.code : from.code), sub: 'That currency isn’t in today’s rates.', lines: [], copy: '' };
    var one = convert(1, from.code, to.code, rates), back = convert(1, to.code, from.code, rates);
    var main = pairOnly && from.n === 1 ? rate(one) + ' ' + to.code : money(out, to.code);
    var sub = pairOnly && from.n === 1 ? '1 ' + from.code + ' (' + nameOf(from.code) + ') in ' + nameOf(to.code) : money(from.n, from.code, from.n % 1 ? undefined : 0) + ' in ' + nameOf(to.code);
    return {
      tool: 'currency', score: score,
      main: main, sub: sub,
      lines: ['1 ' + from.code + ' = ' + rate(one) + ' ' + to.code + ' · 1 ' + to.code + ' = ' + rate(back) + ' ' + from.code,
        sourceLine(rates, [from.code, to.code], ctx.now || Date.now())],
      copy: main
    };
  }

  // Rows for the currency panel: an amount of the home currency in each saved currency.
  function table(n, home, codes, rates) {
    return codes.map(function (c) {
      var v = rates ? convert(n, home, c, rates) : null;
      return { code: c, name: nameOf(c), value: v === null ? '—' : money(v, c, v >= 1000 ? 0 : undefined), rate: v === null ? '' : '1 ' + home + ' = ' + rate(convert(1, home, c, rates)) + ' ' + c };
    });
  }

  return { answer: answer, table: table, currency: currency, amount: amount, convert: convert, money: money, nameOf: nameOf, list: CUR, sourceLine: sourceLine, dateLabel: dateLabel };
});
