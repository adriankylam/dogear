// Tasks: Inbox, Today, Upcoming, projects, labels, priorities and repeats.
// The page keeps every task on the device and syncs by "changed since" (like the page list).
// Changes are sent as whole records (last write wins per task), in batches from the outbox.
// Completing a repeating task moves its date on (the page works out the next date).

import { json, error } from './lib/http.js';
import { access, inSpaces } from './roles.js';

export const TASK_LIMITS = { tasks: 20000, projects: 300, batch: 200, title: 1000, notes: 20000, labels: 20 };
const ID = /^[A-Za-z0-9_-]{8,40}$/;
const POS = /^[0-9A-Za-z]{1,64}$/;
const DAY = /^\d{4}-\d{2}-\d{2}$/;
const TIME = /^([01]\d|2[0-3]):[0-5]\d$/;
// every N day|week|month|year, every weekday, every mon,wed (see public/assets/quickadd.js)
const REPEAT = /^every (\d{1,3} )?(day|week|month|year)s?$|^every weekday$|^every ((mon|tue|wed|thu|fri|sat|sun),?)+$/;
const COLORS = new Set(['gray', 'brown', 'orange', 'yellow', 'green', 'blue', 'purple', 'pink', 'red']);

const TASK_COLS = 'id, space_id, assignee, project_id, parent_id, title, notes, due, time, repeat, priority, labels, pos, done_at, page_id, remind_at, created_at, updated_at';

function taskOut(r) {
  let labels = [];
  try { labels = JSON.parse(r.labels || '[]'); } catch { /* keep empty */ }
  return { ...r, labels };
}

export function cleanTask(t, now) {
  if (!t || typeof t !== 'object') return { err: 'Each task must be an object' };
  if (!ID.test(String(t.id || ''))) return { err: 'A task id is missing or not valid' };
  for (const k of ['project_id', 'parent_id', 'page_id']) {
    if (t[k] != null && !ID.test(String(t[k]))) return { err: `${k} is not valid` };
  }
  if (t.parent_id === t.id) return { err: 'A task cannot be inside itself' };
  if (t.due != null && !DAY.test(String(t.due))) return { err: 'due must be YYYY-MM-DD' };
  if (t.time != null && !TIME.test(String(t.time))) return { err: 'time must be HH:MM' };
  if (t.time != null && t.due == null) return { err: 'A time needs a date' };
  if (t.repeat != null && !REPEAT.test(String(t.repeat))) return { err: 'repeat is not one Dogear understands' };
  if (t.repeat != null && t.due == null) return { err: 'A repeating task needs a date' };
  const priority = t.priority == null ? 4 : Number(t.priority);
  if (![1, 2, 3, 4].includes(priority)) return { err: 'priority must be 1 to 4' };
  if (!POS.test(String(t.pos || ''))) return { err: 'pos must be 1-64 letters or digits' };
  const labels = Array.isArray(t.labels) ? [...new Set(t.labels.map((l) => String(l).trim().slice(0, 40)).filter(Boolean))].slice(0, TASK_LIMITS.labels) : [];
  return {
    row: {
      id: t.id, project_id: t.project_id || null, parent_id: t.parent_id || null,
      title: String(t.title ?? '').slice(0, TASK_LIMITS.title), notes: String(t.notes ?? '').slice(0, TASK_LIMITS.notes),
      due: t.due || null, time: t.time || null, repeat: t.repeat || null, priority,
      labels: JSON.stringify(labels), pos: String(t.pos), done_at: t.done_at ? Math.min(Number(t.done_at) || now, now) : null,
      page_id: t.page_id || null,
      // When to send a reminder (ms). Only for open tasks, and not years away.
      remind_at: !t.done_at && Number.isFinite(Number(t.remind_at)) && t.remind_at && Math.abs(Number(t.remind_at) - now) < 5 * 365 * 86400e3 ? Math.round(Number(t.remind_at)) : null,
      created_at: Math.min(Number(t.created_at) || now, now), updated_at: now,
    },
  };
}

export function cleanProject(p, now) {
  if (!p || typeof p !== 'object') return { err: 'Each project must be an object' };
  if (!ID.test(String(p.id || ''))) return { err: 'A project id is missing or not valid' };
  if (!POS.test(String(p.pos || ''))) return { err: 'pos must be 1-64 letters or digits' };
  const name = String(p.name ?? '').trim().slice(0, 120);
  if (!name) return { err: 'A project needs a name' };
  return {
    row: {
      id: p.id, name, color: COLORS.has(p.color) ? p.color : null, icon: p.icon ? String(p.icon).slice(0, 16) : null,
      pos: String(p.pos), archived: p.archived ? 1 : 0,
      created_at: Math.min(Number(p.created_at) || now, now), updated_at: now,
    },
  };
}

