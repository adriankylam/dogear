// Saved filters for tasks: a small query language, read on the device (every task is there).
//   today | tomorrow | yesterday | overdue | no date | no time | recurring | subtask
//   p1 .. p4 | no priority | @label (* = anything) | no labels | #Collection | ##Collection (and the
//   ones inside it) | /Section | deadline | no deadline | next 7 days | 3 days
//   due before: fri | due after: today | date: 24 dec | deadline before: next week
//   search: invoice | assigned to: me | assigned to: others | unassigned | all
// Combine with & (and), | (or), ! (not) and brackets. A comma makes separate lists:
//   "today | overdue, @waiting" shows two lists.
import { readDate, addDays, today as todayStr } from './quickadd.js';

export class FilterError extends Error {}

// Splits on commas outside brackets.
export function splitLists(query) {
  const out = [];
  let depth = 0;
  let cur = '';
  for (const ch of String(query)) {
    if (ch === '(') depth++;
    if (ch === ')') depth = Math.max(0, depth - 1);
    if (ch === ',' && depth === 0) { out.push(cur.trim()); cur = ''; continue; }
    cur += ch;
  }
  out.push(cur.trim());
  return out.filter(Boolean);
}

function tokenize(src) {
  const toks = [];
  let i = 0;
  while (i < src.length) {
    const c = src[i];
    if (/\s/.test(c)) { i++; continue; }
    if ('&|!()'.includes(c)) { toks.push(c); i++; continue; }
    let j = i;
    while (j < src.length && !'&|!()'.includes(src[j])) j++;
    // "!" inside a term (none in the language) ends it, so "p1&!@x" reads as expected.
    toks.push(src.slice(i, j).trim());
    i = j;
  }
  return toks.filter((t) => t !== '');
}

// Returns a function (task, ctx) => boolean. Throws FilterError with a readable message.
export function compile(query, now = todayStr()) {
  const toks = tokenize(query);
  let k = 0;
  const peek = () => toks[k];
  const next = () => toks[k++];
  const expr = () => {
    let left = and();
    while (peek() === '|') { next(); const a = left; const b = and(); left = (t, c) => a(t, c) || b(t, c); }
    return left;
  };
  const and = () => {
    let left = not();
    while (peek() === '&') { next(); const a = left; const b = not(); left = (t, c) => a(t, c) && b(t, c); }
    return left;
  };
  const not = () => {
    if (peek() === '!') { next(); const a = not(); return (t, c) => !a(t, c); }
    return atom();
  };
  const atom = () => {
    const t = next();
    if (t == null) throw new FilterError('The filter ends too soon');
    if (t === '(') {
      const e = expr();
      if (next() !== ')') throw new FilterError('A bracket is not closed');
      return e;
    }
    if (t === ')' || t === '&' || t === '|') throw new FilterError(`"${t}" is in the wrong place`);
    return term(t, now);
  };
  if (!toks.length) throw new FilterError('The filter is empty');
  const fn = expr();
  if (k < toks.length) throw new FilterError(`"${toks[k]}" is in the wrong place`);
  return fn;
}

const wild = (pat) => new RegExp(`^${pat.replace(/[.+?^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*')}$`, 'i');

function dateArg(text, now) {
  const d = readDate(text.trim().toLowerCase(), now);
  if (!d) throw new FilterError(`"${text.trim()}" is not a date Dogear understands`);
  return d;
}

function term(raw, now) {
  const t = raw.toLowerCase().replace(/\s+/g, ' ');
  const when = (x) => x.due;
  switch (t) {
    case 'all': return () => true;
    case 'today': return (x) => x.due === now;
    case 'tomorrow': return (x) => x.due === addDays(now, 1);
    case 'yesterday': return (x) => x.due === addDays(now, -1);
    case 'overdue': return (x) => (x.due && x.due < now) || (x.deadline && x.deadline < now);
    case 'no date': return (x) => !x.due;
    case 'no time': return (x) => !x.time;
    case 'recurring': return (x) => !!x.repeat;
    case 'subtask': return (x) => !!x.parent_id;
    case 'no priority': return (x) => x.priority === 4;
    case 'no labels': return (x) => !(x.labels || []).length;
    case 'deadline': return (x) => !!x.deadline;
    case 'no deadline': return (x) => !x.deadline;
    case 'unassigned': return (x) => !x.assignee;
    case 'assigned': return (x) => !!x.assignee;
    case 'assigned to: me': case 'assigned to me': return (x, c) => x.assignee === c.me;
    case 'assigned to: others': case 'assigned to others': return (x, c) => !!x.assignee && x.assignee !== c.me;
    default: break;
  }
  let m = /^p([1-4])$/.exec(t);
  if (m) return (x) => x.priority === Number(m[1]);
  m = /^(?:next )?(\d{1,3}) days?$/.exec(t);
  if (m) { const end = addDays(now, Number(m[1]) - 1); return (x) => !!when(x) && when(x) >= now && when(x) <= end; }
  m = /^(due before|due after|date|deadline before|deadline after): ?(.+)$/.exec(t);
  if (m) {
    const d = dateArg(m[2], now);
    const f = {
      'due before': (x) => !!x.due && x.due < d,
      'due after': (x) => !!x.due && x.due > d,
      date: (x) => x.due === d,
      'deadline before': (x) => !!x.deadline && x.deadline < d,
      'deadline after': (x) => !!x.deadline && x.deadline > d,
    }[m[1]];
    return f;
  }
  m = /^search: ?(.+)$/.exec(t);
  if (m) { const s = m[1].trim(); return (x) => `${x.title}\n${x.notes || ''}`.toLowerCase().includes(s); }
  if (raw.startsWith('@')) { const re = wild(raw.slice(1).trim()); return (x) => (x.labels || []).some((l) => re.test(l)); }
  if (raw.startsWith('##')) {
    const re = wild(raw.slice(2).trim());
    return (x, c) => (x.path || []).some((id) => { const p = c.projects.get(id); return p && re.test(p.name); });
  }
  if (raw.startsWith('#')) {
    const name = raw.slice(1).trim();
    if (/^inbox$/i.test(name)) return (x) => !x.project_id;
    const re = wild(name);
    return (x, c) => { const p = x.project_id && c.projects.get(x.project_id); return !!p && re.test(p.name); };
  }
  if (raw.startsWith('/')) {
    const re = wild(raw.slice(1).trim());
    return (x, c) => { const s = x.section_id && c.sections.get(x.section_id); return !!s && re.test(s.name); };
  }
  throw new FilterError(`Dogear doesn't know "${raw.trim()}"`);
}

// The lists a saved filter shows: [{ title, test }] (one per comma part).
export function filterLists(query, now = todayStr()) {
  return splitLists(query).map((q) => ({ title: q, test: compile(q, now) }));
}
