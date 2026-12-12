// A small tasks API for other apps: Siri and Shortcuts on the iPhone, Zapier, IFTTT, n8n,
// Paws and Kennel. It works in plain words ("Buy milk tomorrow 5pm #Home") and whole days in a
// time zone, so callers don't need Dogear's sync format. Mounted at /api/v1/quick/* (the web
// page, device tokens via /api/app/v1/quick/*, API keys via /api/ext/v1/*) and used by the
// DogearTasks service entrypoint (src/entry.js).
//
// Every read is bounded: lists use the tasks_open_due index (or project_id) with a LIMIT, and
// a project lookup reads at most 300 rows (the project limit).

import { json, error } from './lib/http.js';
import { parseQuick, nextDue, addDays } from '../public/assets/quickadd.js';
import { cleanTask, pathOf, TASK_LIMITS } from './tasks.js';
import { access, inSpaces } from './roles.js';

// Everything here acts as one person: the owner (Adrian; other Workers, API keys and the
// owner's devices) or an invited person (ctx.member, from the web or their phone). They see
// their private space plus their shared spaces, and in shared spaces only tasks for them or
// for nobody. Other people's private tasks never appear.
async function mine(env, ctx) {
  const a = await access(env, { member: (ctx && ctx.member) || null });
  const S = inSpaces('space_id', a.ids);
  return { sql: `${S.sql} AND (assignee IS NULL OR assignee = ?)`, binds: [...S.binds, a.user.id], ids: a.ids, a };
}

export const HOME_TZ = 'Australia/Melbourne';
const MAX_LIST = 200;
const ID = /^[A-Za-z0-9_-]{8,40}$/;
const VIEWS = new Set(['today', 'overdue', 'upcoming', 'inbox', 'open']);

export function validTz(tz) {
  if (!tz) return HOME_TZ;
  try { new Intl.DateTimeFormat('en', { timeZone: String(tz) }); return String(tz); } catch { return null; }
}

function parts(ms, tz) {
  const f = new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23' });
  const o = {};
  for (const p of f.formatToParts(new Date(ms))) o[p.type] = p.value;
  return o;
}

// Today's date (YYYY-MM-DD) in a time zone.
export function todayIn(tz, now = Date.now()) {
  const o = parts(now, tz);
  return `${o.year}-${o.month}-${o.day}`;
}

// The moment (ms) a local date and time happen in a time zone (for reminders).
export function localToMs(due, time, tz) {
  const [y, mo, d] = due.split('-').map(Number);
  const [h, mi] = time.split(':').map(Number);
  const want = Date.UTC(y, mo - 1, d, h, mi);
  let guess = want;
  for (let i = 0; i < 2; i++) {
    const o = parts(guess, tz);
    const seen = Date.UTC(Number(o.year), Number(o.month) - 1, Number(o.day), Number(o.hour), Number(o.minute));
    guess += want - seen;
  }
  return guess;
}

const ABC = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';
function newId() {
  return Array.from(crypto.getRandomValues(new Uint8Array(16)), (b) => ABC[b % 62]).join('');
}

// A position after `a` (same base-62 "fractional" positions as the page: public/assets/store.js).
const DIGITS = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz';
function posAfter(a) {
  let out = '';
  for (let i = 0; i < 64; i++) {
    const da = i < a.length ? DIGITS.indexOf(a[i]) : 0;
    if (62 - da > 1) return out + DIGITS[Math.floor((da + 62) / 2)];
    out += DIGITS[da];
  }
  return out;
}

function parseLabels(s) {
  try { const a = JSON.parse(s || '[]'); return Array.isArray(a) ? a : []; } catch { return []; }
}