// keep: columns set only when the row is new (an update leaves them as they are).
function upsert(db, table, row, keep = []) {
  const cols = Object.keys(row);
  const updates = cols.filter((c) => c !== 'id' && c !== 'created_at' && !keep.includes(c)).map((c) => `${c} = excluded.${c}`).join(', ');
  return db.prepare(`INSERT INTO ${table} (${cols.join(', ')}) VALUES (${cols.map(() => '?').join(', ')})
    ON CONFLICT(id) DO UPDATE SET ${updates}`).bind(...cols.map((c) => row[c]));
}

export const taskRoutes = {
  'GET /api/v1/tasks': async (req, env, ctx, p, url) => {
    const db = env.DB;
    const since = Math.max(0, Number(url.searchParams.get('since')) || 0);
    const t = Date.now();
    const S = inSpaces('space_id', (await access(env, ctx)).ids);
    const [tasks, projects, gone] = since
      ? await Promise.all([
        db.prepare(`SELECT ${TASK_COLS} FROM tasks WHERE ${S.sql} AND updated_at >= ?`).bind(...S.binds, since - 2000).all(),
        db.prepare(`SELECT * FROM projects WHERE ${S.sql} AND updated_at >= ?`).bind(...S.binds, since - 2000).all(),
        db.prepare(`SELECT id FROM gone WHERE at >= ? AND (space_id IS NULL OR ${S.sql})`).bind(since - 2000, ...S.binds).all(),
      ])
      : await Promise.all([
        db.prepare(`SELECT ${TASK_COLS} FROM tasks WHERE ${S.sql}`).bind(...S.binds).all(),
        db.prepare(`SELECT * FROM projects WHERE ${S.sql}`).bind(...S.binds).all(),
        Promise.resolve({ results: [] }),
      ]);
    return json({ now: t, full: !since, tasks: tasks.results.map(taskOut), projects: projects.results, gone: gone.results.map((r) => r.id) });
  },

  // { tasks: [...], projects: [...], delete: [taskIds], deleteProjects: [projectIds] }
  'POST /api/v1/tasks/batch': async (req, env, ctx) => {
    const db = env.DB;
    let body;
    try { body = await req.json(); } catch { return error(400, 'bad_request', 'Send JSON'); }
    const tasks = Array.isArray(body.tasks) ? body.tasks : [];
    const projects = Array.isArray(body.projects) ? body.projects : [];
    const del = Array.isArray(body.delete) ? body.delete.map(String) : [];
    const delProjects = Array.isArray(body.deleteProjects) ? body.deleteProjects.map(String) : [];
    if (tasks.length + projects.length + del.length + delProjects.length > TASK_LIMITS.batch) return error(400, 'bad_request', `At most ${TASK_LIMITS.batch} changes at a time`);
    if ([...del, ...delProjects].some((id) => !ID.test(id))) return error(400, 'bad_request', 'An id to delete is not valid');
    const t = Date.now();
    const a = await access(env, ctx);
    // Every task and project touched must be in a space this person can edit: the ones saved
    // already (by their current space), and new ones (by their project, or their own private space).
    const spaceOfProject = new Map();
    const projectIds = [...new Set([...projects.map((p) => String(p.id)), ...tasks.map((x) => x && x.project_id).filter(Boolean).map(String), ...delProjects])];
    for (let i = 0; i < projectIds.length; i += 90) {
      const ids = projectIds.slice(i, i + 90);
      const { results } = await db.prepare(`SELECT id, space_id FROM projects WHERE id IN (${ids.map(() => '?').join(',')})`).bind(...ids).all();
      for (const r of results) spaceOfProject.set(r.id, r.space_id);
    }
    const taskIds = [...new Set([...tasks.map((x) => x && String(x.id)), ...del])].filter(Boolean);
    const spaceOfTask = new Map();
    for (let i = 0; i < taskIds.length; i += 90) {
      const ids = taskIds.slice(i, i + 90);
      const { results } = await db.prepare(`SELECT id, space_id FROM tasks WHERE id IN (${ids.map(() => '?').join(',')})`).bind(...ids).all();
      for (const r of results) spaceOfTask.set(r.id, r.space_id);
    }
    const readOnly = () => error(403, 'read_only', 'You can view this space but not change it');
    const stmts = [];
    for (const p of projects) {
      const { row, err } = cleanProject(p, t);
      if (err) return error(400, 'bad_request', err);
      const was = spaceOfProject.get(row.id);
      const want = typeof p.space_id === 'string' && a.role(p.space_id) ? p.space_id : null;
      if (was && !a.can(was, 'editor')) return readOnly();
      row.space_id = want || was || a.personal;
      if (!a.can(row.space_id, 'editor')) return readOnly();
      spaceOfProject.set(row.id, row.space_id);
      // A project moves space only when asked (the trigger takes its tasks along).
      stmts.push(upsert(db, 'projects', row, want ? [] : ['space_id']));
    }
    const rows = [];
    for (const x of tasks) {
      const { row, err } = cleanTask(x, t);
      if (err) return error(400, 'bad_request', err);
      const was = spaceOfTask.get(row.id);
      if (was && !a.can(was, 'editor')) return readOnly();
      const target = (row.project_id && spaceOfProject.get(row.project_id)) || was || a.personal;
      if (!a.can(target, 'editor')) return readOnly();
      row.space_id = target;
      rows.push(row);
      stmts.push(upsert(db, 'tasks', row, row.project_id ? ['space_id'] : []));
      if (x._restored) stmts.push(db.prepare('DELETE FROM gone WHERE id = ?').bind(row.id)); // brought back with Undo
    }
    if (rows.length) {
      const tot = await db.prepare('SELECT tasks FROM totals WHERE id = 1').first();
      if ((tot ? tot.tasks : 0) + rows.length > TASK_LIMITS.tasks) {
        // Updates to existing tasks are fine; only new ones count against the limit.
        const ids = rows.map((r) => r.id);
        const known = await db.prepare(`SELECT COUNT(*) AS n FROM tasks WHERE id IN (${ids.map(() => '?').join(',')})`).bind(...ids).first();
        if ((tot ? tot.tasks : 0) + rows.length - known.n > TASK_LIMITS.tasks) return error(507, 'full', `You can keep up to ${TASK_LIMITS.tasks.toLocaleString()} tasks. Delete old done tasks first.`);
      }
    }
    if (projects.length) {
      const ids = projects.map((x) => String(x.id));
      const have = await db.prepare('SELECT COUNT(*) AS n FROM projects').first(); // at most 300 rows
      const known = await db.prepare(`SELECT COUNT(*) AS n FROM projects WHERE id IN (${ids.map(() => '?').join(',')})`).bind(...ids).first();
      if (have.n + ids.length - known.n > TASK_LIMITS.projects) return error(507, 'full', `You can have up to ${TASK_LIMITS.projects} projects`);
    }
    const GONE = 'INSERT INTO gone (id, at, space_id) VALUES (?, ?, ?) ON CONFLICT(id) DO UPDATE SET at = excluded.at, space_id = excluded.space_id';
    for (const id of del) {
      const sp = spaceOfTask.get(id);
      if (sp && !a.can(sp, 'editor')) return readOnly();
      // A task and its subtasks (one level of nesting is enough for subtasks of subtasks: the page
      // sends every id it removes).
      stmts.push(db.prepare('DELETE FROM tasks WHERE id = ? OR parent_id = ?').bind(id, id));
      stmts.push(db.prepare(GONE).bind(id, t, sp || null));
    }
    for (const id of delProjects) {
      const sp = spaceOfProject.get(id);
      if (sp && !a.can(sp, 'editor')) return readOnly();
      // Tasks in a deleted project are deleted too (the page asks first).
      const { results } = await db.prepare('SELECT id FROM tasks WHERE project_id = ?').bind(id).all();
      for (const r of results) stmts.push(db.prepare(GONE).bind(r.id, t, sp || null));
      stmts.push(db.prepare('DELETE FROM tasks WHERE project_id = ?').bind(id));
      stmts.push(db.prepare('DELETE FROM projects WHERE id = ?').bind(id));
      stmts.push(db.prepare(GONE).bind(id, t, sp || null));
    }
    if (stmts.length) await db.batch(stmts);
    // Tell the reminder clock (a Durable Object) to look at its next alarm again.
    if (env.REMINDERS && (rows.length || del.length || delProjects.length)) {
      const kick = env.REMINDERS.get(env.REMINDERS.idFromName('main')).fetch('https://reminders/kick', { method: 'POST' }).catch((err) => console.error('reminders', err));
      if (ctx && ctx.waitUntil) ctx.waitUntil(kick); else await kick;
    }
    return json({ ok: true, at: t });
  },
};
