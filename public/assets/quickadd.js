// Dates and quick add for tasks. "Buy milk tomorrow 5pm #Home @shops p1 every week" becomes
// { title: 'Buy milk', due: '2026-12-12', time: '17:00', project: 'Home', labels: ['shops'],
//   priority: 1, repeat: 'every week' }. Dates are local days (YYYY-MM-DD); 24/12 is day/month.

const DAYS = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'];
const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
const DAY_RE = '(sun|mon|tue|tues|wed|thu|thur|thurs|fri|sat)(?:day|nesday|rsday|urday|sday)?';
const MONTH_RE = '(jan|feb|mar|apr|may|jun|jul|aug|sep|sept|oct|nov|dec)[a-z]*';

export const pad = (n) => String(n).padStart(2, '0');
export function dayStr(d) { return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`; }
export function parseDay(s) { const [y, m, d] = s.split('-').map(Number); return new Date(y, m - 1, d); }
export function addDays(s, n) { const d = parseDay(s); d.setDate(d.getDate() + n); return dayStr(d); }
export function addMonths(s, n) {
  const d = parseDay(s);
  const want = d.getDate();
  d.setDate(1);
  d.setMonth(d.getMonth() + n);
  const last = new Date(d.getFullYear(), d.getMonth() + 1, 0).getDate();
  d.setDate(Math.min(want, last));
  return dayStr(d);
}
export const today = () => dayStr(new Date());
const dow = (s) => parseDay(s).getDay();
const dayIndex = (name) => DAYS.indexOf(name.slice(0, 3).toLowerCase());

// The next day on or after `from` that is one of `days` (0 = Sunday).
function nextOf(from, days, strict = false) {
  let d = strict ? addDays(from, 1) : from;
  for (let i = 0; i < 8; i++, d = addDays(d, 1)) if (days.includes(dow(d))) return d;
  return from;
}

// Reads a repeat phrase into the stored form ("every 2 weeks", "every mon,thu", "every weekday").
function readRepeat(m) {
  const other = !!m[1];
  let what = m[2].toLowerCase().replace(/\s+/g, ' ').trim();
  let n = other ? 2 : 1;
  const num = /^(\d{1,3}) (day|week|month|year)s?$/.exec(what);
  if (num) { n = Number(num[1]); what = num[2]; }
  if (/^(day|week|month|year)s?$/.test(what)) {
    const unit = what.replace(/s$/, '');
    return n === 1 ? `every ${unit}` : `every ${n} ${unit}s`;
  }
  if (what === 'weekday') return 'every weekday';
  if (what === 'weekend') return 'every sat,sun';
  const days = what.split(/\s*(?:,|and|&)\s*|\s+/).map(dayIndex).filter((i) => i >= 0);
  if (days.length) return `every ${[...new Set(days)].sort((a, b) => ((a + 6) % 7) - ((b + 6) % 7)).map((i) => DAYS[i]).join(',')}`;
  return null;
}

// The first date a repeat lands on, from today.
export function firstDue(repeat, from = today()) {
  if (repeat === 'every weekday') return nextOf(from, [1, 2, 3, 4, 5]);
  const days = /^every ((?:mon|tue|wed|thu|fri|sat|sun),?)+$/.test(repeat) ? repeat.slice(6).split(',').map(dayIndex) : null;
  return days ? nextOf(from, days) : from;
}

// The date after `due` for a repeating task, moved past today if it was overdue.
export function nextDue(due, repeat, now = today()) {
  const step = (d) => {
    if (repeat === 'every weekday') return nextOf(d, [1, 2, 3, 4, 5], true);
    if (/^every ((?:mon|tue|wed|thu|fri|sat|sun),?)+$/.test(repeat)) return nextOf(d, repeat.slice(6).split(',').map(dayIndex), true);
    const m = /^every (?:(\d+) )?(day|week|month|year)s?$/.exec(repeat);
    if (!m) return null;
    const n = Number(m[1] || 1);
    if (m[2] === 'day') return addDays(d, n);
    if (m[2] === 'week') return addDays(d, 7 * n);
    if (m[2] === 'month') return addMonths(d, n);
    return addMonths(d, 12 * n);
  };
  let d = step(due);
  for (let i = 0; d && d <= now && i < 1000; i++) d = step(d);
  return d;
}

// A date from a phrase, or null.
export function readDate(text, now) {
  const t = text.toLowerCase();
  if (/^(today|tod|tonight)$/.test(t)) return now;
  if (/^(tomorrow|tmr|tmrw|tom)$/.test(t)) return addDays(now, 1);
  if (t === 'next week') return nextOf(addDays(now, 1), [1]);
  if (t === 'this weekend' || t === 'weekend') return nextOf(now, [6]);
  if (t === 'next month') { const d = parseDay(addMonths(now, 1)); d.setDate(1); return dayStr(d); }
  let m = /^in (\d{1,3}) (day|week|month|year)s?$/.exec(t);
  if (m) {
    const n = Number(m[1]);
    return m[2] === 'day' ? addDays(now, n) : m[2] === 'week' ? addDays(now, 7 * n) : addMonths(now, m[2] === 'month' ? n : 12 * n);
  }
  m = new RegExp(`^(?:(next|this|on) )?${DAY_RE}$`).exec(t);
  if (m) {
    const i = dayIndex(m[2]);
    const d = nextOf(now, [i], true); // "monday" said on a Monday means next Monday
    return m[1] === 'next' && d < addDays(now, 7 - ((dow(now) + 6) % 7)) ? addDays(d, 7) : d;
  }
  if (/^\d{4}-\d{2}-\d{2}$/.test(t)) return t;
  const year = (mo, da) => {
    const y = parseDay(now).getFullYear();
    let d = `${y}-${pad(mo)}-${pad(da)}`;
    if (d < now) d = `${y + 1}-${pad(mo)}-${pad(da)}`;
    return d;
  };
  m = new RegExp(`^(\\d{1,2})(?:st|nd|rd|th)? ${MONTH_RE}$`).exec(t);
  if (m) return year(MONTHS.indexOf(m[2].slice(0, 3)) + 1, Number(m[1]));
  m = new RegExp(`^${MONTH_RE} (\\d{1,2})(?:st|nd|rd|th)?$`).exec(t);
  if (m) return year(MONTHS.indexOf(m[1].slice(0, 3)) + 1, Number(m[2]));
  m = /^(\d{1,2})\/(\d{1,2})(?:\/(\d{2,4}))?$/.exec(t);
  if (m) {
    const da = Number(m[1]); const mo = Number(m[2]);
    if (mo < 1 || mo > 12 || da < 1 || da > 31) return null;
    if (m[3]) return `${m[3].length === 2 ? `20${m[3]}` : m[3]}-${pad(mo)}-${pad(da)}`;
    return year(mo, da);
  }
  return null;
}

function readTime(text) {
  const t = text.toLowerCase().replace(/^at /, '');
  let m = /^(\d{1,2})(?::(\d{2}))?\s?(am|pm)$/.exec(t);
  if (m) {
    let h = Number(m[1]) % 12;
    if (m[3] === 'pm') h += 12;
    const mi = Number(m[2] || 0);
    if (h > 23 || mi > 59) return null;
    return `${pad(h)}:${pad(mi)}`;
  }
  m = /^([01]?\d|2[0-3]):([0-5]\d)$/.exec(t);
  if (m) return `${pad(Number(m[1]))}:${m[2]}`;
  if (t === 'noon') return '12:00';
  if (t === 'midnight') return '00:00';
  return null;
}

// Phrases tried longest first, so "next monday" wins over "monday".
const DATE_PHRASES = [
  'in \\d{1,3} (?:day|week|month|year)s?', `(?:next|this|on) ${DAY_RE}`, 'next week', 'next month', 'this weekend',
  `\\d{1,2}(?:st|nd|rd|th)? ${MONTH_RE}`, `${MONTH_RE} \\d{1,2}(?:st|nd|rd|th)?`,
  '\\d{4}-\\d{2}-\\d{2}', '\\d{1,2}/\\d{1,2}(?:/\\d{2,4})?', 'today|tod|tonight|tomorrow|tmrw|tmr', DAY_RE,
];
const TIME_PHRASE = '(?:at )?(?:\\d{1,2}(?::\\d{2})?\\s?(?:am|pm)|(?:[01]?\\d|2[0-3]):[0-5]\\d|noon|midnight)';
const REPEAT_RE = new RegExp(`\\bevery (other )?((?:\\d{1,3} )?(?:day|week|month|year)s?|weekday|weekend|${DAY_RE}(?:\\s*(?:,|and|&)\\s*${DAY_RE})*)\\b`, 'i');

export function parseQuick(input, { projects = [], now = today() } = {}) {
  let text = ` ${input} `;
  const out = { title: '', due: null, time: null, repeat: null, priority: 4, labels: [], project: null, found: [], deadline: null, duration: null, reminders: null, section: null, person: null };
  const take = (re, fn) => {
    const m = re.exec(text);
    if (!m) return false;
    if (fn(m) === false) return false;
    out.found.push(m[0].trim());
    text = text.slice(0, m.index) + ' ' + text.slice(m.index + m[0].length);
    return true;
  };
  take(/\s[pP]([1-4])(?=\s)/, (m) => { out.priority = Number(m[1]); });
  // {Friday} = deadline, "for 45 min" = how long, !30m = remind 30 minutes before (!0 = at the time),
  // /Next = into the section called Next.
  take(/\s\{([^{}]{1,40})\}(?=\s)/, (m) => { const d = readDate(m[1].trim(), now); if (!d) return false; out.deadline = d; });
  take(/\sfor (\d{1,3}) ?(m|min|mins|minutes?|h|hr|hrs|hours?)(?=\s)/i, (m) => {
    const n = Number(m[1]) * (/^h/i.test(m[2]) ? 60 : 1);
    if (!n || n > 1440) return false;
    out.duration = n;
  });
  while (take(/\s!(\d{1,3})(m|min|h|d)?(?=\s)/i, (m) => {
    const n = Number(m[1]) * ({ h: 60, d: 1440 }[(m[2] || 'm').toLowerCase()] || 1);
    if (n > 40320) return false;
    out.reminders = [...new Set([...(out.reminders || []), n])].sort((a, b) => a - b);
  }));
  take(/\s\/([\p{L}\p{N}_-]+)(?=\s)/u, (m) => { out.section = m[1].replace(/_/g, ' '); });
  // +Sam = give it to Sam (in a shared space).
  take(/\s\+([\p{L}\p{N}._-]+)(?=\s)/u, (m) => { out.person = m[1]; });
  while (take(/\s@([\p{L}\p{N}_-]+)(?=\s)/u, (m) => { out.labels.push(m[1]); }));
  take(/\s#([\p{L}\p{N}_-]+)(?=\s)/u, (m) => {
    const want = m[1].replace(/_/g, ' ').toLowerCase();
    const hit = projects.find((p) => p.name.toLowerCase() === want) || projects.find((p) => p.name.toLowerCase().replace(/\s+/g, '') === want.replace(/\s+/g, ''));
    out.project = hit ? hit.id : { name: m[1].replace(/_/g, ' ') }; // a new project
  });
  take(REPEAT_RE, (m) => { const r = readRepeat(m); if (!r) return false; out.repeat = r; });
  for (const p of DATE_PHRASES) {
    if (take(new RegExp(`(?:^|\\s)(?:on |by |due )?(${p})(?=\\s)`, 'i'), (m) => { const d = readDate(m[1], now); if (!d) return false; out.due = d; })) break;
  }
  take(new RegExp(`(?:^|\\s)(${TIME_PHRASE})(?=\\s)`, 'i'), (m) => { const t = readTime(m[1]); if (!t) return false; out.time = t; });
  if (out.repeat && !out.due) out.due = firstDue(out.repeat, now);
  if (out.time && !out.due) out.due = now;
  out.title = text.replace(/\s+/g, ' ').trim();
  return out;
}

// "Today", "Tomorrow", "Fri", "Mon 22 Dec", "3 Jan 2027".
export function dueLabel(due, now = today()) {
  if (!due) return '';
  if (due === now) return 'Today';
  if (due === addDays(now, 1)) return 'Tomorrow';
  if (due === addDays(now, -1)) return 'Yesterday';
  const d = parseDay(due);
  const sameYear = d.getFullYear() === parseDay(now).getFullYear();
  if (due > now && due < addDays(now, 7)) return d.toLocaleDateString(undefined, { weekday: 'long' });
  return d.toLocaleDateString(undefined, { weekday: 'short', day: 'numeric', month: 'short', ...(sameYear ? {} : { year: 'numeric' }) });
}

export function timeLabel(time) {
  if (!time) return '';
  const [h, m] = time.split(':').map(Number);
  return new Date(2000, 0, 1, h, m).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' });
}

export function repeatLabel(repeat) {
  if (!repeat) return '';
  const names = { mon: 'Mon', tue: 'Tue', wed: 'Wed', thu: 'Thu', fri: 'Fri', sat: 'Sat', sun: 'Sun' };
  if (/^every ((?:mon|tue|wed|thu|fri|sat|sun),?)+$/.test(repeat)) return `Every ${repeat.slice(6).split(',').map((d) => names[d]).join(', ')}`;
  return repeat.charAt(0).toUpperCase() + repeat.slice(1);
}
