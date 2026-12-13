// Tasks: Inbox, Today, Upcoming, projects, labels, priorities and repeats.
// The page keeps every task on the device and syncs by "changed since" (like the page list).
// Changes are sent as whole records (last write wins per task), in batches from the outbox.
// Completing a repeating task moves its date on (the page works out the next date).

import { json, error } from './lib/http.js';
import { access, inSpaces } from './roles.js';

export const TASK_LIMITS = { filters: 150, query: 500, tasks: 20000, projects: 300, sections: 1500, comments: 50000, comment: 10000, reminders: 5, batch: 200, title: 1000, notes: 20000, labels: 20 };
const ID = /^[A-Za-z0-9_-]{8,40}$/;
const POS = /^[0-9A-Za-z]{1,64}$/;
const DAY = /^\d{4}-\d{2}-\d{2}$/;
const TIME = /^([01]\d|2[0-3]):[0-5]\d$/;
// every N day|week|month|year, every weekday, every mon,wed (see public/assets/quickadd.js)
const REPEAT = /^every (\d{1,3} )?(day|week|month|year)s?$|^every weekday$|^every ((mon|tue|wed|thu|fri|sat|sun),?)+$/;
const COLORS = new Set(['gray', 'brown', 'orange', 'yellow', 'green', 'blue', 'purple', 'pink', 'red']);

const TASK_COLS = 'id, space_id, assignee, project_id, section_id, path, parent_id, title, notes, due, time, repeat, priority, labels, pos, done_at, page_id, remind_at, deadline, duration, reminders, remind_times, created_at, updated_at';

function taskOut(r) {
  let labels = [];
  let path = [];
  try { labels = JSON.parse(r.labels || '[]'); } catch { /* keep empty */ }
  try { path = JSON.parse(r.path || '[]'); } catch { /* keep empty */ }
  let reminders = null;
  try { reminders = r.reminders ? JSON.parse(r.reminders) : null; } catch { /* none */ }
  const { remind_times: _times, ...rest } = r;
  return { ...rest, labels, path: Array.isArray(path) ? path : [], reminders };
}

// ----- Collections inside collections -----
// A project row is a "collection"; parent_id puts it inside another (none = top level, under the
// Inbox). Every task keeps `path`: its collection and the ones above it, top first.
export const MAX_DEPTH = 8;

// The given collections and everything above them: Map id -> { id, parent_id, space_id }.
export async function collectionsAbove(db, ids) {
  const map = new Map();
  const list = [...new Set(ids.filter(Boolean))];
  for (let i = 0; i < list.length; i += 80) {
    const part = list.slice(i, i + 80);
    const { results } = await db.prepare(`WITH RECURSIVE up(id, parent_id, space_id, n) AS (
        SELECT id, parent_id, space_id, 0 FROM projects WHERE id IN (${part.map(() => '?').join(',')})
        UNION SELECT p.id, p.parent_id, p.space_id, up.n + 1 FROM projects p JOIN up ON p.id = up.parent_id WHERE up.n < ${MAX_DEPTH + 2})
      SELECT DISTINCT id, parent_id, space_id FROM up`).bind(...part).all();
    for (const r of results) map.set(r.id, r);
  }
  return map;
}

// The collection and everything inside it (ids), as saved now.
export async function collectionsBelow(db, id) {
  const { results } = await db.prepare(`WITH RECURSIVE down(id, n) AS (SELECT ?, 0
      UNION SELECT p.id, down.n + 1 FROM projects p JOIN down ON p.parent_id = down.id WHERE down.n < ${MAX_DEPTH + 2})
    SELECT DISTINCT id FROM down LIMIT ${TASK_LIMITS.projects}`).bind(id).all();
  return results.map((r) => r.id);
}

