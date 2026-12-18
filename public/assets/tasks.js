// Tasks: the main list (overdue, today and coming up), the Inbox with collections inside it (and
// collections inside those), and labels, with quick add ("Buy milk tomorrow 5pm #Home p1").
// Every task is kept on this device (IndexedDB) and synced by "changed since"; changes wait in an
// outbox when there's no signal. Server side: src/tasks.js.

import { api, newId, posBetween, kvGet, kvSet, store } from './store.js';
import { $, h, ICONS, toast, menu, confirmDialog, promptDialog } from './ui.js';
import { esc } from '/share/render.js';
import { filterLists, FilterError } from './taskfilter.js';
import { progressStats, dayOf } from './taskstats.js';
import { parseQuick, nextDue, dueLabel, timeLabel, repeatLabel, today, addDays, parseDay } from './quickadd.js';

// ---------- Rain on outdoor tasks (Home tab weather, /api/v1/hub/rain; owner only) ----------
// An outdoor task (label @outdoor/@outside/@garden/@yard, or a title like "mow the lawn") due on a
// day with a 50% or higher chance of rain shows an umbrella with the chance.
const OUTDOOR_LABELS = /^(outdoors?|outside|garden|gardening|yard)$/i;
const OUTDOOR_WORDS = /\b(mow|mowing|lawns?|garden(ing)?|weed(ing)?|hedges?|prun(e|ing)|wash (the )?car|car wash|gutters?|bbq|barbecue|picnic|hike|hiking|bushwalk|walk the dog|dog walk|bike ride|cycle|cycling|paint (the )?(fence|deck|house)|fence|deck|pool|washing (on the line|out)|hang (out )?(the )?washing|outdoors?|outside|park run|parkrun|beach|camping|sweep (the )?(path|driveway)|leaves|compost|plant(ing)?)\b/i;
export function isOutdoor(t) {
  return (t.labels || []).some((l) => OUTDOOR_LABELS.test(l)) || OUTDOOR_WORDS.test(t.title || '');
}
let rainDays = null; // Map date -> { rain, text }
let rainAt = 0;
try { const c = JSON.parse(localStorage.getItem('dogear:rain') || 'null'); if (c && Date.now() - c.at < 6 * 3600e3) { rainDays = new Map(c.days.map((d) => [d.date, d])); rainAt = c.at; } } catch { /* none */ }
async function loadRain() {
  if (!store.isOwner || Date.now() - rainAt < 30 * 60e3) return;
  rainAt = Date.now();
  try {
    const r = await api('GET', '/api/v1/hub/rain');
    rainDays = new Map((r.days || []).map((d) => [d.date, d]));
    try { localStorage.setItem('dogear:rain', JSON.stringify({ at: Date.now(), days: r.days || [] })); } catch { /* full */ }
    rerender();
  } catch { /* no umbrellas today */ }
}
export function rainFor(t) {
  if (!rainDays || t.done_at || !t.due || !isOutdoor(t)) return null;
  const d = rainDays.get(t.due);
  return d && d.rain >= 50 ? d : null;
}

const COLORS = ['gray', 'brown', 'orange', 'yellow', 'green', 'blue', 'purple', 'pink', 'red'];
const PRIORITY = { 1: 'Priority 1', 2: 'Priority 2', 3: 'Priority 3', 4: 'No priority' };
const REPEATS = ['every day', 'every weekday', 'every week', 'every 2 weeks', 'every month', 'every year'];

// ---------- Store ----------
class TaskStore extends EventTarget {
  constructor() {
    super();
    this.tasks = new Map();
    this.projects = new Map();
    this.sections = new Map();
    this.comments = new Map();
    this.filters = new Map();
    this.done = new Map(); // finished-task log (for history and progress)
    this.prefs = null;
    this.since = 0;
    this.outbox = [];
    this.ready = this.load();
    this.timer = 0;
    window.addEventListener('online', () => { this.flush(); this.sync(); });
    document.addEventListener('visibilitychange', () => { if (!document.hidden) this.sync(); });
    setInterval(() => { if (!document.hidden) this.sync(); }, 60000);
  }

  async load() {
    const saved = await kvGet('tasks:list');
    if (saved) {
      this.since = saved.since || 0;
      for (const t of saved.tasks || []) this.tasks.set(t.id, t);
      for (const p of saved.projects || []) this.projects.set(p.id, p);
      for (const x of saved.sections || []) this.sections.set(x.id, x);
      for (const x of saved.comments || []) this.comments.set(x.id, x);
      for (const x of saved.filters || []) this.filters.set(x.id, x);
      for (const x of saved.done || []) this.done.set(x.id, x);
      this.prefs = saved.prefs || null;
    }
    this.outbox = (await kvGet('tasks:outbox')) || [];
    this.emit();
    this.sync();
    if (this.outbox.length) this.flush();
  }

  emit() { this.dispatchEvent(new Event('change')); }

  save() {
    clearTimeout(this.saveT);
    this.saveT = setTimeout(() => kvSet('tasks:list', { since: this.since, tasks: [...this.tasks.values()], projects: [...this.projects.values()], sections: [...this.sections.values()], comments: [...this.comments.values()], filters: [...this.filters.values()], done: [...this.done.values()], prefs: this.prefs }), 200);
  }

  // A sync unless one ran in the last few seconds (opening a task list, or the iPhone app after
  // its own New task sheet added one on the server).
  syncSoon() { if (Date.now() - (this.lastSync || 0) > 3000) this.sync(); }

  async sync() {
    if (this.syncing || !navigator.onLine) return;
    this.syncing = true;
    this.lastSync = Date.now();
    try {
      const r = await api('GET', `/api/v1/tasks?since=${this.since}`);
      if (r.full) { this.tasks.clear(); this.projects.clear(); this.sections.clear(); this.comments.clear(); this.filters.clear(); this.done.clear(); }
      // Local changes still waiting to be sent win over what the server had.
      const waiting = new Set(this.outbox.map((o) => o.id));
      for (const t of r.tasks) if (!waiting.has(t.id)) this.tasks.set(t.id, t);
      for (const p of r.projects) if (!waiting.has(p.id)) this.projects.set(p.id, p);
      for (const x of r.sections || []) if (!waiting.has(x.id)) this.sections.set(x.id, x);
      for (const x of r.comments || []) if (!waiting.has(x.id)) this.comments.set(x.id, x);
      for (const x of r.filters || []) if (!waiting.has(x.id)) this.filters.set(x.id, x);
      for (const x of r.done || []) if (!waiting.has(x.id)) this.done.set(x.id, x);
      if (r.prefs && !waiting.has('prefs')) this.prefs = r.prefs;
      for (const id of r.gone) { this.tasks.delete(id); this.projects.delete(id); this.sections.delete(id); this.comments.delete(id); this.filters.delete(id); this.done.delete(id); }
      this.since = r.now;
      this.save();
      this.emit();
    } catch { /* offline or signed out: the page list's own sync shows that */ }
    this.syncing = false;
  }

  queue(op) {
    // Keep only the latest change per record.
    this.outbox = this.outbox.filter((o) => !(o.id === op.id && o.kind === op.kind));
    this.outbox.push(op);
    kvSet('tasks:outbox', this.outbox);
    this.save();
    this.emit();
    clearTimeout(this.timer);
    this.timer = setTimeout(() => this.flush(), 300);
  }

  async flush() {
    if (this.flushing || !this.outbox.length || !navigator.onLine) return;
    this.flushing = true;
    const batch = this.outbox.slice(0, 200);
    const body = { tasks: [], projects: [], sections: [], comments: [], filters: [], done: [], delete: [], deleteProjects: [], deleteSections: [], deleteComments: [], deleteFilters: [], undone: [] };
    for (const o of batch) {
      if (o.kind === 'task') { const t = this.tasks.get(o.id); if (t) body.tasks.push({ ...t, _restored: o.restored || undefined }); }
      if (o.kind === 'project') { const p = this.projects.get(o.id); if (p) body.projects.push(p); }
      if (o.kind === 'delete') body.delete.push(o.id);
      if (o.kind === 'deleteProject') body.deleteProjects.push(o.id);
      if (o.kind === 'section') { const x = this.sections.get(o.id); if (x) body.sections.push(x); }
      if (o.kind === 'deleteSection') body.deleteSections.push(o.id);
      if (o.kind === 'comment') { const x = this.comments.get(o.id); if (x) body.comments.push(x); }
      if (o.kind === 'deleteComment') body.deleteComments.push(o.id);
      if (o.kind === 'filter') { const x = this.filters.get(o.id); if (x) body.filters.push(x); }
      if (o.kind === 'deleteFilter') body.deleteFilters.push(o.id);
      if (o.kind === 'done') { const x = this.done.get(o.id); if (x) body.done.push(x); }
      if (o.kind === 'undone') body.undone.push(o.id);
      if (o.kind === 'prefs') body.prefs = this.prefs;
    }
    try {
      await api('POST', '/api/v1/tasks/batch', body);
      this.outbox = this.outbox.filter((o) => !batch.includes(o));
      kvSet('tasks:outbox', this.outbox);
    } catch (err) {
      if (err.status === 400 || err.status === 507) {
        // The server won't take these: drop them so the rest can go, and say why.
        this.outbox = this.outbox.filter((o) => !batch.includes(o));
        kvSet('tasks:outbox', this.outbox);
        toast(`A task change wasn't saved: ${err.message}`, { ms: 8000 });
        this.since = 0; // fetch everything again to undo the local copy
      }
    }
    this.flushing = false;
    this.emit();
    if (this.outbox.length && navigator.onLine) setTimeout(() => this.flush(), 2000);
    else this.sync();
  }

  // ----- Changes -----
  put(t, { restored = false } = {}) {
    t.updated_at = Date.now();
    // Where it sits (its collection and the ones above it), kept with the task. The server checks it.
    t.path = t.project_id ? this.pathOf(t.project_id) : [];
    // A section belongs to one collection: moving the task elsewhere takes it out of the section.
    if (t.section_id) { const sec = this.sections.get(t.section_id); if (!sec || (sec.project_id || null) !== (t.project_id || null)) t.section_id = null; }
    // Reminders at the task's time and/or some minutes before, in this device's time zone (sent by
    // the server's reminder clock). No list means one at the time; an empty list means none.
    const at = t.due && t.time && !t.done_at ? new Date(`${t.due}T${t.time}:00`).getTime() : null;
    const mins = Array.isArray(t.reminders) ? t.reminders : [0];
    t.remind_times = at ? mins.map((m) => at - m * 60000).sort((a, b) => a - b) : [];
    t.remind_at = t.remind_times.find((x) => x > Date.now()) ?? t.remind_times[t.remind_times.length - 1] ?? null;
    this.tasks.set(t.id, t);
    this.queue({ kind: 'task', id: t.id, restored });
    return t;
  }

  add(fields) {
    const siblings = this.list((t) => (t.project_id || null) === (fields.project_id || null) && (t.parent_id || null) === (fields.parent_id || null));
    const last = siblings.sort(byPos).pop();
    const t = {
      id: newId(), title: '', notes: '', due: null, time: null, repeat: null, priority: 4, labels: [],
      project_id: null, parent_id: null, page_id: null, done_at: null,
      pos: posBetween(last ? last.pos : '', ''), created_at: Date.now(), ...fields,
    };
    return this.put(t);
  }

  update(id, fields) {
    const t = this.tasks.get(id);
    if (!t) return null;
    return this.put({ ...t, ...fields });
  }

  // Ticking a repeating task moves it to its next date instead. Either way it goes in the log of
  // finished tasks (Undo takes it out again).
  complete(id, done = true) {
    const t = this.tasks.get(id);
    if (!t) return null;
    const log = done ? this.logDone(t) : null;
    if (done && t.repeat && t.due) {
      const next = nextDue(t.due, t.repeat);
      this.update(id, { due: next });
      return { moved: next, before: t, log };
    }
    this.update(id, { done_at: done ? Date.now() : null });
    if (!done) { const last = [...this.done.values()].filter((x) => x.task_id === id).sort((a, b) => b.at - a.at)[0]; if (last) this.unlog(last.id); }
    return { before: t, log };
  }
  logDone(t) {
    const x = { id: newId(), task_id: t.id, title: t.title, project_id: t.project_id || null, at: Date.now() };
    this.done.set(x.id, x);
    this.queue({ kind: 'done', id: x.id });
    return x.id;
  }
  unlog(id) { this.done.delete(id); this.queue({ kind: 'undone', id }); }