// A task as other apps see it.
function out(r, projects, origin) {
  const p = r.project_id ? projects.get(r.project_id) : null;
  return {
    id: r.id, title: r.title, notes: r.notes || '', due: r.due, time: r.time, repeat: r.repeat,
    priority: r.priority, labels: parseLabels(r.labels), done: !!r.done_at,
    project: p ? { id: p.id, name: p.name } : null,
    // Where it sits: its collection and the ones above it, top first (empty = the Inbox).
    path: p ? pathOf(projects, p.id).map((id) => ({ id, name: projects.get(id) ? projects.get(id).name : '' })) : [],
    url: origin ? `${origin}/#/tasks/${p ? `p/${p.id}` : 'inbox'}` : null, // the task's list in Dogear
  };
}

async function projectMap(db, env, ctx = null) {
  const S = inSpaces('space_id', (await access(env, { member: (ctx && ctx.member) || null })).ids);
  const { results } = await db.prepare(`SELECT id, name, pos, space_id, parent_id FROM projects WHERE archived = 0 AND ${S.sql} LIMIT ${TASK_LIMITS.projects}`).bind(...S.binds).all();
  return new Map(results.map((p) => [p.id, p]));
}

function kick(env, ctx) {
  if (!env.REMINDERS) return;
  const k = env.REMINDERS.get(env.REMINDERS.idFromName('main')).fetch('https://reminders/kick', { method: 'POST' }).catch((err) => console.error('reminders', err));
  if (ctx && ctx.waitUntil) ctx.waitUntil(k); else return k;
}

// ----- The operations (shared by the HTTP routes and the service entrypoint) -----

export async function listTasks(env, { view = 'today', tz = HOME_TZ, project = null, origin = null, now = Date.now(), ctx = null } = {}) {
  if (!VIEWS.has(view)) return { err: [400, 'bad_request', `view must be one of: ${[...VIEWS].join(', ')}`] };
  const zone = validTz(tz);
  if (!zone) return { err: [400, 'bad_request', 'tz is not a time zone (try Australia/Melbourne)'] };
  const db = env.DB;
  const today = todayIn(zone, now);
  const projects = await projectMap(db, env, ctx);
  let sql;
  let args;
  if (view === 'today') { sql = 'due <= ?'; args = [today]; }
  else if (view === 'overdue') { sql = 'due < ?'; args = [today]; }
  else if (view === 'upcoming') { sql = 'due > ? AND due <= ?'; args = [today, addDays(today, 7)]; }
  else if (view === 'inbox') { sql = 'project_id IS NULL'; args = []; }
  else { sql = '1 = 1'; args = []; }
  if (project) {
    const want = String(project).toLowerCase();
    const p = projects.get(String(project)) || [...projects.values()].find((x) => x.name.toLowerCase() === want);
    if (!p) return { err: [404, 'not_found', 'No such project'] };
    sql += ' AND project_id = ?';
    args.push(p.id);
  }
  const index = view === 'inbox' || view === 'open' ? '' : 'INDEXED BY tasks_open_due';
  const M = await mine(env, ctx);
  const { results } = await db.prepare(`SELECT id, project_id, title, notes, due, time, repeat, priority, labels, done_at
    FROM tasks ${index} WHERE done_at IS NULL AND ${sql} AND ${M.sql}
    ORDER BY due IS NULL, due, time IS NULL, time, priority LIMIT ${MAX_LIST}`).bind(...args, ...M.binds).all();
  return { today, tz: zone, tasks: results.map((r) => out(r, projects, origin)) };
}