// [top, ..., id] from a map of id -> { parent_id }. Stops at a loop or a missing collection.
export function pathOf(map, id) {
  const out = [];
  let cur = id;
  while (cur && out.length <= MAX_DEPTH + 1 && !out.includes(cur)) {
    out.unshift(cur);
    const c = map.get(cur);
    cur = c ? c.parent_id : null;
  }
  return out;
}

// After collections moved (into another collection, or to another space): the collections inside
// them follow to the same space, and every task below them gets its new path.
export async function refreshBelow(db, ids, now) {
  const stmts = [];
  for (const id of new Set(ids)) {
    const below = await collectionsBelow(db, id);
    const map = await collectionsAbove(db, below);
    const top = map.get(id);
    if (!top) continue;
    for (const c of below) {
      if (c !== id && map.get(c) && map.get(c).space_id !== top.space_id) {
        // The space trigger takes the collection's tasks along too.
        stmts.push(db.prepare('UPDATE projects SET space_id = ?, updated_at = ? WHERE id = ?').bind(top.space_id, now, c));
      }
      stmts.push(db.prepare('UPDATE tasks SET path = ?, updated_at = ? WHERE project_id = ? AND (path IS NULL OR path <> ?)')
        .bind(JSON.stringify(pathOf(map, c)), now, c, JSON.stringify(pathOf(map, c))));
    }
  }
  for (let i = 0; i < stmts.length; i += 100) await db.batch(stmts.slice(i, i + 100));
}

export function cleanTask(t, now) {
  if (!t || typeof t !== 'object') return { err: 'Each task must be an object' };
  if (!ID.test(String(t.id || ''))) return { err: 'A task id is missing or not valid' };
  for (const k of ['project_id', 'section_id', 'parent_id', 'page_id']) {
    if (t[k] != null && !ID.test(String(t[k]))) return { err: `${k} is not valid` };
  }
  if (t.parent_id === t.id) return { err: 'A task cannot be inside itself' };
  if (t.assignee != null && !/^[A-Za-z0-9_-]{1,30}$/.test(String(t.assignee))) return { err: 'assignee is not valid' };
  if (t.due != null && !DAY.test(String(t.due))) return { err: 'due must be YYYY-MM-DD' };
  if (t.time != null && !TIME.test(String(t.time))) return { err: 'time must be HH:MM' };
  if (t.time != null && t.due == null) return { err: 'A time needs a date' };
  if (t.deadline != null && !DAY.test(String(t.deadline))) return { err: 'deadline must be YYYY-MM-DD' };
  if (t.duration != null && !(Number.isInteger(Number(t.duration)) && Number(t.duration) > 0 && Number(t.duration) <= 24 * 60)) return { err: 'duration must be 1 to 1440 minutes' };
  // Reminders: minutes before the task's time (0 = at the time), at most 5, up to 4 weeks before.
  let reminders = null;
  if (t.reminders != null) {
    if (!Array.isArray(t.reminders) || t.reminders.length > TASK_LIMITS.reminders || !t.reminders.every((m) => Number.isInteger(m) && m >= 0 && m <= 40320)) return { err: 'reminders must be up to 5 numbers of minutes before (0 to 40320)' };
    reminders = [...new Set(t.reminders)].sort((a, b) => a - b);
  }
  const soon = (x) => Number.isFinite(Number(x)) && x && Math.abs(Number(x) - now) < 5 * 365 * 86400e3;
  const times = !t.done_at && Array.isArray(t.remind_times) ? [...new Set(t.remind_times.filter(soon).map((x) => Math.round(Number(x))))].sort((a, b) => a - b).slice(0, TASK_LIMITS.reminders) : [];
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
      section_id: t.section_id || null,
      assignee: t.assignee || null,
      path: t.project_id ? JSON.stringify([String(t.project_id)]) : null, // filled in properly by the route
      // When to send a reminder (ms). Only for open tasks, and not years away.
      // The next reminder to send (the reminder clock moves it on to the next of remind_times).
      remind_at: times.length ? (times.find((x) => x > now - 60000) ?? times[times.length - 1]) : !t.done_at && soon(t.remind_at) ? Math.round(Number(t.remind_at)) : null,
      remind_times: times.length ? JSON.stringify(times) : null,
      reminders: reminders ? JSON.stringify(reminders) : null,
      deadline: t.deadline || null,
      duration: t.duration != null ? Number(t.duration) : null,
      created_at: Math.min(Number(t.created_at) || now, now), updated_at: now,
    },
  };
}