  // ----- People (for giving tasks to someone in a shared space) -----
  // The space a task is in (from the server, or its collection's for a task made here).
  spaceOfTask(t) { return t.space_id || (t.project_id && this.projects.get(t.project_id)?.space_id) || store.personal; }
  isShared(spaceId) { const sp = store.spaceInfo(spaceId); return !!sp && sp.kind !== 'personal'; }
  // [{ id, name }] for a shared space, loaded once a few minutes (null until loaded).
  people(spaceId) {
    this.peopleCache = this.peopleCache || new Map();
    const hit = this.peopleCache.get(spaceId);
    if (!hit || Date.now() - hit.at > 300000) {
      if (!hit || !hit.loading) {
        this.peopleCache.set(spaceId, { ...(hit || {}), at: hit ? hit.at : 0, loading: true });
        store.members(spaceId).then((d) => {
          const list = [{ id: 'owner', name: 'Owner of this Dogear' }, ...(d.members || []).map((m) => ({ id: m.userId, name: m.name || m.email, email: m.email }))];
          this.peopleCache.set(spaceId, { at: Date.now(), list });
          this.emit();
        }, () => this.peopleCache.set(spaceId, { at: Date.now(), list: hit ? hit.list : null }));
      }
    }
    return hit ? hit.list || null : null;
  }
  personName(spaceId, userId) {
    if (!userId) return '';
    if (store.user && userId === store.user.id) return 'Me';
    const p = (this.people(spaceId) || []).find((x) => x.id === userId);
    return p ? p.name : 'Someone';
  }

  // ----- Saved filters and goals -----
  filterList() { return [...this.filters.values()].sort(byPos); }
  putFilter(f) { f.updated_at = Date.now(); this.filters.set(f.id, f); this.queue({ kind: 'filter', id: f.id }); return f; }
  addFilter(name, query) { const last = this.filterList().pop(); return this.putFilter({ id: newId(), name, query, color: 'blue', fav: 1, pos: posBetween(last ? last.pos : '', ''), created_at: Date.now() }); }
  removeFilter(id) { this.filters.delete(id); this.queue({ kind: 'deleteFilter', id }); }
  goals() { return { daily: 5, weekly: 25, daysOff: [0, 6], vacation: false, ...(this.prefs || {}) }; }
  setGoals(p) { this.prefs = { ...this.goals(), ...p }; this.queue({ kind: 'prefs', id: 'prefs' }); }

  remove(id) {
    const gone = [id, ...this.subtasks(id, true).map((t) => t.id)];
    for (const c of [...this.comments.values()]) if (gone.includes(c.task_id)) this.comments.delete(c.id);
    const removed = gone.map((x) => this.tasks.get(x)).filter(Boolean);
    for (const x of gone) { this.tasks.delete(x); this.queue({ kind: 'delete', id: x }); }
    return removed;
  }

  restore(list) { for (const t of list) this.put({ ...t }, { restored: true }); }

  putProject(p) { p.updated_at = Date.now(); this.projects.set(p.id, p); this.queue({ kind: 'project', id: p.id }); return p; }

  // A new collection: at the top (under the Inbox) or inside another one.
  addProject(name, parentId = null) {
    const parent = parentId && this.projects.get(parentId);
    const last = this.children(parent ? parent.id : null, true).pop();
    // A top-level collection lives in the space the sidebar is showing; one inside another lives
    // in its parent's space (its tasks follow it there).
    const space = parent ? parent.space_id : store.space;
    return this.putProject({ id: newId(), name, parent_id: parent ? parent.id : null, color: parent ? parent.color : 'blue', icon: null, archived: 0, pos: posBetween(last ? last.pos : '', ''), created_at: Date.now(), ...(space ? { space_id: space } : {}) });
  }

  // Puts a collection inside another (or at the top with null). Its tasks get their new path.
  moveProject(id, parentId) {
    const p = this.projects.get(id);
    if (!p || id === parentId || (parentId && this.pathOf(parentId).includes(id))) return;
    const parent = parentId && this.projects.get(parentId);
    const last = this.children(parentId || null, true).filter((x) => x.id !== id).pop();
    this.putProject({ ...p, parent_id: parentId || null, pos: posBetween(last ? last.pos : '', ''), ...(parent && parent.space_id ? { space_id: parent.space_id } : {}) });
    const below = new Set(this.below(id));
    for (const t of this.list((x) => below.has(x.project_id))) { t.path = this.pathOf(t.project_id); }
  }

  // ----- Comments -----
  commentsOf(taskId) { return [...this.comments.values()].filter((c) => c.task_id === taskId).sort((a, b) => a.created_at - b.created_at); }
  addComment(taskId, body) {
    const c = { id: newId(), task_id: taskId, body, user_id: store.user ? store.user.id : 'owner', author: null, created_at: Date.now(), updated_at: Date.now() };
    this.comments.set(c.id, c);
    this.queue({ kind: 'comment', id: c.id });
    return c;
  }
  removeComment(id) { this.comments.delete(id); this.queue({ kind: 'deleteComment', id }); }

  // ----- Sections (inside a collection, or the Inbox with project_id null) -----
  sectionsOf(projectId) { return [...this.sections.values()].filter((x) => (x.project_id || null) === (projectId || null)).sort(byPos); }
  putSection(x) { x.updated_at = Date.now(); this.sections.set(x.id, x); this.queue({ kind: 'section', id: x.id }); return x; }
  addSection(projectId, name, after = null) {
    const list = this.sectionsOf(projectId);
    const i = after ? list.findIndex((x) => x.id === after) : list.length - 1;
    const prev = list[i];
    const next = list[i + 1];
    return this.putSection({ id: newId(), project_id: projectId || null, name, pos: posBetween(prev ? prev.pos : '', next ? next.pos : ''), created_at: Date.now() });
  }
  removeSection(id) {
    for (const t of this.list((x) => x.section_id === id)) this.tasks.delete(t.id);
    this.sections.delete(id);
    this.queue({ kind: 'deleteSection', id });
  }

  // Deleting a collection deletes the collections inside it, and all their tasks.
  removeProject(id) {
    const below = new Set(this.below(id));
    for (const t of this.list((x) => below.has(x.project_id))) this.tasks.delete(t.id);
    for (const c of below) this.projects.delete(c);
    for (const x of [...this.sections.values()]) if (below.has(x.project_id)) this.sections.delete(x.id);
    this.queue({ kind: 'deleteProject', id });
  }

  // ----- Reading -----
  list(fn) { return [...this.tasks.values()].filter(fn); }
  open(fn = () => true) { return this.list((t) => !t.done_at && fn(t)); }
  subtasks(id, deep = false) {
    const kids = this.list((t) => t.parent_id === id).sort(byPos);
    return deep ? kids.flatMap((k) => [k, ...this.subtasks(k.id, true)]) : kids;
  }
  projectList(all = false) { return [...this.projects.values()].filter((p) => all || !p.archived).sort(byPos); }
  // Collections directly inside `id` (null = the top, under the Inbox).
  children(id, all = false) {
    return this.projectList(all).filter((p) => (p.parent_id && this.projects.has(p.parent_id) ? p.parent_id : null) === (id || null));
  }
  // The collection and every one inside it (ids, nearest first).
  below(id) {
    const out = [id];
    for (let i = 0; i < out.length && out.length < 400; i++) for (const c of this.children(out[i], true)) if (!out.includes(c.id)) out.push(c.id);
    return out;
  }
  // [top, ..., id]
  pathOf(id) {
    const out = [];
    let cur = id;
    while (cur && !out.includes(cur) && out.length < 12) { out.unshift(cur); const p = this.projects.get(cur); cur = p ? p.parent_id : null; }
    return out.filter((x) => this.projects.has(x));
  }
  pathLabel(id, from = null) {
    const ids = this.pathOf(id);
    const start = from ? ids.indexOf(from) + 1 : 0;
    return ids.slice(start).map((x) => this.projects.get(x).name).join(' › ');
  }
  // Every collection as a flat list in tree order, with its depth (for menus and the sidebar).
  flatTree(filter = () => true, id = null, depth = 0, out = []) {
    if (depth > 10) return out;
    for (const p of this.children(id)) {
      if (depth === 0 && !filter(p)) continue;
      out.push({ p, depth });
      this.flatTree(filter, p.id, depth + 1, out);
    }
    return out;
  }
  labels() {
    const n = new Map();
    for (const t of this.open()) for (const l of t.labels || []) n.set(l, (n.get(l) || 0) + 1);
    return [...n.entries()].sort((a, b) => a[0].localeCompare(b[0]));
  }
  counts() {
    const d = today();
    return {
      main: this.open((t) => t.due && t.due <= d && !t.parent_id).length,
      today: this.open((t) => t.due && t.due <= d).length,
      inbox: this.open((t) => !t.project_id && !t.parent_id).length,
    };
  }
}

const byPos = (a, b) => (a.pos < b.pos ? -1 : a.pos > b.pos ? 1 : (a.created_at || 0) - (b.created_at || 0));
const byDue = (a, b) => (a.due || '9') .localeCompare(b.due || '9') || (a.time || '99').localeCompare(b.time || '99') || a.priority - b.priority || byPos(a, b);

export const tasks = new TaskStore();
// The iPhone app calls this after its own New task sheet adds a task on the server.
window.dogearSyncTasks = () => tasks.sync();

// ---------- Views ----------
let mounted = null; // { el, view, param }

export function taskNav() {
  const c = tasks.counts();
  // Collections of the space being shown (the ones inside them follow); the main list and the
  // Inbox cover every space.
  const tree = tasks.flatTree((p) => !store.space || !p.space_id || p.space_id === store.space);
  const labels = tasks.labels();
  const openIn = (id) => tasks.open((t) => t.project_id === id).length;
  return `<section class="de-sec"><h2 class="de-sec-title">Tasks <button type="button" class="icon-btn tiny" data-act="quickadd" aria-label="Add a task" title="Add a task (Alt+T)">${ICONS.plus}</button></h2>
    <ul class="de-side-links de-task-nav">
      <li><a href="#/tasks" data-nav="tasks"><span class="tk-nav-icon tk-today">${new Date().getDate()}</span><span>My tasks</span>${c.main ? `<small>${c.main}</small>` : ''}</a></li>
      ${tasks.projectList().filter((p) => p.fav).map((p) => `<li><a href="#/tasks/p/${esc(p.id)}" data-nav="tasks/p/${esc(p.id)}" title="Favourite"><span class="tk-nav-icon">★</span><span>${esc(p.name)}</span>${openIn(p.id) ? `<small>${openIn(p.id)}</small>` : ''}</a></li>`).join('')}
      <li><a href="#/tasks/inbox" data-nav="tasks/inbox"><span class="tk-nav-icon">📥</span><span>Inbox</span>${c.inbox ? `<small>${c.inbox}</small>` : ''}</a></li>
      ${tree.map(({ p, depth }) => `<li class="tk-col" style="--depth:${depth + 1}"><a href="#/tasks/p/${esc(p.id)}" data-nav="tasks/p/${esc(p.id)}"><span class="tk-dot" data-c="${esc(p.color || 'gray')}"></span><span>${esc(p.name)}</span>${openIn(p.id) ? `<small>${openIn(p.id)}</small>` : ''}</a></li>`).join('')}
      <li class="tk-col" style="--depth:1"><a href="#/tasks/new-project" data-act="newproject" class="muted">${ICONS.plus}<span>New collection</span></a></li>
      ${tasks.filterList().filter((f) => f.fav).map((f) => `<li><a href="#/tasks/f/${esc(f.id)}" data-nav="tasks/f/${esc(f.id)}"><span class="tk-nav-icon">⧩</span><span>${esc(f.name)}</span></a></li>`).join('')}
      <li class="tk-nav-row"><a href="#/tasks/filters" data-nav="tasks/filters"><span class="tk-nav-icon">⧩</span><span>Filters</span></a><a href="#/tasks/done" data-nav="tasks/done"><span class="tk-nav-icon">✓</span><span>Done</span></a><a href="#/tasks/progress" data-nav="tasks/progress"><span class="tk-nav-icon">📈</span><span>Progress</span></a></li>
      ${tasks.projectList(true).some((p) => p.archived) ? `<li><a href="#/tasks/archived" data-nav="tasks/archived" class="muted"><span class="tk-nav-icon">🗄️</span><span>Archived collections</span><small>${tasks.projectList(true).filter((p) => p.archived).length}</small></a></li>` : ''}
      ${labels.length ? labels.map(([l, n]) => `<li><a href="#/tasks/l/${encodeURIComponent(l)}" data-nav="tasks/l/${esc(encodeURIComponent(l))}" class="tk-label-nav"><span class="tk-nav-icon">@</span><span>${esc(l)}</span><small>${n}</small></a></li>`).join('') : ''}
    </ul></section>`;
}

export async function newProject(parentId = null) {
  const parent = parentId && tasks.projects.get(parentId);
  const name = await promptDialog(parent ? `New collection inside ${parent.name}` : 'New collection', { label: 'Name', ok: 'Make collection' });
  if (!name || !name.trim()) return null;
  const p = tasks.addProject(name.trim(), parentId);
  location.hash = `#/tasks/p/${p.id}`;
  return p;
}

function titleFor(view, param) {
  if (view === 'main') return { title: 'My tasks', icon: '✅' };
  if (view === 'inbox') return { title: 'Inbox', icon: '📥' };
  if (view === 'p') { const p = tasks.projects.get(param); return { title: p ? p.name : 'Collection', icon: '', project: p }; }
  if (view === 'l') return { title: `@${param}`, icon: '🏷️' };
  if (view === 'filters') return { title: 'Filters', icon: '⧩' };
  if (view === 'f') { const f = tasks.filters.get(param); return { title: f ? f.name : 'Filter', icon: '⧩', filter: f }; }
  if (view === 'done') return { title: 'Done', icon: '✓' };
  if (view === 'archived') return { title: 'Archived collections', icon: '🗄️' };
  if (view === 'progress') return { title: 'Progress', icon: '📈' };
  return { title: 'Tasks', icon: '' };
}