// Adds a task from words ({ text }) or fields ({ title, due, time, ... }). A project named by
// "#Name" or { project: 'Name' } is found by name, or made if it doesn't exist yet.
export async function addTask(env, input, { tz = HOME_TZ, origin = null, now = Date.now(), ctx = null } = {}) {
  if (!input || typeof input !== 'object') return { err: [400, 'bad_request', 'Send { "text": "Buy milk tomorrow" }'] };
  const zone = validTz(input.tz || tz);
  if (!zone) return { err: [400, 'bad_request', 'tz is not a time zone (try Australia/Melbourne)'] };
  const db = env.DB;
  const today = todayIn(zone, now);
  const projects = await projectMap(db, env, ctx);
  const who = await access(env, { member: (ctx && ctx.member) || null });
  const personal = who.personal;
  let f;
  if (typeof input.text === 'string' && input.text.trim()) {
    const q = parseQuick(input.text.slice(0, TASK_LIMITS.title), { projects: [...projects.values()], now: today });
    f = { title: q.title, due: q.due, time: q.time, repeat: q.repeat, priority: q.priority, labels: q.labels, project: q.project };
  } else {
    f = { title: input.title, due: input.due || null, time: input.time || null, repeat: input.repeat || null, priority: input.priority, labels: input.labels, project: null };
    if (f.due === 'today') f.due = today;
    if (f.due === 'tomorrow') f.due = addDays(today, 1);
  }
  if (input.project != null && input.project !== '') {
    const want = String(input.project).toLowerCase();
    const hit = projects.get(String(input.project)) || [...projects.values()].find((p) => p.name.toLowerCase() === want);
    f.project = hit ? hit.id : { name: String(input.project) };
  }
  f.title = String(f.title || '').trim();
  if (!f.title) return { err: [400, 'bad_request', 'A task needs a title'] };

  const stmts = [];
  let projectId = null;
  if (f.project && typeof f.project === 'object') {
    if (projects.size >= TASK_LIMITS.projects) return { err: [507, 'full', `You can have up to ${TASK_LIMITS.projects} projects`] };
    const name = f.project.name.trim().slice(0, 120);
    projectId = newId();
    const last = [...projects.values()].map((p) => p.pos).sort().pop() || '';
    stmts.push(db.prepare('INSERT INTO projects (id, name, pos, archived, created_at, updated_at, space_id) VALUES (?, ?, ?, 0, ?, ?, ?)')
      .bind(projectId, name, posAfter(last), now, now, personal));
    projects.set(projectId, { id: projectId, name });
  } else if (f.project) {
    projectId = f.project;
    const sp = projects.get(projectId) && projects.get(projectId).space_id;
    if (sp && !who.can(sp, 'editor')) return { err: [403, 'read_only', 'You can only view that project'] };
  }

  const tot = await db.prepare('SELECT tasks FROM totals WHERE id = 1').first();
  if ((tot ? tot.tasks : 0) >= TASK_LIMITS.tasks) return { err: [507, 'full', `You can keep up to ${TASK_LIMITS.tasks.toLocaleString()} tasks. Delete old done tasks first.`] };

  const raw = {
    id: newId(), title: f.title, notes: input.notes ? String(input.notes) : '', due: f.due, time: f.time, repeat: f.repeat,
    priority: f.priority == null ? 4 : f.priority, labels: f.labels || [], project_id: projectId,
    // New tasks go to the top of their list ("0" sorts before the page's own positions).
    pos: `0${newId().slice(0, 6)}`, created_at: now,
    remind_at: f.due && f.time ? localToMs(f.due, f.time, zone) : null,
  };
  const { row, err } = cleanTask(raw, now);
  if (err) return { err: [400, 'bad_request', err] };
  // A task without a project goes in the person's private space (a project's tasks follow it).
  if (!row.project_id) row.space_id = personal;
  row.path = row.project_id ? JSON.stringify(pathOf(projects, row.project_id)) : null;
  const cols = Object.keys(row);
  stmts.push(db.prepare(`INSERT INTO tasks (${cols.join(', ')}) VALUES (${cols.map(() => '?').join(', ')})`).bind(...cols.map((c) => row[c])));
  await db.batch(stmts);
  if (row.remind_at) await kick(env, ctx);
  return { task: out(row, projects, origin) };
}