export function cleanProject(p, now) {
  if (!p || typeof p !== 'object') return { err: 'Each project must be an object' };
  if (!ID.test(String(p.id || ''))) return { err: 'A project id is missing or not valid' };
  if (!POS.test(String(p.pos || ''))) return { err: 'pos must be 1-64 letters or digits' };
  const name = String(p.name ?? '').trim().slice(0, 120);
  if (!name) return { err: 'A collection needs a name' };
  if (p.parent_id != null && !ID.test(String(p.parent_id))) return { err: 'parent_id is not valid' };
  if (p.parent_id === p.id) return { err: 'A collection cannot be inside itself' };
  return {
    row: {
      id: p.id, name, parent_id: p.parent_id || null, view: p.view === 'board' ? 'board' : 'list', fav: p.fav ? 1 : 0, color: COLORS.has(p.color) ? p.color : null, icon: p.icon ? String(p.icon).slice(0, 16) : null,
      pos: String(p.pos), archived: p.archived ? 1 : 0,
      created_at: Math.min(Number(p.created_at) || now, now), updated_at: now,
    },
  };
}

export function cleanSection(x, now) {
  if (!x || typeof x !== 'object') return { err: 'Each section must be an object' };
  if (!ID.test(String(x.id || ''))) return { err: 'A section id is missing or not valid' };
  if (x.project_id != null && !ID.test(String(x.project_id))) return { err: 'project_id is not valid' };
  if (!POS.test(String(x.pos || ''))) return { err: 'pos must be 1-64 letters or digits' };
  const name = String(x.name ?? '').trim().slice(0, 120);
  if (!name) return { err: 'A section needs a name' };
  return { row: { id: x.id, project_id: x.project_id || null, name, pos: String(x.pos), created_at: Math.min(Number(x.created_at) || now, now), updated_at: now } };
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
    const me = (await access(env, ctx)).user.id;
    const DONE_DAYS = 400; // the history and charts look back about a year
    const [tasks, projects, gone, sections, comments, filters, done, prefs] = since
      ? await Promise.all([
        db.prepare(`SELECT ${TASK_COLS} FROM tasks WHERE ${S.sql} AND updated_at >= ?`).bind(...S.binds, since - 2000).all(),
        db.prepare(`SELECT * FROM projects WHERE ${S.sql} AND updated_at >= ?`).bind(...S.binds, since - 2000).all(),
        db.prepare(`SELECT id FROM gone WHERE at >= ? AND (space_id IS NULL OR ${S.sql})`).bind(since - 2000, ...S.binds).all(),
        db.prepare(`SELECT * FROM sections WHERE ${S.sql} AND updated_at >= ?`).bind(...S.binds, since - 2000).all(),
        db.prepare(`SELECT * FROM task_comments WHERE ${S.sql} AND updated_at >= ?`).bind(...S.binds, since - 2000).all(),
        db.prepare('SELECT * FROM task_filters WHERE user_id = ? AND updated_at >= ?').bind(me, since - 2000).all(),
        db.prepare('SELECT id, task_id, title, project_id, at FROM task_done WHERE user_id = ? AND logged_at >= ? LIMIT 5000').bind(me, since - 2000).all(),
        db.prepare('SELECT prefs FROM task_prefs WHERE user_id = ? AND updated_at >= ?').bind(me, since - 2000).first(),
      ])
      : await Promise.all([
        db.prepare(`SELECT ${TASK_COLS} FROM tasks WHERE ${S.sql}`).bind(...S.binds).all(),
        db.prepare(`SELECT * FROM projects WHERE ${S.sql}`).bind(...S.binds).all(),
        Promise.resolve({ results: [] }),
        db.prepare(`SELECT * FROM sections WHERE ${S.sql}`).bind(...S.binds).all(),
        db.prepare(`SELECT * FROM task_comments WHERE ${S.sql}`).bind(...S.binds).all(),
        db.prepare('SELECT * FROM task_filters WHERE user_id = ?').bind(me).all(),
        db.prepare('SELECT id, task_id, title, project_id, at FROM task_done WHERE user_id = ? AND at >= ? ORDER BY at DESC LIMIT 20000').bind(me, t - DONE_DAYS * 86400e3).all(),
        db.prepare('SELECT prefs FROM task_prefs WHERE user_id = ?').bind(me).first(),
      ]);
    return json({ now: t, full: !since, tasks: tasks.results.map(taskOut), projects: projects.results, sections: sections.results, comments: comments.results, filters: filters.results, done: done.results, prefs: prefs ? JSON.parse(prefs.prefs) : null, gone: gone.results.map((r) => r.id) });
  },

  // { tasks: [...], projects: [...], sections: [...], delete: [taskIds], deleteProjects: [projectIds], deleteSections: [sectionIds] }
  'POST /api/v1/tasks/batch': async (req, env, ctx) => {
    const db = env.DB;
    let body;
    try { body = await req.json(); } catch { return error(400, 'bad_request', 'Send JSON'); }
    const tasks = Array.isArray(body.tasks) ? body.tasks : [];
    const projects = Array.isArray(body.projects) ? body.projects : [];
    const del = Array.isArray(body.delete) ? body.delete.map(String) : [];
    const delProjects = Array.isArray(body.deleteProjects) ? body.deleteProjects.map(String) : [];
    const sections = Array.isArray(body.sections) ? body.sections : [];
    const delSections = Array.isArray(body.deleteSections) ? body.deleteSections.map(String) : [];
    const comments = Array.isArray(body.comments) ? body.comments : [];
    const filters = Array.isArray(body.filters) ? body.filters : [];
    const delFilters = Array.isArray(body.deleteFilters) ? body.deleteFilters.map(String) : [];
    const doneLog = Array.isArray(body.done) ? body.done : [];
    const undone = Array.isArray(body.undone) ? body.undone.map(String) : [];
    if ([...delFilters, ...undone].some((id) => !ID.test(id))) return error(400, 'bad_request', 'An id to delete is not valid');
    const delComments = Array.isArray(body.deleteComments) ? body.deleteComments.map(String) : [];
    if (delComments.some((id) => !ID.test(id))) return error(400, 'bad_request', 'An id to delete is not valid');
    if (delSections.some((id) => !ID.test(id))) return error(400, 'bad_request', 'An id to delete is not valid');
    if (tasks.length + projects.length + sections.length + del.length + delProjects.length + delSections.length + comments.length + delComments.length + filters.length + delFilters.length + doneLog.length + undone.length > TASK_LIMITS.batch) return error(400, 'bad_request', `At most ${TASK_LIMITS.batch} changes at a time`);
    if ([...del, ...delProjects].some((id) => !ID.test(id))) return error(400, 'bad_request', 'An id to delete is not valid');
    const t = Date.now();
    const GONE = 'INSERT INTO gone (id, at, space_id) VALUES (?, ?, ?) ON CONFLICT(id) DO UPDATE SET at = excluded.at, space_id = excluded.space_id';
    const a = await access(env, ctx);
    // Every task and project touched must be in a space this person can edit: the ones saved
    // already (by their current space), and new ones (by their project, or their own private space).
    const spaceOfProject = new Map();
    // Collections touched and everything above them (for spaces, paths and loop checks).
    const tree = await collectionsAbove(db, [...projects.map((p) => p && String(p.id)), ...projects.map((p) => p && p.parent_id), ...tasks.map((x) => x && x.project_id), ...sections.map((x) => x && x.project_id), ...delProjects].filter(Boolean).map(String));
    for (const [id, r] of tree) spaceOfProject.set(id, r.space_id);
    const moved = []; // collections whose place changed: what's inside them follows after the save
    const taskIds = [...new Set([...tasks.map((x) => x && String(x.id)), ...del, ...comments.map((c) => c && String(c.task_id))])].filter(Boolean);
    const spaceOfTask = new Map();
    for (let i = 0; i < taskIds.length; i += 90) {
      const ids = taskIds.slice(i, i + 90);
      const { results } = await db.prepare(`SELECT id, space_id FROM tasks WHERE id IN (${ids.map(() => '?').join(',')})`).bind(...ids).all();
      for (const r of results) spaceOfTask.set(r.id, r.space_id);
    }
    const readOnly = () => error(403, 'read_only', 'You can view this space but not change it');
    const stmts = [];
    // Parents first, so a new collection inside another new one finds its parent's space.
    const cleaned = [];
    for (const p of projects) {
      const { row, err } = cleanProject(p, t);
      if (err) return error(400, 'bad_request', err);
      cleaned.push({ p, row });
    }
    const inBatch = new Map(cleaned.map((c) => [c.row.id, c]));
    const depthIn = (c, n = 0) => (c.row.parent_id && inBatch.has(c.row.parent_id) && n < 20 ? depthIn(inBatch.get(c.row.parent_id), n + 1) + 1 : 0);
    cleaned.sort((x, y) => depthIn(x) - depthIn(y));
    for (const { p, row } of cleaned) {
      const saved = tree.get(row.id);
      const was = saved && saved.space_id;
      if (was && !a.can(was, 'editor')) return readOnly();
      let want = typeof p.space_id === 'string' && a.role(p.space_id) ? p.space_id : null;
      if (row.parent_id) {
        const parent = tree.get(row.parent_id);
        if (!parent) return error(400, 'bad_request', 'The collection to put it in was not found');
        // A collection lives in its parent's space.
        want = parent.space_id;
      }
      row.space_id = want || was || a.personal;
      if (!a.can(row.space_id, 'editor')) return readOnly();
      tree.set(row.id, { id: row.id, parent_id: row.parent_id, space_id: row.space_id });
      if (row.parent_id && pathOf(tree, row.parent_id).includes(row.id)) return error(400, 'bad_request', 'A collection cannot go inside one of its own collections');
      if (pathOf(tree, row.id).length > MAX_DEPTH) return error(400, 'bad_request', `Collections can go ${MAX_DEPTH} deep at most`);
      spaceOfProject.set(row.id, row.space_id);
      if (saved && ((saved.parent_id || null) !== row.parent_id || saved.space_id !== row.space_id)) moved.push(row.id);
      // A collection moves space only when asked or when its parent is elsewhere (the trigger takes its tasks along).
      stmts.push(upsert(db, 'projects', row, want ? [] : ['space_id']));
    }
    // Sections live in their collection's space (the Inbox's are in the person's private space).
    const spaceOfSection = new Map();
    const secIds = [...new Set([...sections.map((x) => x && String(x.id)), ...delSections])].filter(Boolean);
    for (let i = 0; i < secIds.length; i += 90) {
      const ids = secIds.slice(i, i + 90);
      const { results } = await db.prepare(`SELECT id, space_id FROM sections WHERE id IN (${ids.map(() => '?').join(',')})`).bind(...ids).all();
      for (const r of results) spaceOfSection.set(r.id, r.space_id);
    }
    for (const x of sections) {
      const { row, err } = cleanSection(x, t);
      if (err) return error(400, 'bad_request', err);
      const was = spaceOfSection.get(row.id);
      if (was && !a.can(was, 'editor')) return readOnly();
      if (row.project_id && !spaceOfProject.has(row.project_id)) return error(400, 'bad_request', 'The collection for that section was not found');
      row.space_id = row.project_id ? spaceOfProject.get(row.project_id) : (was || a.personal);
      if (!a.can(row.space_id, 'editor')) return readOnly();
      stmts.push(upsert(db, 'sections', row));
    }
    if (sections.length) {
      const have = await db.prepare('SELECT COUNT(*) AS n FROM sections').first();
      if (have.n + sections.length > TASK_LIMITS.sections) {
        const ids = sections.map((x) => String(x.id));
        const known = await db.prepare(`SELECT COUNT(*) AS n FROM sections WHERE id IN (${ids.map(() => '?').join(',')})`).bind(...ids).first();
        if (have.n + ids.length - known.n > TASK_LIMITS.sections) return error(507, 'full', `You can have up to ${TASK_LIMITS.sections} sections`);
      }
    }
    // Saved filters, finished-task log entries and goals belong to the person who sends them.
    const userId = a.user.id;
    for (const f of filters) {
      if (!f || !ID.test(String(f.id || ''))) return error(400, 'bad_request', 'A filter id is missing or not valid');
      const name = String(f.name ?? '').trim().slice(0, 120);
      const query = String(f.query ?? '').trim().slice(0, TASK_LIMITS.query);
      if (!name || !query) return error(400, 'bad_request', 'A filter needs a name and a query');
      if (!POS.test(String(f.pos || ''))) return error(400, 'bad_request', 'pos must be 1-64 letters or digits');
      const row = { id: String(f.id), user_id: userId, name, query, color: COLORS.has(f.color) ? f.color : null, pos: String(f.pos), fav: f.fav ? 1 : 0, created_at: Math.min(Number(f.created_at) || t, t), updated_at: t };
      // Only your own: an id someone else uses is refused.
      stmts.push(db.prepare(`INSERT INTO task_filters (${Object.keys(row).join(', ')}) VALUES (${Object.keys(row).map(() => '?').join(', ')})
        ON CONFLICT(id) DO UPDATE SET name = excluded.name, query = excluded.query, color = excluded.color, pos = excluded.pos, fav = excluded.fav, updated_at = excluded.updated_at
        WHERE task_filters.user_id = excluded.user_id`).bind(...Object.values(row)));
    }
    if (filters.length) {
      const have = await db.prepare('SELECT COUNT(*) AS n FROM task_filters WHERE user_id = ?').bind(userId).first();
      if (have.n + filters.length > TASK_LIMITS.filters + 20) return error(507, 'full', `You can keep up to ${TASK_LIMITS.filters} filters`);
    }
    for (const id of delFilters) {
      stmts.push(db.prepare('DELETE FROM task_filters WHERE id = ? AND user_id = ?').bind(id, userId));
      stmts.push(db.prepare(GONE).bind(id, t, null));
    }
    for (const x of doneLog) {
      if (!x || !ID.test(String(x.id || '')) || !ID.test(String(x.task_id || ''))) return error(400, 'bad_request', 'A finished-task entry needs an id and a task_id');
      const at = Math.min(Number(x.at) || t, t);
      stmts.push(db.prepare(`INSERT INTO task_done (id, task_id, user_id, space_id, title, project_id, at, logged_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT(id) DO NOTHING`)
        .bind(String(x.id), String(x.task_id), userId, spaceOfTask.get(String(x.task_id)) || a.personal, String(x.title || '').slice(0, 300), x.project_id && ID.test(String(x.project_id)) ? String(x.project_id) : null, at, t));
    }
    for (const id of undone) {
      stmts.push(db.prepare('DELETE FROM task_done WHERE id = ? AND user_id = ?').bind(id, userId));
      stmts.push(db.prepare(GONE).bind(id, t, null));
    }
    if (body.prefs && typeof body.prefs === 'object') {
      const p = body.prefs;
      const clean = {
        daily: Math.max(0, Math.min(100, Math.round(Number(p.daily) || 0))),
        weekly: Math.max(0, Math.min(500, Math.round(Number(p.weekly) || 0))),
        daysOff: Array.isArray(p.daysOff) ? [...new Set(p.daysOff.map(Number).filter((n) => n >= 0 && n <= 6))] : [],
        vacation: !!p.vacation,
        // My tasks on a day with nothing due: undated Inbox tasks (default), every collection's, or none.
        undated: ['inbox', 'all', 'none'].includes(p.undated) ? p.undated : 'inbox',
      };
      stmts.push(db.prepare('INSERT INTO task_prefs (user_id, prefs, updated_at) VALUES (?, ?, ?) ON CONFLICT(user_id) DO UPDATE SET prefs = excluded.prefs, updated_at = excluded.updated_at').bind(userId, JSON.stringify(clean), t));
    }
    // Comments: anyone who can edit the task's space may add one; only the writer edits or deletes
    // their own (the owner of the space may delete any).
    const me = a.user ? a.user.id : 'owner';
    const myName = ctx && ctx.member ? (ctx.member.name || ctx.member.email) : null;
    const commentRows = [];
    const ownerOf = new Map();
    const cIds = [...new Set([...comments.map((c) => c && String(c.id)), ...delComments])].filter((x) => ID.test(x));
    for (let i = 0; i < cIds.length; i += 90) {
      const ids = cIds.slice(i, i + 90);
      const { results } = await db.prepare(`SELECT id, user_id, space_id, task_id FROM task_comments WHERE id IN (${ids.map(() => '?').join(',')})`).bind(...ids).all();
      for (const r of results) ownerOf.set(r.id, r);
    }
    const newTaskSpace = new Map(tasks.filter((x) => x && x.id).map((x) => [String(x.id), true]));
    for (const c of comments) {
      if (!c || !ID.test(String(c.id || '')) || !ID.test(String(c.task_id || ''))) return error(400, 'bad_request', 'A comment needs an id and a task_id');
      const body = String(c.body ?? '').trim().slice(0, TASK_LIMITS.comment);
      if (!body) return error(400, 'bad_request', 'A comment needs some text');
      const was = ownerOf.get(String(c.id));
      if (was && was.user_id !== me) return error(403, 'not_yours', 'You can only change your own comments');
      const sp = spaceOfTask.get(String(c.task_id));
      if (!sp && !newTaskSpace.has(String(c.task_id))) return error(400, 'bad_request', 'The task for that comment was not found');
      commentRows.push({ id: String(c.id), task_id: String(c.task_id), space_id: sp || null, user_id: me, author: myName, body, created_at: Math.min(Number(c.created_at) || t, t), updated_at: t });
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
      // Only tasks in shared spaces can be given to someone.
      if (row.assignee && a.spaces.find((x) => x.id === target)?.kind === 'personal') row.assignee = null;
      row.path = row.project_id ? JSON.stringify(pathOf(tree, row.project_id)) : null;
      rows.push(row);
      stmts.push(upsert(db, 'tasks', row, row.project_id ? ['space_id'] : []));
      if (x._restored) stmts.push(db.prepare('DELETE FROM gone WHERE id = ?').bind(row.id)); // brought back with Undo
    }
    for (const c of commentRows) {
      c.space_id = c.space_id || (rows.find((r) => r.id === c.task_id) || {}).space_id;
      if (!c.space_id || !a.can(c.space_id, 'editor')) return readOnly();
      stmts.push(upsert(db, 'task_comments', c, ['user_id', 'author']));
    }
    if (commentRows.length) {
      const have = await db.prepare('SELECT COUNT(*) AS n FROM task_comments').first();
      if (have.n + commentRows.length > TASK_LIMITS.comments) return error(507, 'full', `You can keep up to ${TASK_LIMITS.comments.toLocaleString()} comments`);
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
    for (const id of del) {
      const sp = spaceOfTask.get(id);
      if (sp && !a.can(sp, 'editor')) return readOnly();
      // A task and its subtasks (one level of nesting is enough for subtasks of subtasks: the page
      // sends every id it removes).
      stmts.push(db.prepare('DELETE FROM tasks WHERE id = ? OR parent_id = ?').bind(id, id));
      stmts.push(db.prepare(GONE).bind(id, t, sp || null));
    }
    // Deleting a collection deletes the collections inside it too.
    const delAll = [];
    for (const id of delProjects) for (const c of await collectionsBelow(db, id)) if (!delAll.includes(c)) delAll.push(c);
    for (const id of delProjects) if (!delAll.includes(id)) delAll.push(id);
    for (const id of delAll) if (!spaceOfProject.has(id)) {
      const r = await db.prepare('SELECT space_id FROM projects WHERE id = ?').bind(id).first();
      if (r) spaceOfProject.set(id, r.space_id);
    }
    for (const id of delComments) {
      const c = ownerOf.get(id);
      if (!c) continue;
      if (c.user_id !== me && a.role(c.space_id) !== 'owner') return error(403, 'not_yours', 'You can only delete your own comments');
      stmts.push(db.prepare('DELETE FROM task_comments WHERE id = ?').bind(id));
      stmts.push(db.prepare(GONE).bind(id, t, c.space_id));
    }
    // Deleting a section deletes its tasks (the page asks first).
    for (const id of delSections) {
      const sp = spaceOfSection.get(id);
      if (sp && !a.can(sp, 'editor')) return readOnly();
      const { results } = await db.prepare('SELECT id FROM tasks WHERE section_id = ?').bind(id).all();
      for (const r of results) stmts.push(db.prepare(GONE).bind(r.id, t, sp || null));
      stmts.push(db.prepare('DELETE FROM tasks WHERE section_id = ?').bind(id));
      stmts.push(db.prepare('DELETE FROM sections WHERE id = ?').bind(id));
      stmts.push(db.prepare(GONE).bind(id, t, sp || null));
    }
    for (const id of delAll) {
      const sp = spaceOfProject.get(id);
      if (sp && !a.can(sp, 'editor')) return readOnly();
      // Tasks in a deleted project are deleted too (the page asks first).
      const { results } = await db.prepare('SELECT id FROM tasks WHERE project_id = ?').bind(id).all();
      for (const r of results) stmts.push(db.prepare(GONE).bind(r.id, t, sp || null));
      stmts.push(db.prepare('DELETE FROM tasks WHERE project_id = ?').bind(id));
      const secs = await db.prepare('SELECT id FROM sections WHERE project_id = ?').bind(id).all();
      for (const r of secs.results) stmts.push(db.prepare(GONE).bind(r.id, t, sp || null));
      stmts.push(db.prepare('DELETE FROM sections WHERE project_id = ?').bind(id));
      stmts.push(db.prepare('DELETE FROM projects WHERE id = ?').bind(id));
      stmts.push(db.prepare(GONE).bind(id, t, sp || null));
    }
    if (stmts.length) await db.batch(stmts);
    if (moved.length) await refreshBelow(db, moved.filter((id) => !delAll.includes(id)), t);
    // Tell the reminder clock (a Durable Object) to look at its next alarm again.
    if (env.REMINDERS && (rows.length || del.length || delProjects.length)) {
      const kick = env.REMINDERS.get(env.REMINDERS.idFromName('main')).fetch('https://reminders/kick', { method: 'POST' }).catch((err) => console.error('reminders', err));
      if (ctx && ctx.waitUntil) ctx.waitUntil(kick); else await kick;
    }
    return json({ ok: true, at: t });
  },
};
