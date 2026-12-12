// Import from Vikunja: the zip from Vikunja's Settings > "Export your data" (data.json inside),
// or data.json itself. Projects become task projects (Vikunja's Inbox becomes Dogear's Inbox,
// sub-projects become "Parent › Child"), and tasks keep their title, description, comments,
// due date and time, repeat, priority, labels and done state. Ids are fixed per Vikunja id, so
// importing the same export again updates those tasks instead of making copies.
// Attachments, assignees and kanban buckets are not brought over (they're counted and reported).

import { json, error } from './lib/http.js';
import { cleanTask, cleanProject, pathOf, TASK_LIMITS } from './tasks.js';
import { HOME_TZ, validTz, localToMs } from './taskapi.js';

const MAX_ZIP = 20 * 1024 * 1024;
const MAX_JSON = 40 * 1024 * 1024;
const B62 = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz';
const pos = (prefix, i) => prefix + B62[Math.floor(i / 3844) % 62] + B62[Math.floor(i / 62) % 62] + B62[i % 62];

// Finds one file in a zip and returns its bytes (stored or deflated entries; no zip64).
export async function readZipFile(bytes, name) {
  const v = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let end = -1;
  for (let i = bytes.length - 22; i >= Math.max(0, bytes.length - 65557); i--) {
    if (v.getUint32(i, true) === 0x06054b50) { end = i; break; }
  }
  if (end < 0) throw new Error('This is not a zip file');
  const count = v.getUint16(end + 10, true);
  let p = v.getUint32(end + 16, true);
  const dec = new TextDecoder();
  for (let n = 0; n < count && p + 46 <= bytes.length; n++) {
    if (v.getUint32(p, true) !== 0x02014b50) break;
    const method = v.getUint16(p + 10, true);
    const csize = v.getUint32(p + 20, true);
    const size = v.getUint32(p + 24, true);
    const nlen = v.getUint16(p + 28, true);
    const xlen = v.getUint16(p + 30, true);
    const clen = v.getUint16(p + 32, true);
    const local = v.getUint32(p + 42, true);
    const fname = dec.decode(bytes.subarray(p + 46, p + 46 + nlen));
    p += 46 + nlen + xlen + clen;
    if (fname !== name && !fname.endsWith(`/${name}`)) continue;
    if (size > MAX_JSON) throw new Error(`${name} is too big`);
    const start = local + 30 + v.getUint16(local + 26, true) + v.getUint16(local + 28, true);
    const data = bytes.subarray(start, start + csize);
    if (method === 0) return data;
    if (method !== 8) throw new Error('The zip uses a compression Dogear can\'t read');
    const out = new Response(new Blob([data]).stream().pipeThrough(new DecompressionStream('deflate-raw')));
    return new Uint8Array(await out.arrayBuffer());
  }
  throw new Error(`There is no ${name} in this zip. Use the zip from Vikunja's "Export your data".`);
}

// HTML (Vikunja's editor) to plain text.
export function htmlText(html) {
  return String(html || '')
    .replace(/<\s*br\s*\/?>/gi, '\n')
    .replace(/<\s*li[^>]*>/gi, '\n• ')
    .replace(/<\/\s*(p|div|h[1-6]|li|ul|ol|blockquote|pre)\s*>/gi, '\n')
    .replace(/<[^>]*>/g, '')
    .replace(/&nbsp;/g, ' ').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&amp;/g, '&')
    .replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim();
}

// A Vikunja date ("2026-12-13T06:00:00Z"; the year 1 means none) as a local day and time.
export function vkDate(iso, tz) {
  if (!iso || /^0001-/.test(iso)) return { due: null, time: null };
  const ms = Date.parse(iso);
  if (!Number.isFinite(ms)) return { due: null, time: null };
  const f = new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
  const o = {};
  for (const p of f.formatToParts(new Date(ms))) o[p.type] = p.value;
  const time = `${o.hour}:${o.minute}`;
  return { due: `${o.year}-${o.month}-${o.day}`, time: time === '00:00' ? null : time };
}