// Shows a task view in `el`. Returns a function that closes it.
export function mountTasks(el, view, param) {
  // Today and Upcoming are one list now (old links still work).
  if (!view || view === 'today' || view === 'upcoming') view = 'main';
  mounted = { el, view, param, showDone: false };
  tasks.addEventListener('change', rerender);
  render();
  loadRain();
  // Tasks added elsewhere (the iPhone app's New task sheet, a shortcut, another device) show
  // when a list opens, not only at the next minute's sync.
  tasks.syncSoon();
  return () => { tasks.removeEventListener('change', rerender); mounted = null; };
}

function rerender() {
  if (!mounted) return;
  // Don't redraw under someone typing in the quick add or a task's title.
  const active = document.activeElement;
  if (active && mounted.el.contains(active) && active.matches('input, textarea') && !active.closest('.tk-detail')) { mounted.dirty = true; return; }
  render();
}

function render() {
  const { el, view, param } = mounted;
  const info = titleFor(view, param);
  document.title = `${info.title} · Dogear`;
  if (view === 'filters') { renderFilters(el); return; }
  if (view === 'done') { renderDone(el); return; }
  if (view === 'archived') { renderArchived(el); return; }
  if (view === 'progress') { renderProgress(el); return; }
  const d = today();
  const sections = [];
  const showDone = mounted.showDone;
  const here = view === 'p' ? param : null;
  const opts = viewOpts(viewKey(view, param));
  const board = (view === 'p' || view === 'inbox') && opts.group === 'section' && boardShown(here);
  if (view === 'main') {
    // One list: overdue, today, then the days coming up that have something, then later.
    // Drag a task onto another day to move it there.
    // A task with only a deadline shows on its deadline day.
    const when = (t) => t.due || t.deadline;
    const overdue = tasks.open((t) => when(t) && when(t) < d && !t.parent_id).sort(byDue);
    if (overdue.length) sections.push({ title: 'Overdue', tasks: overdue, action: '<button type="button" class="btn ghost small" data-act="reschedule">Move to today</button>', overdue: true });
    const dayLabel = (day) => parseDay(day).toLocaleDateString(undefined, { weekday: 'long', day: 'numeric', month: 'short' });
    const todays = tasks.open((t) => when(t) === d && !t.parent_id).sort(byDue);
    const undated = tasks.goals().undated || 'inbox';
    const restTest = (t) => !t.due && !t.deadline && !t.parent_id && (undated === 'all' || !t.project_id);
    const inboxN = undated === 'none' ? 0 : tasks.open(restTest).length;
    sections.push({ title: `Today · ${dayLabel(d)}`, tasks: todays, add: { due: d }, addIn: true, zone: { due: d },
      note: todays.length || overdue.length ? '' : `Nothing due today.${inboxN ? (undated === 'all' ? ' Your other tasks are below.' : ' Your Inbox is below.') : ''}` });
    for (let i = 1; i < 14; i++) {
      const day = addDays(d, i);
      const list = tasks.open((t) => when(t) === day && !t.parent_id).sort(byDue);
      if (list.length) sections.push({ title: i === 1 ? `Tomorrow · ${dayLabel(day)}` : dayLabel(day), tasks: list, add: { due: day }, addIn: true, compact: !list.length, zone: { due: day } });
    }
    const later = tasks.open((t) => when(t) && when(t) >= addDays(d, 14) && !t.parent_id).sort(byDue);
    if (later.length) sections.push({ title: 'Later', tasks: later });
    // A clear day: show everything else too (tasks with no date), Inbox first, then by collection.
    if (!todays.length && !overdue.length && inboxN) {
      const order = new Map(tasks.flatTree().map(({ p }, i) => [p.id, i]));
      const rest = tasks.open(restTest)
        .sort((a, b) => ((a.project_id ? order.get(a.project_id) ?? 1e6 : -1) - (b.project_id ? order.get(b.project_id) ?? 1e6 : -1)) || byPos(a, b));
      sections.push({ title: undated === 'all' ? 'No date' : 'Inbox', link: null, tasks: rest });
    }
  } else if (view === 'inbox' || view === 'p') {
    const base = here ? { project_id: here } : {};
    // Who can be given tasks here (for +name in quick add and the "Given to" menu).
    const hereSpace = here && tasks.projects.get(here)?.space_id;
    if (hereSpace && tasks.isShared(hereSpace)) tasks.people(hereSpace);
    const own = tasks.list((t) => (t.project_id || null) === here && !t.parent_id && (showDone || !t.done_at));
    if (opts.group === 'section') {
      // Tasks outside any section first, then each section. Drag works when sorted by hand.
      const known = new Set(tasks.sectionsOf(here).map((x) => x.id));
      const drag = opts.sort === 'manual';
      sections.push({ title: '', tasks: sortTasks(own.filter((t) => !t.section_id || !known.has(t.section_id)), opts.sort), add: base, tree: true, drag, zone: { project_id: here, section_id: null }, addIn: board });
      for (const sec of tasks.sectionsOf(here)) {
        sections.push({ title: sec.name, sectionId: sec.id, tasks: sortTasks(own.filter((t) => t.section_id === sec.id), opts.sort), add: { ...base, section_id: sec.id }, addIn: true, tree: true, drag, zone: { project_id: here, section_id: sec.id } });
      }
    } else {
      sections.push(...groupTasks(own, opts.group, opts.sort, base));
    }
    // Tasks of the collections inside this one: hidden unless turned on (remembered per collection).
    if (nestedShown(here) && !board) {
      const inside = here ? tasks.below(here).slice(1).map((id) => tasks.projects.get(id)).filter((p) => p && !p.archived)
        : tasks.flatTree((p) => !store.space || !p.space_id || p.space_id === store.space).map((x) => x.p);
      for (const c of inside) {
        const list = sortTasks(tasks.list((t) => t.project_id === c.id && !t.parent_id && (showDone || !t.done_at)), opts.sort);
        if (list.length) sections.push({ title: tasks.pathLabel(c.id, here), link: c.id, tasks: list, tree: true, nested: true });
      }
    }
  } else if (view === 'f') {
    // A saved filter: one list per comma part, open tasks only, by date.
    const f = info.filter;
    let lists = [];
    try { lists = f ? filterLists(f.query, d) : []; } catch (err) { mounted.filterError = err instanceof FilterError ? err.message : String(err); }
    const ctx = { projects: tasks.projects, sections: tasks.sections, me: store.user ? store.user.id : 'owner' };
    for (const l of lists) sections.push({ title: lists.length > 1 ? l.title : '', tasks: sortTasks(tasks.open((t) => l.test(t, ctx)), opts.sort === 'manual' ? 'date' : opts.sort) });
  } else if (view === 'l') {
    const own = tasks.open((t) => (t.labels || []).includes(param));
    if (opts.group === 'section') sections.push({ title: '', tasks: sortTasks(own, opts.sort === 'manual' ? 'date' : opts.sort), add: { labels: [param] } });
    else sections.push(...groupTasks(own, opts.group, opts.sort, { labels: [param] }));
  }
  const total = sections.reduce((n, s) => n + s.tasks.length, 0);
  const hasInside = view === 'inbox' ? tasks.projectList().length > 0 : view === 'p' ? tasks.children(param).length > 0 : false;
  const defaults = sections.find((s) => s.add)?.add || {};
  // Collections inside this one, as rows (phones and the iPhone app have no sidebar).
  const kidsHere = view === 'inbox' ? tasks.children(null) : view === 'p' ? tasks.children(param) : [];
  const p = info.project;
  const secHtml = (s, i) => `<section class="tk-sec${s.compact ? ' compact' : ''}${board ? ' tk-column' : ''}" data-sec="${i}">
        ${s.title || (board && i === 0) ? `<h2 class="tk-sec-title${s.overdue ? ' overdue' : ''}">${s.link ? `<a href="#/tasks/p/${esc(s.link)}"><span class="tk-dot" data-c="${esc(tasks.projects.get(s.link)?.color || 'gray')}"></span> ${esc(s.title)}</a>` : `<span>${esc(s.title || (board ? 'No section' : ''))}</span>`}${s.action || ''}${s.sectionId ? `<button type="button" class="icon-btn small" data-act="secmenu" data-section="${esc(s.sectionId)}" aria-label="Section options">${ICONS.dots}</button>` : ''}</h2>` : ''}
        ${s.note ? `<p class="muted small tk-note">${s.note}</p>` : ''}
        <ul class="tk-list"${s.zone ? ` data-zone="${esc(JSON.stringify(s.zone))}"` : ''}>${s.tasks.map((t) => rowHtml(t, { view: s.nested ? 'p' : view, tree: s.tree, drag: !!(s.zone && (s.drag !== false)) })).join('')}</ul>
        ${s.addIn ? `<button type="button" class="tk-addday" data-act="addin" data-defaults="${esc(JSON.stringify(s.add))}">${ICONS.plus} Add task</button>` : ''}
      </section>`;
  const canSection = (view === 'p' || view === 'inbox') && opts.group === 'section';
  el.innerHTML = `<div class="de-panel tk-panel${board ? ' tk-wide' : ''}">
      ${view === 'p' && p ? (() => { const up = p.parent_id && tasks.projects.get(p.parent_id); return `<a class="tk-up" href="#/tasks/${up ? `p/${esc(up.id)}` : 'inbox'}">‹ ${esc(up ? up.name : 'Inbox')}</a>`; })() : ''}
      <header class="tk-head"><h1>${info.icon ? `<span>${info.icon}</span> ` : p ? `<span class="tk-dot big" data-c="${esc(p.color || 'gray')}"></span> ` : ''}${esc(info.title)}</h1>
        <div class="tk-head-tools">
          ${hasInside && !board ? `<button type="button" class="btn ghost small" data-act="nested" aria-pressed="${nestedShown(here)}" title="Show the tasks of the collections inside this one">${nestedShown(here) ? 'Hide sub-collection tasks' : 'Show sub-collection tasks'}</button>` : ''}
          ${view === 'inbox' || view === 'p' ? `<button type="button" class="btn ghost small" data-act="showdone">${showDone ? 'Hide done' : 'Show done'}</button>` : ''}
          ${view !== 'main' ? `<button type="button" class="btn ghost small" data-act="viewmenu" aria-haspopup="menu">View ▾</button>` : ''}
          ${p ? `<button type="button" class="icon-btn small" data-act="projectmenu" aria-label="Collection options">${ICONS.dots}</button>` : ''}
          <button type="button" class="icon-btn small tk-phone-more" data-act="phonemenu" aria-label="View options" aria-haspopup="menu"><svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M4 7h10M18 7h2M4 17h4M12 17h8"/><circle cx="16" cy="7" r="2"/><circle cx="10" cy="17" r="2"/></svg></button>
          ${info.filter ? `<button type="button" class="btn ghost small" data-act="editfilter" data-filter="${esc(info.filter.id)}">Edit filter</button>` : ''}
        </div></header>
      ${quickAddHtml(defaults)}
      ${view === 'main' && store.isOwner && document.documentElement.dataset.shell === 'ios' ? `<a class="tk-inbox-row" href="#/tasks/inbox"><span>📥</span><span>Inbox</span><small>${tasks.counts().inbox || ''}</small><span class="tk-inbox-go">›</span></a>` : ''}
      ${board ? `<div class="tk-board">${sections.map(secHtml).join('')}<section class="tk-column tk-newcol"><button type="button" class="tk-addday" data-act="addsection">${ICONS.plus} Add section</button></section></div>`
        : `${sections.map(secHtml).join('')}${canSection ? `<button type="button" class="tk-addday tk-addsection" data-act="addsection">${ICONS.plus} Add section</button>` : ''}`}
      ${(view === 'inbox' || view === 'p') && !board && kidsHere.length ? `<section class="tk-sec tk-subcols"><h2 class="tk-sec-title"><span>Collections</span></h2><ul class="tk-list">${kidsHere.map((c) => `<li class="tk-item"><a class="tk-subcol" href="#/tasks/p/${esc(c.id)}"><span class="tk-dot" data-c="${esc(c.color || 'gray')}"></span><span>${esc(c.name)}</span><small>${tasks.open((t) => t.project_id === c.id).length || ''}</small></a></li>`).join('')}</ul></section>` : ''}
      ${view === 'f' && info.filter ? `<p class="muted small tk-filter-q"><code>${esc(info.filter.query)}</code>${mounted.filterError ? ` · <span class="tk-bad">${esc(mounted.filterError)}</span>` : ''}</p>` : ''}
      ${!total && view !== 'main' && !board && !tasks.sectionsOf(here).length ? `<div class="tk-empty muted">No tasks here yet. Type one above: try <i>Call the bank tomorrow 10am p1</i>.</div>` : ''}
    </div>`;
  mounted.sections = sections;
  mounted.dirty = false;
  wire(el);
}