// Ticks a task off. A repeating task moves to its next date instead (like in Dogear).
export async function completeTask(env, id, { tz = HOME_TZ, origin = null, now = Date.now(), ctx = null, reopen = false } = {}) {
  if (!ID.test(String(id || ''))) return { err: [400, 'bad_request', 'That task id is not valid'] };
  const zone = validTz(tz);
  if (!zone) return { err: [400, 'bad_request', 'tz is not a time zone'] };
  const db = env.DB;
  const r = await db.prepare('SELECT * FROM tasks WHERE id = ?').bind(id).first();
  const M = await mine(env, ctx);
  if (!r || !M.ids.includes(r.space_id) || (r.assignee && r.assignee !== M.a.user.id) || !M.a.can(r.space_id, 'editor')) return { err: [404, 'not_found', 'No such task'] };
  const today = todayIn(zone, now);
  if (reopen) {
    r.done_at = null;
    r.remind_at = r.due && r.time ? localToMs(r.due, r.time, zone) : null;
  } else if (r.repeat && r.due) {
    r.due = nextDue(r.due, r.repeat, today) || r.due;
    r.remind_at = r.time ? localToMs(r.due, r.time, zone) : null;
  } else {
    r.done_at = now;
    r.remind_at = null;
  }
  // Several reminders (minutes before the time) move with the date.
  r.remind_times = null;
  if (r.remind_at && r.reminders) {
    let mins = [];
    try { mins = JSON.parse(r.reminders); } catch { /* just the one */ }
    const times = mins.map((m) => r.remind_at - m * 60000).sort((x, y) => x - y);
    if (times.length) { r.remind_times = JSON.stringify(times); r.remind_at = times.find((x) => x > now) ?? times[times.length - 1]; }
  }
  const stmts = [db.prepare('UPDATE tasks SET due = ?, done_at = ?, remind_at = ?, remind_times = ?, updated_at = ? WHERE id = ?')
    .bind(r.due, r.done_at, r.remind_at, r.remind_times, now, id)];
  // Finished (or a repeating one moved on): it counts in the history and progress.
  if (!reopen) {
    stmts.push(db.prepare('INSERT INTO task_done (id, task_id, user_id, space_id, title, project_id, at, logged_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
      .bind(newId(), id, M.a.user.id, r.space_id, String(r.title || '').slice(0, 300), r.project_id || null, now, now));
  }
  await db.batch(stmts);
  await kick(env, ctx);
  return { task: out(r, await projectMap(db, env, ctx), origin) };
}

export async function listProjects(env, ctx = null) {
  const projects = await projectMap(env.DB, env, ctx);
  return { projects: [...projects.values()].sort((a, b) => (a.pos < b.pos ? -1 : 1)).map((p) => ({ id: p.id, name: p.name })) };
}

// ----- HTTP routes -----

const reply = (res, status = 200) => (res.err ? error(...res.err) : json(res, { status }));

export const quickRoutes = {
  'GET /api/v1/quick/tasks': async (req, env, ctx, p, url) => reply(await listTasks(env, {
    view: url.searchParams.get('view') || 'today', tz: url.searchParams.get('tz') || HOME_TZ,
    project: url.searchParams.get('project'), origin: url.origin, ctx,
  })),
  'POST /api/v1/quick/tasks': async (req, env, ctx, p, url) => {
    let body;
    try { body = await req.json(); } catch { return error(400, 'bad_request', 'Send JSON, like { "text": "Buy milk tomorrow" }'); }
    return reply(await addTask(env, body, { tz: url.searchParams.get('tz') || HOME_TZ, origin: url.origin, ctx }), 201);
  },
  'POST /api/v1/quick/tasks/:id/complete': async (req, env, ctx, { id }, url) => reply(await completeTask(env, id, { tz: url.searchParams.get('tz') || HOME_TZ, origin: url.origin, ctx })),
  'POST /api/v1/quick/tasks/:id/reopen': async (req, env, ctx, { id }, url) => reply(await completeTask(env, id, { tz: url.searchParams.get('tz') || HOME_TZ, origin: url.origin, ctx, reopen: true })),
  'GET /api/v1/quick/projects': async (req, env, ctx) => reply(await listProjects(env, ctx)),
};