// Vikunja repeats are seconds (repeat_mode 0 or 2) or "every month" (repeat_mode 1).
export function vkRepeat(after, mode) {
  if (mode === 1) return 'every month';
  const s = Number(after) || 0;
  if (s <= 0) return null;
  const days = Math.max(1, Math.round(s / 86400));
  if (days % 365 === 0) return days === 365 ? 'every year' : `every ${days / 365} years`;
  if (days % 7 === 0) return days === 7 ? 'every week' : `every ${Math.min(days / 7, 999)} weeks`;
  return days === 1 ? 'every day' : `every ${Math.min(days, 999)} days`;
}

// Vikunja 0 unset, 1 low, 2 medium, 3 high, 4 urgent, 5 do now. Dogear 1 (highest) to 4 (none).
const vkPriority = (p) => ({ 5: 1, 4: 1, 3: 2, 2: 3 })[Number(p)] || 4;

// Turns Vikunja's data.json into Dogear projects and tasks. Pure, so it can be tested.
export function fromVikunja(data, { tz = HOME_TZ, now = Date.now(), includeDone = true } = {}) {
  if (!Array.isArray(data)) throw new Error('data.json is not a Vikunja export (expected a list of projects)');
  const byId = new Map(data.filter((p) => p && p.id != null).map((p) => [p.id, p]));
  // Vikunja's default project is called Inbox; its tasks go to Dogear's Inbox, and the projects
  // inside it (or at the top) become collections at the top, under Dogear's Inbox.
  const inbox = data.find((p) => !p.parent_project_id && String(p.title).trim().toLowerCase() === 'inbox');
  const parentOf = (p) => {
    const parent = p.parent_project_id && byId.get(p.parent_project_id);
    return parent && parent !== inbox ? `vikunja-p-${parent.id}` : null;
  };
  const projects = [];
  const tasks = [];
  const skipped = { attachments: 0, assignees: 0, done: 0 };
  const sorted = [...data].sort((a, b) => (a.position || 0) - (b.position || 0));
  sorted.forEach((p, i) => {
    const pid = p === inbox ? null : `vikunja-p-${p.id}`;
    if (pid) {
      projects.push({
        id: pid, name: String(p.title || 'Untitled').trim().slice(0, 120), parent_id: parentOf(p), pos: pos('x', i), archived: !!p.is_archived,
        created_at: Date.parse(p.created) || now,
      });
    }
    const list = [...(p.tasks || [])].sort((a, b) => (a.position || a.index || 0) - (b.position || b.index || 0));
    list.forEach((t, j) => {
      if (!t || t.id == null) return;
      if (!includeDone && t.done) { skipped.done++; return; }
      skipped.attachments += (t.attachments || []).length;
      skipped.assignees += (t.assignees || []).length;
      const { due, time } = vkDate(t.due_date, tz);
      let notes = htmlText(t.description);
      for (const c of t.comments || []) {
        const text = htmlText(c.comment);
        if (text) notes += `${notes ? '\n\n' : ''}Comment${c.created ? ` (${String(c.created).slice(0, 10)})` : ''}: ${text}`;
      }
      const done = t.done ? (Date.parse(t.done_at) || Date.parse(t.updated) || now) : null;
      tasks.push({
        id: `vikunja-t-${t.id}`, project_id: pid, title: String(t.title || '').trim() || 'Untitled',
        notes, due, time: due ? time : null, repeat: due ? vkRepeat(t.repeat_after, t.repeat_mode) : null,
        priority: vkPriority(t.priority), labels: (t.labels || []).map((l) => l && l.title).filter(Boolean),
        pos: pos('V', j), done_at: done, created_at: Date.parse(t.created) || now,
        remind_at: !done && due && time ? localToMs(due, time, tz) : null,
      });
    });
  });
  return { projects, tasks, skipped };
}

function upsert(db, table, row) {
  const cols = Object.keys(row);
  const updates = cols.filter((c) => c !== 'id' && c !== 'created_at').map((c) => `${c} = excluded.${c}`).join(', ');
  return db.prepare(`INSERT INTO ${table} (${cols.join(', ')}) VALUES (${cols.map(() => '?').join(', ')})
    ON CONFLICT(id) DO UPDATE SET ${updates}`).bind(...cols.map((c) => row[c]));
}