// ----- View options: sort, group, list or board (per view, on this device; a collection's board
// choice is saved with the collection so it follows to other devices) -----
const SORTS = { manual: 'By hand', date: 'Date', priority: 'Priority', name: 'Name', added: 'Date added' };
const GROUPS = { section: 'Sections', none: 'None', date: 'Date', priority: 'Priority', label: 'Label' };
function viewKey(view, param) { return view === 'p' || view === 'l' || view === 'f' ? `${view}:${param}` : view; }
function viewOpts(key) {
  let o = {};
  try { o = JSON.parse(localStorage.getItem(`dogear:tk-view:${key}`) || '{}'); } catch { /* defaults */ }
  return { sort: SORTS[o.sort] ? o.sort : 'manual', group: GROUPS[o.group] ? o.group : 'section' };
}
function setViewOpts(key, o) { try { localStorage.setItem(`dogear:tk-view:${key}`, JSON.stringify(o)); } catch { /* private mode */ } }
// On a phone (and in the iPhone app) collections open as a list. The board picked for a
// collection on a big screen syncs everywhere, so phones keep their own choice instead.
const PHONE = () => { try { return matchMedia('(max-width: 640px)').matches; } catch { return false; } };
function boardShown(projectId) {
  try {
    if (PHONE()) return localStorage.getItem(`dogear:tk-board-phone:${projectId || 'inbox'}`) === '1';
    if (projectId) return tasks.projects.get(projectId)?.view === 'board';
    return localStorage.getItem('dogear:tk-board:inbox') === '1';
  } catch { return false; }
}
function setBoard(projectId, on) {
  try {
    if (PHONE()) { localStorage.setItem(`dogear:tk-board-phone:${projectId || 'inbox'}`, on ? '1' : '0'); return; }
    if (projectId) { const p = tasks.projects.get(projectId); if (p && (p.view === 'board') !== on) tasks.putProject({ ...p, view: on ? 'board' : 'list' }); return; }
    localStorage.setItem('dogear:tk-board:inbox', on ? '1' : '0');
  } catch { /* private mode */ }
}

export function sortTasks(list, sort) {
  const by = {
    manual: byPos,
    date: byDue,
    priority: (a, b) => a.priority - b.priority || byDue(a, b),
    name: (a, b) => String(a.title).localeCompare(String(b.title), undefined, { sensitivity: 'base' }) || byPos(a, b),
    added: (a, b) => (b.created_at || 0) - (a.created_at || 0),
  }[sort] || byPos;
  return [...list].sort(by);
}

export function groupTasks(list, group, sort, add = {}) {
  const d = today();
  const buckets = new Map();
  const put = (key, title, t, order) => { if (!buckets.has(key)) buckets.set(key, { title, order, tasks: [] }); buckets.get(key).tasks.push(t); };
  for (const t of list) {
    if (group === 'none') put('all', '', t, 0);
    else if (group === 'priority') put(`p${t.priority}`, PRIORITY[t.priority], t, t.priority);
    else if (group === 'label') {
      if (!(t.labels || []).length) put('~', 'No label', t, '~');
      for (const l of t.labels || []) put(`@${l}`, `@${l}`, t, l.toLowerCase());
    } else if (group === 'date') {
      if (!t.due) put('~', 'No date', t, '9999');
      else if (t.due < d && !t.done_at) put('0', 'Overdue', t, '0');
      else put(t.due, `${dueLabel(t.due, d)}${t.due > addDays(d, 1) ? '' : ` · ${parseDay(t.due).toLocaleDateString(undefined, { weekday: 'long', day: 'numeric', month: 'short' })}`}`, t, t.due);
    }
  }
  return [...buckets.values()].sort((a, b) => (a.order < b.order ? -1 : a.order > b.order ? 1 : 0))
    .map((b) => ({ title: b.title, tasks: sortTasks(b.tasks, sort), add, overdue: b.title === 'Overdue' }));
}

// Whether a collection's view (or the Inbox's, null) shows the tasks of the collections inside it.
function nestedShown(id) { try { return localStorage.getItem(`dogear:tk-nested:${id || 'inbox'}`) === '1'; } catch { return false; } }
function setNestedShown(id, on) { try { localStorage.setItem(`dogear:tk-nested:${id || 'inbox'}`, on ? '1' : '0'); } catch { /* private mode */ } }

function quickAddHtml(defaults) {
  return `<form class="tk-quick" autocomplete="off" data-defaults="${esc(JSON.stringify(defaults))}">
    <span class="tk-quick-plus">${ICONS.plus}</span>
    <input class="tk-quick-input" placeholder="Add a task: Buy milk tomorrow 5pm #Home @shops p1" aria-label="Add a task" enterkeyhint="done">
    <div class="tk-quick-chips" aria-live="polite"></div>
  </form>`;
}

function chipsFor(parsed) {
  const out = [];
  if (parsed.due) out.push(`<span class="tk-chip due${parsed.due < today() ? ' overdue' : ''}">${ICONS.calendar}${esc(dueLabel(parsed.due))}${parsed.time ? ` ${esc(timeLabel(parsed.time))}` : ''}</span>`);
  if (parsed.repeat) out.push(`<span class="tk-chip">🔁 ${esc(repeatLabel(parsed.repeat))}</span>`);
  if (parsed.deadline) out.push(`<span class="tk-chip">⚑ ${esc(dueLabel(parsed.deadline))}</span>`);
  if (parsed.duration) out.push(`<span class="tk-chip">⏱ ${esc(durationLabel(parsed.duration))}</span>`);
  if (parsed.reminders) out.push(`<span class="tk-chip">🔔 ${esc(parsed.reminders.map(reminderLabel).join(', '))}</span>`);
  if (parsed.section) out.push(`<span class="tk-chip">/ ${esc(parsed.section)}</span>`);
  if (parsed.person) out.push(`<span class="tk-chip">👤 ${esc(parsed.person)}</span>`);
  if (parsed.project) out.push(`<span class="tk-chip"># ${esc(typeof parsed.project === 'string' ? tasks.projects.get(parsed.project)?.name || '' : `${parsed.project.name} (new)`)}</span>`);
  for (const l of parsed.labels) out.push(`<span class="tk-chip">@${esc(l)}</span>`);
  if (parsed.priority < 4) out.push(`<span class="tk-chip p${parsed.priority}">P${parsed.priority}</span>`);
  return out.join('');
}

// Adds a task from quick-add text. Returns the task or null.
export function quickAdd(text, defaults = {}) {
  const parsed = parseQuick(text, { projects: tasks.projectList(true) });
  if (!parsed.title) return null;
  let project = defaults.project_id || null;
  if (parsed.project) project = typeof parsed.project === 'string' ? parsed.project : tasks.addProject(parsed.project.name).id;
  // "/Name" puts it in that section of its collection (made if it isn't there yet).
  let section = project === (defaults.project_id || null) ? defaults.section_id || null : null;
  if (parsed.section) {
    const want = parsed.section.toLowerCase();
    const hit = tasks.sectionsOf(project).find((x) => x.name.toLowerCase() === want || x.name.toLowerCase().replace(/\s+/g, '') === want.replace(/\s+/g, ''));
    section = (hit || tasks.addSection(project, parsed.section)).id;
  }
  let assignee = defaults.assignee || null;
  let title = parsed.title;
  if (parsed.person) {
    const sp = project ? tasks.projects.get(project)?.space_id : null;
    const want = parsed.person.toLowerCase();
    const hit = sp && tasks.isShared(sp) && (want === 'me' ? { id: store.user ? store.user.id : 'owner' } : (tasks.people(sp) || []).find((x) => x.name.toLowerCase().startsWith(want) || (x.email || '').toLowerCase().startsWith(want)));
    if (hit) assignee = hit.id; else title = `${title} +${parsed.person}`; // not someone here: keep the words
  }
  const t = tasks.add({
    title,
    assignee,
    deadline: parsed.deadline || defaults.deadline || null,
    duration: parsed.duration || null,
    ...(parsed.reminders ? { reminders: parsed.reminders } : {}),
    due: parsed.due || defaults.due || null,
    time: parsed.time,
    repeat: parsed.repeat,
    priority: parsed.priority,
    labels: [...new Set([...(defaults.labels || []), ...parsed.labels])],
    project_id: project,
    section_id: section,
    parent_id: defaults.parent_id || null,
  });
  return t;
}

function rowHtml(t, { view, tree, depth = 0, drag = false } = {}) {
  const d = today();
  const kids = tasks.subtasks(t.id);
  const openKids = kids.filter((k) => !k.done_at);
  const proj = t.project_id && tasks.projects.get(t.project_id);
  const meta = [];
  if (t.due) meta.push(`<span class="tk-due${t.due < d && !t.done_at ? ' overdue' : t.due === d ? ' today' : ''}">${ICONS.calendar}${esc(dueLabel(t.due, d))}${t.time ? ` ${esc(timeLabel(t.time))}${t.duration ? `–${esc(timeLabel(endTime(t.time, t.duration)))}` : ''}` : ''}</span>`);
  const wet = rainFor(t);
  if (wet) meta.push(`<span class="tk-rain" title="${esc(`${wet.rain}% chance of rain${wet.text ? ` · ${wet.text}` : ''} (BOM model) · outdoor task`)}">☔ ${wet.rain}%</span>`);
  if (t.duration && !t.time) meta.push(`<span title="Takes ${esc(durationLabel(t.duration))}">⏱ ${esc(durationLabel(t.duration))}</span>`);
  if (t.deadline) meta.push(`<span class="tk-deadline${t.deadline < d && !t.done_at ? ' overdue' : t.deadline === d ? ' today' : ''}" title="Deadline">⚑ ${esc(dueLabel(t.deadline, d))}</span>`);
  if (t.time && Array.isArray(t.reminders) && (t.reminders.length > 1 || t.reminders[0] > 0)) meta.push(`<span title="${esc(t.reminders.map(reminderLabel).join(', '))}">🔔${t.reminders.length > 1 ? ` ${t.reminders.length}` : ''}</span>`);
  if (t.assignee) meta.push(`<span class="tk-who" title="Given to ${esc(tasks.personName(tasks.spaceOfTask(t), t.assignee))}">👤 ${esc(tasks.personName(tasks.spaceOfTask(t), t.assignee))}</span>`);
  const nComments = tasks.commentsOf(t.id).length;
  if (nComments) meta.push(`<span title="Comments">💬 ${nComments}</span>`);
  if (t.repeat) meta.push(`<span title="${esc(repeatLabel(t.repeat))}">🔁</span>`);
  if (kids.length) meta.push(`<span>☑ ${kids.length - openKids.length}/${kids.length}</span>`);
  if (t.notes) meta.push('<span title="Has notes">📝</span>');
  for (const l of t.labels || []) meta.push(`<span class="tk-lab">@${esc(l)}</span>`);
  if (proj && view !== 'p') meta.push(`<span class="tk-proj" title="${esc(`Inbox › ${tasks.pathLabel(proj.id)}`)}"><span class="tk-dot" data-c="${esc(proj.color || 'gray')}"></span>${esc(tasks.pathLabel(proj.id))}</span>`);
  else if (!t.project_id && (view === 'main' || view === 'l')) meta.push('<span class="tk-proj">📥 Inbox</span>');
  const row = `<li class="tk-item${t.done_at ? ' done' : ''}" data-id="${esc(t.id)}" data-depth="${depth}" style="--depth:${depth}">
    ${drag && depth === 0 ? `<span class="tk-grip" data-grip title="Drag to move" aria-hidden="true">${ICONS.grip}</span>` : ''}
    <button type="button" class="tk-check p${t.priority}" data-act="check" aria-label="${t.done_at ? 'Mark not done' : 'Complete'}" aria-pressed="${!!t.done_at}">${ICONS.check}</button>
    <div class="tk-body" data-act="open" tabindex="0" role="button">
      <div class="tk-title">${linkify(t.title) || '<span class="muted">Untitled</span>'}</div>
      ${meta.length ? `<div class="tk-meta">${meta.join('')}</div>` : ''}
    </div>
    <button type="button" class="icon-btn small tk-more" data-act="more" aria-label="More">${ICONS.dots}</button>
  </li>`;
  if (!tree || !kids.length || depth > 4) return row;
  const show = kids.filter((k) => mounted.showDone || !k.done_at);
  return row + show.map((k) => rowHtml(k, { view, tree, depth: depth + 1, drag })).join('');
}

