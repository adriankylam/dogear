// Collections as CSV (for templates, and to move lists in and out of Dogear).
// Columns: type (task or section), title, notes, priority (1-4), indent (1 = top, 2 = subtask...),
// date (YYYY-MM-DD), time (HH:MM), deadline, duration (minutes), labels (comma-separated), repeat.
export const CSV_COLUMNS = ['type', 'title', 'notes', 'priority', 'indent', 'date', 'time', 'deadline', 'duration', 'labels', 'repeat'];

const cell = (v) => {
  const s = v == null ? '' : String(v);
  return /[",\n\r]/.test(s) || /^\s|\s$/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};

// rows: [{ type: 'section', title } | { type: 'task', title, notes, priority, indent, ... }]
export function toCsv(rows) {
  const lines = [CSV_COLUMNS.join(',')];
  for (const r of rows) {
    lines.push(CSV_COLUMNS.map((c) => cell(c === 'labels' ? (r.labels || []).join(', ') : c === 'date' ? r.due : r[c])).join(','));
  }
  return `${lines.join('\r\n')}\r\n`;
}

// RFC 4180-ish: quotes, doubled quotes, newlines inside quotes, \r\n or \n.
export function parseCsvRows(text) {
  const rows = [];
  let row = [];
  let cur = '';
  let q = false;
  const src = String(text).replace(/^﻿/, '');
  for (let i = 0; i < src.length; i++) {
    const c = src[i];
    if (q) {
      if (c === '"' && src[i + 1] === '"') { cur += '"'; i++; } else if (c === '"') q = false; else cur += c;
    } else if (c === '"') q = true;
    else if (c === ',') { row.push(cur); cur = ''; }
    else if (c === '\n' || c === '\r') {
      if (c === '\r' && src[i + 1] === '\n') i++;
      row.push(cur); cur = '';
      if (row.some((x) => x !== '')) rows.push(row);
      row = [];
    } else cur += c;
  }
  row.push(cur);
  if (row.some((x) => x !== '')) rows.push(row);
  return rows;
}

const DAY = /^\d{4}-\d{2}-\d{2}$/;
const TIME = /^([01]\d|2[0-3]):[0-5]\d$/;

// Reads a CSV made by Dogear (or by hand with the same headings; a "content" column works as title).
export function fromCsv(text) {
  const rows = parseCsvRows(text);
  if (!rows.length) throw new Error('The file is empty');
  const head = rows[0].map((h) => h.trim().toLowerCase());
  const col = (name, ...alt) => [name, ...alt].map((n) => head.indexOf(n)).find((i) => i >= 0) ?? -1;
  const at = { type: col('type'), title: col('title', 'content', 'task'), notes: col('notes', 'description'), priority: col('priority'), indent: col('indent'), date: col('date', 'due'), time: col('time'), deadline: col('deadline'), duration: col('duration'), labels: col('labels'), repeat: col('repeat') };
  if (at.title < 0) throw new Error('The file needs a "title" column');
  const out = [];
  for (const r of rows.slice(1)) {
    const get = (k) => (at[k] >= 0 ? String(r[at[k]] ?? '').trim() : '');
    const title = get('title');
    if (!title) continue;
    const type = get('type').toLowerCase();
    if (type === 'section') { out.push({ type: 'section', title: title.slice(0, 120) }); continue; }
    const pr = Number(get('priority'));
    const date = get('date');
    const time = get('time');
    const deadline = get('deadline');
    const duration = Number(get('duration'));
    out.push({
      type: 'task', title: title.slice(0, 1000), notes: get('notes').slice(0, 20000),
      priority: [1, 2, 3, 4].includes(pr) ? pr : 4,
      indent: Math.max(1, Math.min(5, Number(get('indent')) || 1)),
      due: DAY.test(date) ? date : null,
      time: DAY.test(date) && TIME.test(time) ? time : null,
      deadline: DAY.test(deadline) ? deadline : null,
      duration: Number.isInteger(duration) && duration > 0 && duration <= 1440 ? duration : null,
      labels: get('labels').split(',').map((x) => x.trim().replace(/^@/, '')).filter(Boolean).slice(0, 20),
      repeat: DAY.test(date) && get('repeat') ? get('repeat').toLowerCase() : null,
    });
  }
  if (out.length > 2000) throw new Error('At most 2,000 rows at a time');
  return out;
}