export const vikunjaRoutes = {
  // Body: the export zip (application/zip) or data.json (application/json).
  // ?done=0 leaves finished tasks out. ?tz= sets the time zone for due dates (default Melbourne).
  'POST /api/v1/import/vikunja': async (req, env, ctx, p, url) => {
    const tz = validTz(url.searchParams.get('tz'));
    if (!tz) return error(400, 'bad_request', 'tz is not a time zone');
    const bytes = new Uint8Array(await req.arrayBuffer());
    if (!bytes.length) return error(400, 'bad_request', 'Send the zip from Vikunja\'s "Export your data"');
    if (bytes.length > MAX_ZIP) return error(413, 'too_big', 'The export is bigger than 20 MB. Send just data.json from inside it.');
    let data;
    try {
      const isZip = bytes[0] === 0x50 && bytes[1] === 0x4b;
      const text = new TextDecoder().decode(isZip ? await readZipFile(bytes, 'data.json') : bytes);
      data = JSON.parse(text);
    } catch (err) {
      return error(400, 'bad_request', err instanceof SyntaxError ? 'data.json could not be read' : err.message);
    }
    let mapped;
    try { mapped = fromVikunja(data, { tz, includeDone: url.searchParams.get('done') !== '0' }); } catch (err) { return error(400, 'bad_request', err.message); }

    const db = env.DB;
    const t = Date.now();
    const rows = [];
    for (const x of mapped.projects) {
      const { row, err } = cleanProject(x, t);
      if (err) return error(400, 'bad_request', `Project "${x.name}": ${err}`);
      row.created_at = Math.min(x.created_at, t);
      rows.push(['projects', row]);
    }
    const tree = new Map(mapped.projects.map((x) => [x.id, x]));
    for (const x of mapped.tasks) {
      const { row, err } = cleanTask(x, t);
      if (err) return error(400, 'bad_request', `Task "${x.title}": ${err}`);
      row.path = row.project_id ? JSON.stringify(pathOf(tree, row.project_id)) : null;
      rows.push(['tasks', row]);
    }
    // Limits: count only what's new (a second import of the same export updates in place).
    const [tot, pcount, known, knownP] = await Promise.all([
      db.prepare('SELECT tasks FROM totals WHERE id = 1').first(),
      db.prepare('SELECT COUNT(*) AS n FROM projects').first(),
      db.prepare("SELECT COUNT(*) AS n FROM tasks WHERE id >= 'vikunja-t-' AND id < 'vikunja-t.'").first(),
      db.prepare("SELECT COUNT(*) AS n FROM projects WHERE id >= 'vikunja-p-' AND id < 'vikunja-p.'").first(),
    ]);
    if ((tot ? tot.tasks : 0) - known.n + mapped.tasks.length > TASK_LIMITS.tasks) return error(507, 'full', `This would go past ${TASK_LIMITS.tasks.toLocaleString()} tasks. Try again leaving finished tasks out.`);
    if (pcount.n - knownP.n + mapped.projects.length > TASK_LIMITS.projects) return error(507, 'full', `This would go past ${TASK_LIMITS.projects} projects`);
    const stmts = rows.map(([table, row]) => upsert(db, table, row));
    stmts.push(...mapped.tasks.concat(mapped.projects).map((x) => db.prepare('DELETE FROM gone WHERE id = ?').bind(x.id)));
    for (let i = 0; i < stmts.length; i += 100) await db.batch(stmts.slice(i, i + 100));
    if (env.REMINDERS) {
      const k = env.REMINDERS.get(env.REMINDERS.idFromName('main')).fetch('https://reminders/kick', { method: 'POST' }).catch((err) => console.error('reminders', err));
      if (ctx && ctx.waitUntil) ctx.waitUntil(k); else await k;
    }
    const open = mapped.tasks.filter((x) => !x.done_at).length;
    return json({ ok: true, projects: mapped.projects.length, tasks: mapped.tasks.length, open, done: mapped.tasks.length - open, skipped: mapped.skipped });
  },
};