function endTime(time, mins) {
  const [hh, mm] = time.split(':').map(Number);
  const m = (hh * 60 + mm + mins) % 1440;
  return `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;
}
export function durationLabel(m) { return m >= 60 ? `${Math.floor(m / 60)} h${m % 60 ? ` ${m % 60} min` : ''}` : `${m} min`; }
export function reminderLabel(m) { return m === 0 ? 'At the time' : m % 1440 === 0 ? `${m / 1440} day${m === 1440 ? '' : 's'} before` : m % 60 === 0 ? `${m / 60} h before` : `${m} min before`; }
const REMINDER_CHOICES = [0, 5, 10, 15, 30, 60, 120, 1440];
const DURATIONS = [15, 30, 45, 60, 90, 120, 180, 240];

function linkify(text) {
  return esc(text).replace(/https?:\/\/[^\s<]+[^\s<.,;:!?)"']/g, (u) => `<a href="${u}" target="_blank" rel="noopener noreferrer">${u.replace(/^https?:\/\/(www\.)?/, '').slice(0, 40)}</a>`);
}

function completeWithUndo(id) {
  const t = tasks.tasks.get(id);
  if (!t) return;
  if (t.done_at) { tasks.complete(id, false); return; }
  if (navigator.vibrate) navigator.vibrate(10);
  const res = tasks.complete(id, true);
  const msg = res.moved ? `Next: ${dueLabel(res.moved)}` : 'Done';
  toast(msg, { action: 'Undo', onAction: () => { tasks.put({ ...res.before }); if (res.log) tasks.unlog(res.log); }, ms: 5000 });
}

function wire(el) {
  const form = $('.tk-quick', el);
  const input = $('.tk-quick-input', form);
  const chips = $('.tk-quick-chips', form);
  const defaults = JSON.parse(form.dataset.defaults || '{}');
  input.addEventListener('input', () => { chips.innerHTML = chipsFor(parseQuick(input.value, { projects: tasks.projectList(true) })); });
  input.addEventListener('blur', () => { if (mounted && mounted.dirty) setTimeout(() => { if (document.activeElement !== input) render(); }, 0); });
  form.addEventListener('submit', (e) => {
    e.preventDefault();
    const t = quickAdd(input.value, defaults);
    if (!t) return;
    input.value = '';
    chips.innerHTML = '';
    render();
    $('.tk-quick-input', mounted.el).focus();
  });
  el.onclick = (e) => {
    const btn = e.target.closest('[data-act]');
    if (!btn || e.target.closest('a[href^="http"]')) return;
    const li = btn.closest('.tk-item');
    const id = li && li.dataset.id;
    const act = btn.dataset.act;
    if (act === 'check' && id) completeWithUndo(id);
    if (act === 'open' && id) openTask(id);
    if (act === 'more' && id) taskMenu(btn, id);
    if (act === 'showdone') { mounted.showDone = !mounted.showDone; render(); }
    if (act === 'nested') { const id = mounted.view === 'p' ? mounted.param : null; setNestedShown(id, !nestedShown(id)); render(); }
    if (act === 'reschedule') {
      const d = today();
      for (const t of tasks.open((x) => (x.due || x.deadline) && (x.due || x.deadline) < d)) tasks.update(t.id, { due: d });
      toast('Moved to today');
    }
    if (act === 'addin') {
      const add = JSON.parse(btn.dataset.defaults || '{}');
      const sec = add.section_id && tasks.sections.get(add.section_id);
      const f = h(`<form class="tk-quick inline" autocomplete="off"><input class="tk-quick-input" placeholder="${esc(add.due ? `Task for ${dueLabel(add.due)}` : sec ? `Task in ${sec.name}` : 'New task')}" aria-label="New task"></form>`);
      btn.replaceWith(f);
      const i = $('input', f);
      i.focus();
      f.addEventListener('submit', (ev) => {
        ev.preventDefault();
        if (!quickAdd(i.value, add)) return;
        // Show the new task at once (the list doesn't redraw while a box has the cursor), then
        // open the same box again for the next one.
        const sec = f.closest('[data-sec]')?.dataset.sec;
        render();
        const again = sec != null && $(`[data-sec="${sec}"] [data-act="addin"]`, mounted.el);
        if (again) again.click();
      });
      i.addEventListener('blur', () => { if (!i.value) render(); });
    }
    if (act === 'addsection') {
      promptDialog('New section', { label: 'Name', ok: 'Add section' }).then((name) => { if (name && name.trim()) tasks.addSection(mounted.view === 'p' ? mounted.param : null, name.trim()); });
    }
    if (act === 'secmenu') sectionMenu(btn, btn.dataset.section);
    if (act === 'viewmenu') viewMenu(btn);
    if (act === 'phonemenu') phoneMenu(btn, el);
    if (act === 'editfilter') filterDialog(tasks.filters.get(btn.dataset.filter));
    if (act === 'projectmenu') projectMenu(btn, mounted.param);
  };
  el.onpointerdown = (e) => {
    const grip = e.target.closest('[data-grip]');
    if (grip && e.button === 0) { startDrag(e, grip.closest('.tk-item')); return; }
    // On a touch screen, press and hold a task to pick it up (the handles are hidden there).
    const li = e.pointerType === 'touch' && !e.target.closest('button') && e.target.closest('.tk-item');
    if (li && li.querySelector(':scope > [data-grip]')) holdToDrag(e, li);
  };
  el.onkeydown = (e) => {
    if (e.target.matches('.tk-body') && (e.key === 'Enter' || e.key === ' ')) { e.preventDefault(); openTask(e.target.closest('.tk-item').dataset.id); }
  };
}

function sectionMenu(anchor, id) {
  const sec = tasks.sections.get(id);
  if (!sec) return;
  const list = tasks.sectionsOf(sec.project_id);
  const i = list.findIndex((x) => x.id === id);
  const swap = (j) => {
    // Moves the section one place up or down.
    const other = list[j];
    if (!other) return;
    const [a, b] = j < i ? [list[j - 1], other] : [other, list[j + 1]];
    tasks.putSection({ ...sec, pos: posBetween(a ? a.pos : '', b ? b.pos : '') });
  };
  menu(anchor, [
    { label: 'Rename…', icon: '✏️', onClick: async () => { const name = await promptDialog('Rename section', { value: sec.name }); if (name && name.trim()) tasks.putSection({ ...sec, name: name.trim() }); } },
    { label: 'Add section below…', icon: ICONS.plus, onClick: async () => { const name = await promptDialog('New section', { label: 'Name', ok: 'Add section' }); if (name && name.trim()) tasks.addSection(sec.project_id, name.trim(), id); } },
    ...(i > 0 ? [{ label: 'Move up', icon: '↑', onClick: () => swap(i - 1) }] : []),
    ...(i < list.length - 1 ? [{ label: 'Move down', icon: '↓', onClick: () => swap(i + 1) }] : []),
    '-',
    { label: 'Delete section…', icon: ICONS.trash, danger: true, onClick: async () => {
      const n = tasks.list((t) => t.section_id === id).length;
      if (!(await confirmDialog(`Delete "${sec.name}"?`, n ? `Its ${n} task(s) are deleted too. This can't be undone.` : 'This can\'t be undone.', { ok: 'Delete', danger: true }))) return;
      tasks.removeSection(id);
    } },
  ]);
}

function viewMenu(anchor) {
  const { view, param } = mounted;
  const key = viewKey(view, param);
  const o = viewOpts(key);
  const here = view === 'p' ? param : null;
  const canBoard = view === 'p' || view === 'inbox';
  if (view === 'f') {
    menu(anchor, [{ label: 'Sort by', icon: '↕', submenu: () => Object.entries(SORTS).filter(([k]) => k !== 'manual').map(([k, label]) => ({ label, checked: (o.sort === 'manual' ? 'date' : o.sort) === k, onClick: () => { setViewOpts(key, { ...o, sort: k }); render(); } })) }]);
    return;
  }
  menu(anchor, [
    ...(canBoard ? [
      { label: 'List', icon: '☰', checked: !boardShown(here), onClick: () => { setBoard(here, false); render(); } },
      { label: 'Board', icon: '▦', checked: boardShown(here), onClick: () => { setBoard(here, true); setViewOpts(key, { ...o, group: 'section' }); render(); } },
      '-',
    ] : []),
    { label: 'Sort by', icon: '↕', submenu: () => Object.entries(SORTS).filter(([k]) => view !== 'l' || k !== 'manual').map(([k, label]) => ({ label, checked: o.sort === k, onClick: () => { setViewOpts(key, { ...o, sort: k }); render(); } })) },
    { label: 'Group by', icon: '▤', submenu: () => Object.entries(GROUPS).filter(([k]) => view !== 'l' || k !== 'section').map(([k, label]) => ({ label: k === 'section' && view === 'l' ? 'None' : label, checked: o.group === k, onClick: () => { setViewOpts(key, { ...o, group: k }); if (k !== 'section') setBoard(here, false); render(); } })) },
  ]);
}

// On a phone the header buttons fold into one menu, like the view options in phone to-do apps.
function phoneMenu(anchor, el) {
  const items = [...el.querySelectorAll('.tk-head-tools > .btn')].map((b) => ({
    label: b.dataset.act === 'viewmenu' ? 'View, sort and group…' : b.textContent.replace('▾', '').trim(),
    onClick: () => setTimeout(() => (b.dataset.act === 'viewmenu' ? viewMenu(anchor) : b.click())),
  }));
  if (items.length) menu(anchor, items);
}

function holdToDrag(e, li) {
  const x0 = e.clientX, y0 = e.clientY;
  let last = e;
  const stop = () => {
    clearTimeout(timer);
    removeEventListener('pointermove', move);
    removeEventListener('pointerup', stop);
    removeEventListener('pointercancel', stop);
    removeEventListener('scroll', stop, true);
  };
  const move = (ev) => { last = ev; if (Math.abs(ev.clientX - x0) > 8 || Math.abs(ev.clientY - y0) > 8) stop(); };
  const timer = setTimeout(() => {
    stop();
    if (navigator.vibrate) navigator.vibrate(10);
    // The finger lifting after the drag must not also open the task.
    const swallow = (ev) => { ev.stopPropagation(); ev.preventDefault(); };
    addEventListener('pointerup', () => {
      addEventListener('click', swallow, { capture: true, once: true });
      setTimeout(() => removeEventListener('click', swallow, true), 400);
    }, { once: true });
    startDrag({ clientX: last.clientX, clientY: last.clientY, preventDefault() {} }, li);
  }, 420);
  addEventListener('pointermove', move);
  addEventListener('pointerup', stop);
  addEventListener('pointercancel', stop);
  addEventListener('scroll', stop, true);
}

// ----- Drag and drop (mouse, pen and touch): grab a task by its handle and drop it into a
// list. Its place, section, collection or day follow where it lands. -----
function startDrag(e, li) {
  if (!li) return;
  e.preventDefault();
  const id = li.dataset.id;
  const rect = li.getBoundingClientRect();
  const offX = e.clientX - rect.left;
  const offY = e.clientY - rect.top;
  const ghost = li.cloneNode(true);
  ghost.classList.add('tk-ghost');
  Object.assign(ghost.style, { width: `${rect.width}px`, left: '0px', top: '0px', transform: `translate(${rect.left}px, ${rect.top}px)` });
  document.body.append(ghost);
  li.classList.add('tk-dragging');
  const kids = [];
  for (let n = li.nextElementSibling; n && Number(n.dataset.depth) > 0; n = n.nextElementSibling) { n.classList.add('tk-dragging'); kids.push(n); }
  const marker = h('<li class="tk-drop-marker" aria-hidden="true"></li>');
  let target = null;
  const move = (ev) => {
    ghost.style.transform = `translate(${ev.clientX - offX}px, ${ev.clientY - offY}px)`;
    const under = document.elementFromPoint(ev.clientX, ev.clientY);
    const ul = under && (under.closest('.tk-list[data-zone]') || under.closest('.tk-sec, .tk-column')?.querySelector('.tk-list[data-zone]'));
    if (!ul) { marker.remove(); target = null; return; }
    const items = [...ul.querySelectorAll(':scope > .tk-item[data-depth="0"]')].filter((x) => x !== li);
    const before = items.find((x) => { const r = x.getBoundingClientRect(); return ev.clientY < r.top + r.height / 2; }) || null;
    ul.insertBefore(marker, before);
    target = { ul, before };
    // Scroll near the edges of the window.
    if (ev.clientY < 60) window.scrollBy(0, -12); else if (ev.clientY > innerHeight - 60) window.scrollBy(0, 12);
  };
  const end = (ev) => {
    removeEventListener('pointermove', move);
    removeEventListener('pointerup', end);
    removeEventListener('pointercancel', end);
    ghost.remove();
    marker.remove();
    li.classList.remove('tk-dragging');
    kids.forEach((k) => k.classList.remove('tk-dragging'));
    if (!target || ev.type === 'pointercancel') return;
    const zone = JSON.parse(target.ul.dataset.zone || '{}');
    const order = [...target.ul.querySelectorAll(':scope > .tk-item[data-depth="0"]')].filter((x) => x !== li).map((x) => tasks.tasks.get(x.dataset.id)).filter(Boolean);
    const at = target.before ? order.findIndex((t) => t.id === target.before.dataset.id) : order.length;
    const prev = order[at - 1];
    const next = order[at];
    let pos = posBetween(prev ? prev.pos : '', next ? next.pos : '');
    if (prev && next && !(prev.pos < next.pos)) pos = posBetween(prev.pos, ''); // lists sorted by date may not be in position order
    const fields = { pos };
    if ('due' in zone) fields.due = zone.due;
    if ('project_id' in zone) fields.project_id = zone.project_id;
    if ('section_id' in zone) fields.section_id = zone.section_id;
    tasks.update(id, fields);
    // Subtasks go along to the same collection and section.
    if ('project_id' in zone || 'section_id' in zone) for (const k of tasks.subtasks(id, true)) tasks.update(k.id, { project_id: fields.project_id ?? k.project_id, section_id: fields.section_id ?? null });
  };
  // Touch: keep the page from scrolling (which would cancel the drag) while a task is held.
  const still = (ev) => ev.preventDefault();
  document.addEventListener('touchmove', still, { passive: false });
  const done = () => { document.removeEventListener('touchmove', still); removeEventListener('pointerup', done); removeEventListener('pointercancel', done); };
  addEventListener('pointerup', done);
  addEventListener('pointercancel', done);
  addEventListener('pointermove', move);
  addEventListener('pointerup', end);
  addEventListener('pointercancel', end);
}

function taskMenu(anchor, id) {
  const t = tasks.tasks.get(id);
  const d = today();
  menu(anchor, [
    { label: 'Today', icon: '📅', onClick: () => tasks.update(id, { due: d }) },
    { label: 'Tomorrow', icon: '🌅', onClick: () => tasks.update(id, { due: addDays(d, 1) }) },
    { label: 'Next week', icon: '➡️', onClick: () => tasks.update(id, { due: addDays(d, 7 - ((parseDay(d).getDay() + 6) % 7)) }) },
    { label: 'No date', icon: '⊘', onClick: () => tasks.update(id, { due: null, time: null, repeat: null }) },
    '-',
    { label: 'Priority', icon: '🚩', submenu: () => [1, 2, 3, 4].map((n) => ({ label: PRIORITY[n], checked: t.priority === n, onClick: () => tasks.update(id, { priority: n }) })) },
    { label: 'Move to', icon: '#', submenu: () => [{ label: 'Inbox', checked: !t.project_id, onClick: () => moveTask(id, null) },
      ...tasks.flatTree().map(({ p, depth }) => ({ label: `${'\u2003'.repeat(depth)}${p.name}`, checked: t.project_id === p.id, onClick: () => moveTask(id, p.id) }))] },
    { label: 'Add subtask', icon: ICONS.plus, onClick: () => openTask(id, { focusSub: true }) },
    { label: 'Duplicate', icon: ICONS.copy, onClick: () => tasks.add({ ...t, id: undefined, done_at: null, pos: undefined, created_at: Date.now() }) },
    '-',
    { label: 'Delete', icon: ICONS.trash, danger: true, onClick: () => deleteWithUndo(id) },
  ]);
}

// A task and its subtasks go to another collection together.
function moveTask(id, projectId) {
  tasks.update(id, { project_id: projectId });
  for (const k of tasks.subtasks(id, true)) tasks.update(k.id, { project_id: projectId });
}

function deleteWithUndo(id) {
  const removed = tasks.remove(id);
  closeDetail();
  toast(removed.length > 1 ? `Deleted with ${removed.length - 1} subtask(s)` : 'Task deleted', { action: 'Undo', onAction: () => tasks.restore(removed), ms: 6000 });
}

function projectMenu(anchor, id) {
  const p = tasks.projects.get(id);
  if (!p) return;
  menu(anchor, [
    { label: p.fav ? 'Remove from favourites' : 'Add to favourites', icon: '★', onClick: () => tasks.putProject({ ...p, fav: p.fav ? 0 : 1 }) },
    { label: 'Add section…', icon: '▤', onClick: async () => { const name = await promptDialog('New section', { label: 'Name', ok: 'Add section' }); if (name && name.trim()) tasks.addSection(id, name.trim()); } },
    { label: 'New collection inside…', icon: ICONS.plus, onClick: () => newProject(id) },
    { label: 'Move into', icon: '↳', submenu: () => [{ label: '📥 Inbox (top level)', checked: !p.parent_id, onClick: () => tasks.moveProject(id, null) },
      ...tasks.flatTree().filter(({ p: c }) => !tasks.pathOf(c.id).includes(id)).map(({ p: c, depth }) => ({ label: `${'\u2003'.repeat(depth)}${c.name}`, checked: p.parent_id === c.id, onClick: () => tasks.moveProject(id, c.id) }))] },
    { label: 'Rename…', icon: '✏️', onClick: async () => { const name = await promptDialog('Rename collection', { value: p.name }); if (name && name.trim()) tasks.putProject({ ...p, name: name.trim() }); } },
    { label: 'Colour', icon: '🎨', submenu: () => COLORS.map((c) => ({ label: c[0].toUpperCase() + c.slice(1), icon: `<span class="tk-dot" data-c="${c}"></span>`, checked: p.color === c, onClick: () => tasks.putProject({ ...p, color: c }) })) },
    { label: 'Duplicate', icon: ICONS.copy, onClick: () => { const copy = duplicateCollection(id); if (copy) location.hash = `#/tasks/p/${copy}`; } },
    { label: 'Export as CSV', icon: '⬇', onClick: () => downloadCsv(id) },
    { label: 'Import from CSV…', icon: '⬆', onClick: () => pickCsv(id) },
    { label: p.archived ? 'Unarchive' : 'Archive', icon: '🗄️', onClick: () => { tasks.putProject({ ...p, archived: p.archived ? 0 : 1 }); if (!p.archived) location.hash = '#/tasks/inbox'; } },
    '-',
    { label: 'Delete collection…', icon: ICONS.trash, danger: true, onClick: async () => {
      const below = new Set(tasks.below(id));
      const n = tasks.list((t) => below.has(t.project_id)).length;
      const inside = below.size - 1;
      const what = [inside && `${inside} collection(s) inside it`, n && `${n} task(s)`].filter(Boolean).join(' and ');
      if (!(await confirmDialog(`Delete "${p.name}"?`, what ? `Its ${what} are deleted too. This can't be undone.` : 'This can\'t be undone.', { ok: 'Delete', danger: true }))) return;
      tasks.removeProject(id);
      location.hash = '#/tasks/inbox';
    } },
  ]);
}

// ---------- Task details ----------
let detail = null;

function closeDetail() {
  if (!detail) return;
  const d = detail;
  detail = null;
  d.save();
  d.el.close();
}

export function openTask(id, { focusSub = false } = {}) {
  const t = tasks.tasks.get(id);
  if (!t) return;
  if (detail) closeDetail();
  const el = h(`<dialog class="de-dialog tk-detail" aria-label="Task">
    <div class="tk-detail-top">
      <button type="button" class="tk-check p${t.priority}" data-act="check" aria-label="Complete">${ICONS.check}</button>
      <textarea class="tk-d-title" rows="1" maxlength="1000" aria-label="Task"></textarea>
      <button type="button" class="icon-btn small" data-act="close" aria-label="Close">${ICONS.close}</button>
    </div>
    <textarea class="tk-d-notes" rows="3" placeholder="Notes" aria-label="Notes"></textarea>
    <div class="tk-d-grid">
      <label>Date<input type="date" class="tk-d-due"></label>
      <label>Time<input type="time" class="tk-d-time"></label>
      <label>Repeat<select class="tk-d-repeat"><option value="">Doesn't repeat</option>${REPEATS.map((r) => `<option value="${r}">${repeatLabel(r)}</option>`).join('')}</select></label>
      <label>Priority<select class="tk-d-priority">${[1, 2, 3, 4].map((n) => `<option value="${n}">${PRIORITY[n]}</option>`).join('')}</select></label>
      <label>Collection<select class="tk-d-project"><option value="">📥 Inbox</option>${tasks.flatTree().map(({ p, depth }) => `<option value="${esc(p.id)}">${'\u00a0\u00a0\u00a0'.repeat(depth)}${esc(p.name)}</option>`).join('')}</select></label>
      <label>Labels<input class="tk-d-labels" placeholder="shops, work"></label>
      <label class="tk-d-whowrap" hidden>Given to<select class="tk-d-who"></select></label>
      <label>Deadline<input type="date" class="tk-d-deadline"></label>
      <label>Takes<select class="tk-d-duration"><option value="">No set time</option>${DURATIONS.map((m) => `<option value="${m}">${durationLabel(m)}</option>`).join('')}</select></label>
    </div>
    <div class="tk-d-remind"><span class="muted small">Reminders</span><span class="tk-d-remind-chips"></span></div>
    <h3 class="tk-d-h">Subtasks</h3>
    <ul class="tk-list tk-d-subs"></ul>
    <form class="tk-quick inline tk-d-addsub" autocomplete="off"><span class="tk-quick-plus">${ICONS.plus}</span><input placeholder="Add a subtask" aria-label="Add a subtask"></form>
    <h3 class="tk-d-h">Comments</h3>
    <ul class="tk-comments"></ul>
    <form class="tk-d-addcomment" autocomplete="off"><textarea rows="2" placeholder="Add a comment" aria-label="Add a comment"></textarea><button class="btn small" type="submit">Comment</button></form>
    <div class="tk-d-foot muted small"><span class="tk-d-when"></span><button type="button" class="btn small danger" data-act="delete">${ICONS.trash} Delete</button></div>
  </dialog>`);
  document.body.append(el);
  const q = (s) => $(s, el);
  const fill = () => {
    const cur = tasks.tasks.get(id);
    if (!cur) { closeDetail(); return; }
    if (document.activeElement !== q('.tk-d-title')) q('.tk-d-title').value = cur.title;
    if (document.activeElement !== q('.tk-d-notes')) q('.tk-d-notes').value = cur.notes || '';
    q('.tk-d-due').value = cur.due || '';
    q('.tk-d-time').value = cur.time || '';
    q('.tk-d-time').disabled = !cur.due;
    const rep = q('.tk-d-repeat');
    if (cur.repeat && !REPEATS.includes(cur.repeat) && !rep.querySelector(`option[value="${cur.repeat}"]`)) rep.append(h(`<option value="${esc(cur.repeat)}">${esc(repeatLabel(cur.repeat))}</option>`));
    rep.value = cur.repeat || '';
    q('.tk-d-priority').value = String(cur.priority);
    q('.tk-d-project').value = cur.project_id || '';
    q('.tk-d-deadline').value = cur.deadline || '';
    const sp = tasks.spaceOfTask(cur);
    const shared = tasks.isShared(sp);
    q('.tk-d-whowrap').hidden = !shared;
    if (shared) {
      const people = tasks.people(sp) || [];
      const me = store.user ? store.user.id : 'owner';
      const opts = [{ id: '', name: 'Nobody' }, ...people.map((x) => ({ ...x, name: x.id === me ? `Me (${x.name})` : x.name }))];
      if (cur.assignee && !opts.some((x) => x.id === cur.assignee)) opts.push({ id: cur.assignee, name: 'Someone' });
      q('.tk-d-who').innerHTML = opts.map((x) => `<option value="${esc(x.id)}">${esc(x.name)}</option>`).join('');
      q('.tk-d-who').value = cur.assignee || '';
    }
    const dur = q('.tk-d-duration');
    if (cur.duration && !dur.querySelector(`option[value="${cur.duration}"]`)) dur.append(h(`<option value="${cur.duration}">${esc(durationLabel(cur.duration))}</option>`));
    dur.value = cur.duration ? String(cur.duration) : '';
    const mins = Array.isArray(cur.reminders) ? cur.reminders : [0];
    q('.tk-d-remind-chips').innerHTML = cur.time
      ? [...new Set([...REMINDER_CHOICES, ...mins])].sort((a, b) => a - b).map((m) => `<button type="button" class="tk-chip tk-remind${mins.includes(m) ? ' on' : ''}" data-act="remind" data-remind="${m}" aria-pressed="${mins.includes(m)}">${esc(reminderLabel(m))}</button>`).join('')
      : '<span class="muted small">Give the task a time to get reminders.</span>';
    const me = store.user ? store.user.id : 'owner';
    const owner = store.isOwner !== false;
    q('.tk-comments').innerHTML = tasks.commentsOf(id).map((c) => `<li data-comment="${esc(c.id)}"><div class="tk-c-head"><b>${esc(c.user_id === me ? 'You' : c.author || 'Someone')}</b> <span class="muted small">${esc(new Date(c.created_at).toLocaleString(undefined, { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' }))}</span>${c.user_id === me || owner ? `<button type="button" class="icon-btn tiny" data-act="delcomment" aria-label="Delete comment">${ICONS.trash}</button>` : ''}</div><div class="tk-c-body">${linkify(c.body).replace(/\n/g, '<br>')}</div></li>`).join('');
    if (document.activeElement !== q('.tk-d-labels')) q('.tk-d-labels').value = (cur.labels || []).join(', ');
    const top = q('.tk-detail-top .tk-check');
    top.className = `tk-check p${cur.priority}`;
    top.setAttribute('aria-pressed', String(!!cur.done_at));
    el.classList.toggle('done', !!cur.done_at);
    q('.tk-d-subs').innerHTML = tasks.subtasks(id).map((k) => rowHtml(k, { view: 'sub' })).join('');
    q('.tk-d-when').textContent = `Added ${new Date(cur.created_at).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' })}${cur.done_at ? ` · done ${new Date(cur.done_at).toLocaleDateString(undefined, { day: 'numeric', month: 'short' })}` : ''}`;
    autosize(q('.tk-d-title'));
  };
  const save = () => {
    const cur = tasks.tasks.get(id);
    if (!cur) return;
    const title = q('.tk-d-title').value.replace(/\n/g, ' ').trim();
    const notes = q('.tk-d-notes').value;
    const labels = [...new Set(q('.tk-d-labels').value.split(',').map((x) => x.trim().replace(/^@/, '')).filter(Boolean))];
    if (title !== cur.title || notes !== (cur.notes || '') || labels.join(',') !== (cur.labels || []).join(',')) tasks.update(id, { title: title || cur.title, notes, labels });
  };
  detail = { el, id, save, fill };
  const onChange = () => { if (detail && detail.id === id) fill(); };
  tasks.addEventListener('change', onChange);
  el.addEventListener('close', () => { tasks.removeEventListener('change', onChange); save(); el.remove(); if (detail && detail.id === id) detail = null; });
  el.addEventListener('change', (e) => {
    const cur = tasks.tasks.get(id);
    if (!cur) return;
    if (e.target.matches('.tk-d-due')) {
      const due = e.target.value || null;
      tasks.update(id, { due, ...(due ? {} : { time: null, repeat: null }) });
    }
    if (e.target.matches('.tk-d-time')) tasks.update(id, { time: e.target.value || null });
    if (e.target.matches('.tk-d-repeat')) tasks.update(id, { repeat: e.target.value || null, due: cur.due || (e.target.value ? today() : null) });
    if (e.target.matches('.tk-d-priority')) tasks.update(id, { priority: Number(e.target.value) });
    if (e.target.matches('.tk-d-deadline')) tasks.update(id, { deadline: e.target.value || null });
    if (e.target.matches('.tk-d-who')) tasks.update(id, { assignee: e.target.value || null });
    if (e.target.matches('.tk-d-duration')) tasks.update(id, { duration: e.target.value ? Number(e.target.value) : null });
    if (e.target.matches('.tk-d-project')) {
      const project_id = e.target.value || null;
      tasks.update(id, { project_id });
      for (const k of tasks.subtasks(id, true)) tasks.update(k.id, { project_id });
    }
    if (e.target.matches('.tk-d-labels, .tk-d-title, .tk-d-notes')) save();
  });
  q('.tk-d-title').addEventListener('input', (e) => autosize(e.target));
  q('.tk-d-title').addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); save(); q('.tk-d-notes').focus(); } });
  q('.tk-d-addcomment').addEventListener('submit', (e) => {
    e.preventDefault();
    const ta = $('textarea', e.target);
    if (ta.value.trim()) { tasks.addComment(id, ta.value.trim()); ta.value = ''; }
  });
  q('.tk-d-addcomment textarea').addEventListener('keydown', (e) => { if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) { e.preventDefault(); q('.tk-d-addcomment').requestSubmit(); } });
  q('.tk-d-addsub').addEventListener('submit', (e) => {
    e.preventDefault();
    const i = $('input', e.target);
    const cur = tasks.tasks.get(id);
    if (quickAdd(i.value, { parent_id: id, project_id: cur.project_id })) i.value = '';
  });
  el.addEventListener('click', (e) => {
    if (e.target === el) { closeDetail(); return; } // the backdrop
    const btn = e.target.closest('[data-act]');
    if (!btn) return;
    const sub = btn.closest('.tk-item');
    if (btn.dataset.act === 'close') closeDetail();
    if (btn.dataset.remind != null) {
      const cur = tasks.tasks.get(id);
      const m = Number(btn.dataset.remind);
      const now = Array.isArray(cur.reminders) ? cur.reminders : [0];
      const next = now.includes(m) ? now.filter((x) => x !== m) : [...now, m].sort((a, b) => a - b).slice(-5);
      tasks.update(id, { reminders: next });
    }
    if (btn.dataset.act === 'delcomment') { const li = btn.closest('[data-comment]'); if (li) tasks.removeComment(li.dataset.comment); }
    if (btn.dataset.act === 'delete' && !sub) deleteWithUndo(id);
    if (btn.dataset.act === 'check') completeWithUndo(sub ? sub.dataset.id : id);
    if (btn.dataset.act === 'open' && sub) openTask(sub.dataset.id);
    if (btn.dataset.act === 'more' && sub) taskMenu(btn, sub.dataset.id);
  });
  fill();
  el.showModal();
  autosize(q('.tk-d-title'));
  if (focusSub) $('input', q('.tk-d-addsub')).focus();
  else q('.tk-d-title').focus();
}

function autosize(t) { if (!t.isConnected || !t.offsetParent) return; t.style.height = 'auto'; t.style.height = `${Math.max(28, t.scrollHeight)}px`; }

// Alt+T from anywhere: a small quick-add box.
export function quickAddDialog(defaults = {}) {
  const el = h(`<dialog class="de-dialog tk-quickdlg" aria-label="Add a task"><form class="tk-quick" autocomplete="off">
    <span class="tk-quick-plus">${ICONS.plus}</span><input class="tk-quick-input" placeholder="Buy milk tomorrow 5pm #Home @shops p1" aria-label="Add a task" enterkeyhint="done">
    <div class="tk-quick-chips"></div></form><p class="muted small">Enter adds it. Dates, times, <b>#project</b>, <b>@label</b>, <b>p1</b> to <b>p4</b> and <b>every week</b> are read from the text.</p></dialog>`);
  document.body.append(el);
  const input = $('input', el);
  const chips = $('.tk-quick-chips', el);
  input.addEventListener('input', () => { chips.innerHTML = chipsFor(parseQuick(input.value, { projects: tasks.projectList(true) })); });
  $('form', el).addEventListener('submit', (e) => {
    e.preventDefault();
    const t = quickAdd(input.value, defaults);
    if (!t) return;
    el.close();
    toast(`Added to ${t.project_id ? tasks.pathLabel(t.project_id) || 'a collection' : 'Inbox'}${t.due ? `, ${dueLabel(t.due)}` : ''}`, { action: 'Open', onAction: () => openTask(t.id) });
  });
  el.addEventListener('click', (e) => { if (e.target === el) el.close(); });
  el.addEventListener('close', () => el.remove());
  el.showModal();
  input.focus();
}


// ---------- Saved filters ----------
const FILTER_EXAMPLES = [
  ['Due soon, important', '(today | overdue | tomorrow) & (p1 | p2)'],
  ['Waiting on others', '@waiting'],
  ['This week at work', 'next 7 days & ##Work'],
  ['No date yet', 'no date & !subtask'],
  ['Deadlines coming', 'deadline & !deadline after: next week'],
];

function renderFilters(el) {
  const list = tasks.filterList();
  el.innerHTML = `<div class="de-panel tk-panel">
    <header class="tk-head"><h1><span>⧩</span> Filters</h1><div class="tk-head-tools"><button type="button" class="btn primary small" data-act="newfilter">${ICONS.plus} New filter</button></div></header>
    <ul class="tk-filters">${list.map((f) => `<li><a href="#/tasks/f/${esc(f.id)}"><span class="tk-dot" data-c="${esc(f.color || 'blue')}"></span><b>${esc(f.name)}</b> <code class="muted small">${esc(f.query)}</code></a>
      <span class="muted small">${countFor(f)}</span>
      <button type="button" class="icon-btn small" data-act="favfilter" data-filter="${esc(f.id)}" aria-pressed="${!!f.fav}" title="${f.fav ? 'Remove from the sidebar' : 'Show in the sidebar'}">${f.fav ? '★' : '☆'}</button>
      <button type="button" class="icon-btn small" data-act="editfilter" data-filter="${esc(f.id)}" aria-label="Edit">✏️</button></li>`).join('') || '<li class="muted">No filters yet. Make one, or start from an example below.</li>'}</ul>
    <h2 class="tk-sec-title"><span>Examples</span></h2>
    <ul class="tk-filters">${FILTER_EXAMPLES.map(([n, q]) => `<li><span><b>${esc(n)}</b> <code class="muted small">${esc(q)}</code></span><button type="button" class="btn ghost small" data-act="usefilter" data-name="${esc(n)}" data-query="${esc(q)}">Use</button></li>`).join('')}</ul>
    <h2 class="tk-sec-title"><span>How to write one</span></h2>
    <div class="muted small tk-filter-help">
      <p><code>today</code> <code>tomorrow</code> <code>overdue</code> <code>no date</code> <code>next 7 days</code> <code>due before: fri</code> <code>due after: today</code> <code>date: 24 dec</code></p>
      <p><code>p1</code> to <code>p4</code> · <code>@label</code> (<code>@work*</code> for any starting with work) · <code>no labels</code> · <code>#Collection</code> · <code>##Collection</code> (and the ones inside it) · <code>#Inbox</code> · <code>/Section</code></p>
      <p><code>deadline</code> · <code>deadline before: next week</code> · <code>recurring</code> · <code>subtask</code> · <code>no time</code> · <code>search: invoice</code> · <code>assigned to: me</code> · <code>unassigned</code></p>
      <p>Join with <code>&amp;</code> (and), <code>|</code> (or), <code>!</code> (not) and brackets. A comma shows separate lists: <code>today, @waiting</code>.</p>
    </div></div>`;
  el.onclick = (e) => {
    const b = e.target.closest('[data-act]');
    if (!b) return;
    const f = b.dataset.filter && tasks.filters.get(b.dataset.filter);
    if (b.dataset.act === 'newfilter') filterDialog(null);
    if (b.dataset.act === 'editfilter') filterDialog(f);
    if (b.dataset.act === 'favfilter' && f) tasks.putFilter({ ...f, fav: f.fav ? 0 : 1 });
    if (b.dataset.act === 'usefilter') filterDialog(null, { name: b.dataset.name, query: b.dataset.query });
  };
}

function countFor(f) {
  try {
    const ctx = { projects: tasks.projects, sections: tasks.sections, me: store.user ? store.user.id : 'owner' };
    const lists = filterLists(f.query);
    const n = tasks.open((t) => lists.some((l) => l.test(t, ctx))).length;
    return `${n} task${n === 1 ? '' : 's'}`;
  } catch { return 'needs fixing'; }
}

function filterDialog(f, preset = {}) {
  const d = h(`<dialog class="de-dialog tk-filterdlg"><form method="dialog">
    <h2>${f ? 'Edit filter' : 'New filter'}</h2>
    <label class="field">Name<input name="name" required maxlength="120"></label>
    <label class="field">Query<input name="query" required maxlength="500" placeholder="today | overdue" spellcheck="false" autocomplete="off"></label>
    <p class="small tk-filter-check muted"></p>
    <label class="field">Colour<select name="color">${COLORS.map((c) => `<option value="${c}">${c[0].toUpperCase() + c.slice(1)}</option>`).join('')}</select></label>
    <label class="de-check"><input type="checkbox" name="fav"> Show in the sidebar</label>
    <div class="de-dialog-actions">${f ? `<button type="button" class="btn danger" data-del>Delete</button>` : ''}<span style="flex:1"></span><button class="btn" value="cancel">Cancel</button><button class="btn primary" value="ok">${f ? 'Save' : 'Make filter'}</button></div>
  </form></dialog>`);
  document.body.append(d);
  const form = $('form', d);
  form.name.value = f ? f.name : preset.name || '';
  form.query.value = f ? f.query : preset.query || '';
  form.color.value = f ? f.color || 'blue' : 'blue';
  form.fav.checked = f ? !!f.fav : true;
  const check = () => {
    const out = $('.tk-filter-check', d);
    try {
      const ctx = { projects: tasks.projects, sections: tasks.sections, me: store.user ? store.user.id : 'owner' };
      const lists = filterLists(form.query.value);
      const n = tasks.open((t) => lists.some((l) => l.test(t, ctx))).length;
      out.textContent = `Matches ${n} open task${n === 1 ? '' : 's'}${lists.length > 1 ? ` in ${lists.length} lists` : ''}.`;
      out.classList.remove('tk-bad');
      return true;
    } catch (err) { out.textContent = form.query.value.trim() ? err.message : ''; out.classList.add('tk-bad'); return false; }
  };
  form.query.addEventListener('input', check);
  check();
  d.addEventListener('close', () => {
    if (d.returnValue === 'ok' && form.name.value.trim() && check()) {
      const fields = { name: form.name.value.trim(), query: form.query.value.trim(), color: form.color.value, fav: form.fav.checked ? 1 : 0 };
      const saved = f ? tasks.putFilter({ ...f, ...fields }) : tasks.addFilter(fields.name, fields.query);
      if (!f) tasks.putFilter({ ...saved, ...fields });
      location.hash = `#/tasks/f/${saved.id}`;
    }
    d.remove();
  });
  const del = $('[data-del]', d);
  if (del) del.onclick = async () => { d.close(); if (await confirmDialog(`Delete "${f.name}"?`, 'Only the filter goes; no tasks are touched.', { ok: 'Delete', danger: true })) { tasks.removeFilter(f.id); location.hash = '#/tasks/filters'; } };
  d.showModal();
  form.name.focus();
}

// ---------- Done (history of finished tasks) ----------
function renderDone(el) {
  const days = mounted.doneDays || 14;
  const from = addDays(today(), -(days - 1));
  const log = [...tasks.done.values()].filter((x) => dayOf(x.at) >= from).sort((a, b) => b.at - a.at);
  const byDay = new Map();
  for (const x of log) { const k = dayOf(x.at); if (!byDay.has(k)) byDay.set(k, []); byDay.get(k).push(x); }
  el.innerHTML = `<div class="de-panel tk-panel">
    <header class="tk-head"><h1><span>✓</span> Done</h1><div class="tk-head-tools"><a class="btn ghost small" href="#/tasks/progress">📈 Progress</a></div></header>
    ${[...byDay.entries()].map(([day, list]) => `<section class="tk-sec"><h2 class="tk-sec-title"><span>${esc(dueLabel(day))}${day >= addDays(today(), -1) ? ` · ${esc(parseDay(day).toLocaleDateString(undefined, { weekday: 'long', day: 'numeric', month: 'short' }))}` : ''}</span><span class="muted small">${list.length}</span></h2>
      <ul class="tk-list">${list.map((x) => { const p = x.project_id && tasks.projects.get(x.project_id); const live = tasks.tasks.get(x.task_id); return `<li class="tk-item done tk-doneitem"><span class="tk-check checked" aria-hidden="true">${ICONS.check}</span><div class="tk-body"${live ? ` data-open="${esc(live.id)}" role="button" tabindex="0"` : ''}><div class="tk-title">${esc(x.title || 'Untitled')}</div><div class="tk-meta"><span>${esc(new Date(x.at).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' }))}</span><span class="tk-proj">${p ? `<span class="tk-dot" data-c="${esc(p.color || 'gray')}"></span>${esc(tasks.pathLabel(p.id))}` : '📥 Inbox'}</span>${live && live.repeat ? '<span>🔁</span>' : ''}</div></div></li>`; }).join('')}</ul></section>`).join('') || '<div class="tk-empty muted">Nothing finished in this time yet.</div>'}
    ${days < 400 ? `<p><button type="button" class="btn ghost" data-act="more">Show ${days < 30 ? '30 days' : days < 90 ? '90 days' : 'the past year'}</button></p>` : ''}
  </div>`;
  el.onclick = (e) => {
    if (e.target.closest('[data-act="more"]')) { mounted.doneDays = days < 30 ? 30 : days < 90 ? 90 : 400; render(); return; }
    const o = e.target.closest('[data-open]');
    if (o) openTask(o.dataset.open);
  };
}

// ---------- Progress: goals, streaks and charts (numbers worked out in taskstats.js) ----------
function bars(items, goal, label) {
  const max = Math.max(goal || 0, ...items.map((x) => x.n), 1);
  return `<div class="tk-bars" role="img" aria-label="${esc(label)}">
    ${goal ? `<div class="tk-goal-line" style="bottom:${(goal / max) * 100}%" title="Goal ${goal}"><span>Goal ${goal}</span></div>` : ''}
    ${items.map((x) => `<div class="tk-bar-col" title="${esc(x.title)}: ${x.n}"><div class="tk-bar${goal && x.n >= goal ? ' met' : ''}${x.off ? ' off' : ''}" style="height:${(x.n / max) * 100}%"></div><span class="tk-bar-x">${esc(x.short)}</span></div>`).join('')}
  </div>
  <table class="sr-only"><caption>${esc(label)}</caption>${items.map((x) => `<tr><th>${esc(x.title)}</th><td>${x.n}</td></tr>`).join('')}</table>`;
}

function renderProgress(el) {
  const g = tasks.goals();
  const st = progressStats([...tasks.done.values()], g);
  const fmt = (day, o) => parseDay(day).toLocaleDateString(undefined, o);
  const top = new Map();
  const since = Date.now() - 30 * 86400e3;
  for (const x of tasks.done.values()) if (x.at >= since) { const k = x.project_id || ''; top.set(k, (top.get(k) || 0) + 1); }
  const topList = [...top.entries()].sort((a, b) => b[1] - a[1]).slice(0, 6);
  const days = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
  el.innerHTML = `<div class="de-panel tk-panel">
    <header class="tk-head"><h1><span>📈</span> Progress</h1><div class="tk-head-tools"><a class="btn ghost small" href="#/tasks/done">✓ Done</a></div></header>
    <div class="tk-stats">
      <div class="tk-stat"><span class="tk-stat-n">${st.today}<small>/${g.daily}</small></span><span class="muted small">Today${st.today >= g.daily && g.daily ? ' · goal met 🎉' : ''}</span></div>
      <div class="tk-stat"><span class="tk-stat-n">${st.week}<small>/${g.weekly}</small></span><span class="muted small">This week${st.week >= g.weekly && g.weekly ? ' · goal met 🎉' : ''}</span></div>
      <div class="tk-stat"><span class="tk-stat-n">${st.streak == null ? '⏸' : st.streak}</span><span class="muted small">${st.streak == null ? 'Streak paused (time off)' : `Day streak · best ${st.longest}`}</span></div>
      <div class="tk-stat"><span class="tk-stat-n">${st.weekStreak}</span><span class="muted small">Week streak</span></div>
    </div>
    <h2 class="tk-sec-title"><span>Last 14 days</span></h2>
    ${bars(st.days.map((x) => ({ n: x.n, off: x.off, title: fmt(x.day, { weekday: 'long', day: 'numeric', month: 'short' }), short: fmt(x.day, { weekday: 'narrow' }) })), g.daily, 'Tasks finished each day, last 14 days')}
    <h2 class="tk-sec-title"><span>Last 8 weeks</span></h2>
    ${bars(st.weeks.map((x) => ({ n: x.n, title: `Week of ${fmt(x.start, { day: 'numeric', month: 'short' })}`, short: fmt(x.start, { day: 'numeric', month: 'numeric' }) })), g.weekly, 'Tasks finished each week, last 8 weeks')}
    ${topList.length ? `<h2 class="tk-sec-title"><span>Where they were, last 30 days</span></h2><ul class="tk-top">${topList.map(([id, n]) => { const p = id && tasks.projects.get(id); return `<li><span>${p ? `<span class="tk-dot" data-c="${esc(p.color || 'gray')}"></span>${esc(tasks.pathLabel(p.id))}` : id ? 'A collection that is gone' : '📥 Inbox'}</span><b>${n}</b></li>`; }).join('')}</ul>` : ''}
    <h2 class="tk-sec-title"><span>Goals</span></h2>
    <form class="tk-goals">
      <label>Tasks a day<input type="number" name="daily" min="0" max="100" value="${g.daily}"></label>
      <label>Tasks a week<input type="number" name="weekly" min="0" max="500" value="${g.weekly}"></label>
      <fieldset><legend class="small muted">Days off (they don't break a streak)</legend>${[1, 2, 3, 4, 5, 6, 0].map((i) => `<label class="de-check"><input type="checkbox" name="off" value="${i}"${g.daysOff.includes(i) ? ' checked' : ''}> ${days[i]}</label>`).join('')}</fieldset>
      <label class="de-check"><input type="checkbox" name="vacation"${g.vacation ? ' checked' : ''}> Time off (pause the streak)</label>
    </form>
    <p class="muted small">${st.total.toLocaleString()} tasks finished in the past year.</p>
  </div>`;
  el.onclick = null;
  $('.tk-goals', el).addEventListener('change', (e) => {
    const f = e.currentTarget;
    tasks.setGoals({ daily: Number(f.daily.value) || 0, weekly: Number(f.weekly.value) || 0, daysOff: [...f.querySelectorAll('[name=off]:checked')].map((x) => Number(x.value)), vacation: f.vacation.checked });
  });
}

// ---------- Archived collections ----------
function renderArchived(el) {
  const list = tasks.projectList(true).filter((p) => p.archived);
  el.innerHTML = `<div class="de-panel tk-panel">
    <header class="tk-head"><h1><span>🗄️</span> Archived collections</h1></header>
    <ul class="tk-filters">${list.map((p) => `<li><a href="#/tasks/p/${esc(p.id)}"><span class="tk-dot" data-c="${esc(p.color || 'gray')}"></span><b>${esc(tasks.pathLabel(p.id))}</b></a>
      <span class="muted small">${tasks.list((t) => t.project_id === p.id && !t.done_at).length} open</span>
      <button type="button" class="btn ghost small" data-act="unarchive" data-id="${esc(p.id)}">Unarchive</button></li>`).join('') || '<li class="muted">Nothing archived.</li>'}</ul></div>`;
  el.onclick = (e) => {
    const b = e.target.closest('[data-act="unarchive"]');
    if (!b) return;
    const p = tasks.projects.get(b.dataset.id);
    if (p) { tasks.putProject({ ...p, archived: 0 }); toast(`${p.name} is back`); }
  };
}

// ---------- Templates: duplicate a collection, or move it in and out as CSV ----------
function collectionRows(id) {
  const rows = [];
  const walk = (list, indent) => {
    for (const t of list) {
      rows.push({ type: 'task', ...t, indent });
      if (indent < 5) walk(tasks.subtasks(t.id).filter((k) => !k.done_at), indent + 1);
    }
  };
  const known = new Set(tasks.sectionsOf(id).map((x) => x.id));
  walk(tasks.list((t) => t.project_id === id && !t.parent_id && !t.done_at && (!t.section_id || !known.has(t.section_id))).sort(byPos), 1);
  for (const sec of tasks.sectionsOf(id)) {
    rows.push({ type: 'section', title: sec.name });
    walk(tasks.list((t) => t.project_id === id && !t.parent_id && !t.done_at && t.section_id === sec.id).sort(byPos), 1);
  }
  return rows;
}

async function downloadCsv(id) {
  const p = tasks.projects.get(id);
  const { toCsv } = await import('./taskcsv.js');
  const blob = new Blob([toCsv(collectionRows(id))], { type: 'text/csv' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = `${(p ? p.name : 'collection').replace(/[^\p{L}\p{N} _-]+/gu, '').trim() || 'collection'}.csv`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 5000);
}

// Adds rows (from CSV or a copy) to a collection: sections in order, subtasks under the task above.
function addRows(id, rows) {
  let section = null;
  const stack = [];
  let n = 0;
  for (const r of rows) {
    if (r.type === 'section') { section = tasks.addSection(id, r.title).id; stack.length = 0; continue; }
    const parent = r.indent > 1 ? stack[Math.min(r.indent, stack.length + 1) - 2] : null;
    const t = tasks.add({
      title: r.title, notes: r.notes || '', priority: r.priority || 4, due: r.due || null, time: r.time || null, repeat: r.repeat || null,
      deadline: r.deadline || null, duration: r.duration || null, labels: r.labels || [], project_id: id, section_id: section, parent_id: parent || null,
      ...(Array.isArray(r.reminders) ? { reminders: r.reminders } : {}),
    });
    stack.length = Math.max(0, r.indent - 1);
    stack[r.indent - 1] = t.id;
    n++;
  }
  return n;
}

function pickCsv(id) {
  const input = h('<input type="file" accept=".csv,text/csv" hidden>');
  document.body.append(input);
  input.onchange = async () => {
    const file = input.files[0];
    input.remove();
    if (!file) return;
    try {
      const { fromCsv } = await import('./taskcsv.js');
      const n = addRows(id, fromCsv(await file.text()));
      toast(`Added ${n} task${n === 1 ? '' : 's'} from ${file.name}`);
    } catch (err) { toast(`Not imported: ${err.message}`, { ms: 8000 }); }
  };
  input.click();
}

// A copy of a collection with its sections and open tasks (dates and all), next to it.
function duplicateCollection(id) {
  const p = tasks.projects.get(id);
  if (!p) return null;
  const copy = tasks.addProject(`${p.name} (copy)`, p.parent_id || null);
  tasks.putProject({ ...copy, color: p.color, view: p.view, ...(p.space_id ? { space_id: p.space_id } : {}) });
  addRows(copy.id, collectionRows(id));
  toast(`Made ${copy.name}`);
  return copy.id;
}

// The Home tab's Tasks card: overdue and today, ticked off in place.
export function homeTasks(el) {
  const draw = () => {
    if (!el.isConnected) { tasks.removeEventListener('change', draw); return; }
    const d = today();
    const list = tasks.open((t) => t.due && t.due <= d && !t.parent_id).sort((a, b) => (a.due + (a.time || '99')).localeCompare(b.due + (b.time || '99')) || (b.priority || 0) - (a.priority || 0));
    el.innerHTML = list.length ? `<ul class="hb-list hb-task-list">${list.slice(0, 12).map((t) => `<li><button type="button" class="tk-check" data-hb-done="${esc(t.id)}" aria-label="Complete"></button><a href="#/tasks" class="hb-task-title">${esc(t.title)}</a>${t.due < d ? '<small class="hb-over">overdue</small>' : t.time ? `<small class="muted">${esc(timeLabel(t.time))}</small>` : ''}</li>`).join('')}</ul>${list.length > 12 ? `<p class="small"><a href="#/tasks">${list.length - 12} more…</a></p>` : ''}`
      : '<p class="muted small">Nothing due today.</p>';
  };
  el.addEventListener('click', (e) => { const b = e.target.closest('[data-hb-done]'); if (b) { e.preventDefault(); completeWithUndo(b.dataset.hbDone); } });
  tasks.addEventListener('change', draw);
  draw();
}
