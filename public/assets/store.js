// Dogear's data on this device: the page list (synced by "changed since"), page contents
// that were opened, and an outbox of changes that haven't reached the server yet. All of it
// is kept in IndexedDB, so the app opens and edits with no signal and catches up later.

const DB_NAME = 'dogear';
let idbp = null;
function idb() {
  if (!idbp) {
    idbp = new Promise((resolve, reject) => {
      const req = indexedDB.open(DB_NAME, 1);
      req.onupgradeneeded = () => req.result.createObjectStore('kv');
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    }).catch(() => null);
  }
  return idbp;
}
async function kvGet(key) {
  const db = await idb();
  if (!db) return undefined;
  return new Promise((resolve) => {
    const r = db.transaction('kv').objectStore('kv').get(key);
    r.onsuccess = () => resolve(r.result);
    r.onerror = () => resolve(undefined);
  });
}
async function kvSet(key, value) {
  const db = await idb();
  if (!db) return;
  return new Promise((resolve) => {
    const tx = db.transaction('kv', 'readwrite');
    if (value === undefined) tx.objectStore('kv').delete(key); else tx.objectStore('kv').put(value, key);
    tx.oncomplete = () => resolve();
    tx.onerror = () => resolve();
  });
}

export class ApiError extends Error {
  constructor(status, data) {
    super((data && data.error) || `Request failed (${status})`);
    this.status = status; this.data = data || {}; this.code = this.data.code;
  }
}

export async function api(method, path, body, { raw = false, headers = {} } = {}) {
  const init = { method, headers: { 'x-dogear': '1', ...headers }, credentials: 'same-origin', redirect: 'manual' };
  if (body !== undefined) {
    if (raw) init.body = body;
    else { init.body = JSON.stringify(body); init.headers['content-type'] = 'application/json'; }
  }
  const res = await fetch(path, init);
  // An expired Access sign-in answers with a redirect (opaque here).
  if (res.type === 'opaqueredirect' || res.status === 0) throw new ApiError(401, { code: 'signin', error: 'Sign in again' });
  let data = null;
  try { data = await res.json(); } catch { data = null; }
  if (!res.ok) throw new ApiError(res.status, data);
  return data;
}

export function newId() {
  const abc = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';
  const b = crypto.getRandomValues(new Uint8Array(16));
  return Array.from(b, (x) => abc[x % 62]).join('');
}

// Positions are strings that sort between each other ("fractional indexing" over base 62).
const DIGITS = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz';
export function posBetween(a, b) {
  a = a || ''; b = b || '';
  let out = '';
  for (let i = 0; ; i++) {
    const da = i < a.length ? DIGITS.indexOf(a[i]) : 0;
    const db = i < b.length ? DIGITS.indexOf(b[i]) : 62;
    if (db - da > 1) return out + DIGITS[Math.floor((da + db) / 2)];
    out += DIGITS[da];
    if (i > 64) return out + 'V';
  }
}

export const byPos = (a, b) => (a.pos < b.pos ? -1 : a.pos > b.pos ? 1 : a.created_at - b.created_at);

class Store extends EventTarget {
  constructor() {
    super();
    this.pages = new Map();
    this.contents = new Map(); // id -> { content, rev }
    this.since = 0;
    this.outbox = [];
    this.flushing = false;
    this.online = navigator.onLine;
    this.signedOut = false;
    this.totals = null;
    this.limits = null;
    this.lastSync = 0;
    // Spaces: this person's private one plus shared ones. `space` is the one the sidebar shows.
    this.spaces = [];
    this.personal = null;
    this.user = null; // { id, owner }: the owner of this Dogear, or someone invited to a space
    this.space = localStorage.getItem('dogear:space') || null;
  }

  emit(type, detail) { this.dispatchEvent(new CustomEvent(type, { detail })); }

  async init() {
    const saved = await kvGet('tree');
    if (saved && Array.isArray(saved.pages)) {
      for (const p of saved.pages) this.pages.set(p.id, p);
      this.since = saved.since || 0;
      if (Array.isArray(saved.spaces)) { this.spaces = saved.spaces; this.personal = saved.personal || null; this.user = saved.user || null; }
    }
    this.fixSpace();
    this.outbox = (await kvGet('outbox')) || [];
    // Changes still in the outbox are applied over the saved list (they may not be in it yet).
    for (const op of this.outbox) this.applyLocal(op);
    window.addEventListener('online', () => { this.online = true; this.emit('status'); this.flush(); this.sync(); });
    window.addEventListener('offline', () => { this.online = false; this.emit('status'); });
    document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') this.sync(); });
    setInterval(() => { if (this.outbox.length) this.flush(); }, 15000);
    setInterval(() => { if (document.visibilityState === 'visible') this.sync(); }, 60000);
    this.emit('tree');
  }

  saveTree() {
    clearTimeout(this._saveT);
    this._saveT = setTimeout(() => kvSet('tree', { since: this.since, pages: [...this.pages.values()], spaces: this.spaces, personal: this.personal, user: this.user }), 300);
  }
  saveOutbox() { return kvSet('outbox', this.outbox); }

  async sync() {
    if (this._syncing) return this._syncing;
    this._syncing = (async () => {
      try {
        const data = await api('GET', `/api/v1/tree?since=${this.since}`);
        this.signedOut = false;
        if (data.full) {
          const pending = new Set(this.outbox.filter((o) => o.kind === 'create').map((o) => o.id));
          for (const id of [...this.pages.keys()]) if (!pending.has(id)) this.pages.delete(id);
        }
        for (const p of data.pages) {
          const local = this.pages.get(p.id);
          // Keep local fields that are still waiting in the outbox.
          const waiting = this.outbox.filter((o) => o.id === p.id && o.kind === 'patch').map((o) => o.body);
          const merged = Object.assign({}, p, ...waiting.map((b) => metaFields(b)));
          if (local && local._open) merged._open = local._open;
          this.pages.set(p.id, merged);
          const c = this.contents.get(p.id);
          if (c && p.rev > c.rev && !waiting.some((b) => 'content' in b)) this.contents.delete(p.id); // changed elsewhere
        }
        for (const id of data.gone) { this.pages.delete(id); this.contents.delete(id); }
        this.since = data.now;
        this.totals = data.totals; this.limits = data.limits;
        if (Array.isArray(data.spaces)) { this.spaces = data.spaces; this.personal = data.personal; this.user = data.user || null; this.fixSpace(); }
        this.lastSync = Date.now();
        this.saveTree();
        this.emit('tree', { changed: data.pages.map((p) => p.id), gone: data.gone });
        if (this.keepAll) setTimeout(() => this.keepOffline(), 1500);
      } catch (err) {
        if (err.status === 401) { this.signedOut = err.data; this.emit('signin', err.data); }
        else if (err.status >= 500 && err.data && err.data.code) this.emit('problem', err.data);
      } finally {
        this._syncing = null;
        this.emit('status');
      }
    })();
    return this._syncing;
  }

  // ---- A full copy on this device (on in the iPhone app, a setting on the web) ----
  // Fetches the contents of pages that changed since they were last kept, 50 at a time, while idle.
  async keepOffline() {
    if (this._keeping || !navigator.onLine) return;
    this._keeping = true;
    try {
      const kept = (await kvGet('offline:revs')) || {};
      const busy = new Set(this.outbox.map((o) => o.id));
      const want = [...this.pages.values()].filter((p) => p.kind === 'page' && !p.trashed_at && !busy.has(p.id) && (kept[p.id] || 0) < p.rev).map((p) => p.id);
      for (const id of Object.keys(kept)) if (!this.pages.has(id)) { delete kept[id]; kvSet(`page:${id}`, undefined); }
      this.offlineLeft = want.length;
      this.emit('offline');
      for (let i = 0; i < want.length; i += 50) {
        const data = await api('POST', '/api/v1/contents', { ids: want.slice(i, i + 50) });
        for (const p of data.pages) {
          if (this.outbox.some((o) => o.id === p.id)) continue; // edited here meanwhile
          const prev = this.contents.get(p.id);
          const entry = { content: p.content, rev: p.rev, backlinks: (prev && prev.backlinks) || [] };
          await kvSet(`page:${p.id}`, entry);
          kept[p.id] = p.rev;
        }
        this.offlineLeft = Math.max(0, want.length - i - 50);
        await kvSet('offline:revs', kept);
        this.emit('offline');
        await new Promise((r) => setTimeout(r, 300));
      }
      this.offlineAt = Date.now();
    } catch { /* tried again after the next sync */ }
    this._keeping = false;
    this.emit('offline');
  }

  // ---- Reading ----
  get(id) { return this.pages.get(id); }
  live(p) { return p && !p.trashed_at; }
  // Top-level pages are those of the space being shown; pages inside a page are in its space.
  children(id) {
    const out = [];
    const space = this.space;
    for (const p of this.pages.values()) {
      if ((p.parent_id || null) !== (id || null) || p.trashed_at) continue;
      if (!id && space && this.spaceOf(p) !== space) continue;
      out.push(p);
    }
    return out.sort(byPos);
  }
  spaceOf(p) { return (p && p.space_id) || this.personal; }
  spaceInfo(id) { return this.spaces.find((s) => s.id === id) || null; }
  canEdit(id) { const s = this.spaceInfo(id); return !s || s.role === 'editor' || s.role === 'owner'; }
  // Keeps `space` pointing at a space this person still has (else their private one).
  fixSpace() {
    if (!this.spaces.length) return;
    if (!this.spaceInfo(this.space)) this.setSpace(this.personal || this.spaces[0].id, { quiet: true });
  }
  setSpace(id, { quiet = false } = {}) {
    if (!id || id === this.space) return;
    this.space = id;
    localStorage.setItem('dogear:space', id);
    if (!quiet) this.emit('tree', { space: id });
  }
  isRow(p) { const parent = p && p.parent_id && this.pages.get(p.parent_id); return !!(parent && parent.kind === 'db'); }
  ancestors(id) {
    const out = [];
    let p = this.pages.get(id);
    for (let i = 0; p && p.parent_id && i < 50; i++) { p = this.pages.get(p.parent_id); if (p) out.unshift(p); }
    return out;
  }

  async content(id, { fresh = false } = {}) {
    const c = this.contents.get(id);
    if (c && !fresh) return c;
    const cached = !fresh && await kvGet(`page:${id}`);
    const pending = this.outbox.find((o) => o.id === id && (o.kind === 'create' || (o.kind === 'patch' && 'content' in o.body)));
    try {
      if (pending && pending.kind === 'create') throw new Error('local only');
      const data = await api('GET', `/api/v1/pages/${id}`);
      const p = data.page;
      let content = p.content;
      // Edits made here that the server hasn't seen yet win over its copy.
      const waiting = this.outbox.filter((o) => o.id === id && o.kind === 'patch' && 'content' in o.body);
      if (waiting.length) content = waiting[waiting.length - 1].body.content;
      const entry = { content, rev: p.rev, backlinks: data.backlinks };
      this.contents.set(id, entry);
      kvSet(`page:${id}`, entry);
      const meta = this.pages.get(id);
      if (meta && meta.rev < p.rev) { Object.assign(meta, rowMeta(p)); this.saveTree(); }
      return entry;
    } catch (err) {
      if (err.status === 404) { this.pages.delete(id); this.saveTree(); this.emit('tree'); throw err; }
      if (err.status === 401) { this.emit('signin', err.data); }
      if (cached) { this.contents.set(id, cached); return { ...cached, offline: true }; }
      if (pending) {
        const entry = { content: pending.body.content || [], rev: 0, backlinks: [] };
        this.contents.set(id, entry);
        return entry;
      }
      throw err;
    }
  }

  // ---- Changing (applied here at once, sent in the background) ----
  create(fields) {
    const id = fields.id || newId();
    const t = Date.now();
    const parent = fields.parent_id && this.pages.get(fields.parent_id);
    fields = { ...fields, space_id: parent ? this.spaceOf(parent) : (fields.space_id || this.space || this.personal) };
    const parentKids = this.children(fields.parent_id || null);
    const pos = fields.pos || posBetween(parentKids.length ? parentKids[parentKids.length - 1].pos : '', '');
    const body = { kind: 'page', title: '', ...fields, id, pos };
    const op = { kind: 'create', id, body };
    this.applyLocal(op, t);
    this.push(op);
    if (body.content) { this.contents.set(id, { content: body.content, rev: 1, backlinks: [] }); kvSet(`page:${id}`, this.contents.get(id)); }
    else this.contents.set(id, { content: [], rev: 1, backlinks: [] });
    this.emit('tree', { changed: [id] });
    return this.pages.get(id);
  }

  createMany(list) {
    const made = new Map(list.map((f) => [f.id, f]));
    const spaceFor = (f, depth = 0) => {
      const parent = f.parent_id && (this.pages.get(f.parent_id) || made.get(f.parent_id));
      if (!parent || depth > 50) return f.space_id || this.space || this.personal;
      return parent.space_id || spaceFor(parent, depth + 1);
    };
    const ops = list.map((f) => ({ kind: 'create', id: f.id || newId(), body: { kind: 'page', title: '', pos: 'm', ...f, space_id: spaceFor(f) } }));
    for (const op of ops) { op.body.id = op.id; this.applyLocal(op); if (op.body.content) this.contents.set(op.id, { content: op.body.content, rev: 1, backlinks: [] }); }
    for (let i = 0; i < ops.length; i += 150) this.push({ kind: 'batch', id: ops[i].id, body: { pages: ops.slice(i, i + 150).map((o) => o.body) } });
    this.emit('tree', { changed: ops.map((o) => o.id) });
    return ops.map((o) => o.id);
  }

  update(id, fields) {
    const p = this.pages.get(id);
    if (!p) return;
    const op = { kind: 'patch', id, body: { ...fields } };
    this.applyLocal(op);
    if ('content' in fields) {
      const c = this.contents.get(id) || { rev: p.rev, backlinks: [] };
      c.content = fields.content;
      this.contents.set(id, c);
      kvSet(`page:${id}`, c);
    }
    this.push(op);
    this.emit('page', { id, fields });
    if (Object.keys(metaFields(fields)).length) this.emit('tree', { changed: [id] });
  }

  trash(id) {
    const t = Date.now();
    const ids = this.subtree(id);
    for (const sid of ids) { const p = this.pages.get(sid); if (p && !p.trashed_at) { p.trashed_at = t; p.trash_root = sid === id; } }
    this.push({ kind: 'post', id, path: `/api/v1/pages/${id}/trash` });
    this.saveTree();
    this.emit('tree', { changed: ids });
  }
  restore(id) {
    const root = this.pages.get(id);
    if (!root) return;
    const at = root.trashed_at;
    for (const sid of this.subtree(id, true)) { const p = this.pages.get(sid); if (p && p.trashed_at === at) { p.trashed_at = null; p.trash_root = false; } }
    const parent = root.parent_id && this.pages.get(root.parent_id);
    if (root.parent_id && (!parent || parent.trashed_at)) root.parent_id = null;
    this.push({ kind: 'post', id, path: `/api/v1/pages/${id}/restore` });
    this.saveTree();
    this.emit('tree', { changed: [id] });
  }
  destroy(id) {
    for (const sid of this.subtree(id, true)) { this.pages.delete(sid); this.contents.delete(sid); }
    this.push({ kind: 'delete', id, path: `/api/v1/pages/${id}` });
    this.saveTree();
    this.emit('tree');
  }
  emptyTrash() {
    for (const p of [...this.pages.values()]) if (p.trashed_at) this.pages.delete(p.id);
    this.push({ kind: 'post', id: 'trash', path: '/api/v1/trash/empty' });
    this.saveTree();
    this.emit('tree');
  }
  // Moves a page and everything inside it to another space's top level.
  moveToSpace(id, spaceId) {
    const root = this.pages.get(id);
    if (!root || !spaceId || this.spaceOf(root) === spaceId) return;
    const ids = this.subtree(id, true);
    for (const sid of ids) { const p = this.pages.get(sid); if (p) p.space_id = spaceId; }
    const kids = [...this.pages.values()].filter((p) => !p.parent_id && p.id !== id && this.spaceOf(p) === spaceId && !p.trashed_at).sort(byPos);
    root.parent_id = null;
    root.pos = posBetween(kids.length ? kids[kids.length - 1].pos : '', '');
    this.push({ kind: 'post', id, path: `/api/v1/pages/${id}/move`, body: { space_id: spaceId, pos: root.pos } });
    this.saveTree();
    this.emit('tree', { changed: ids });
  }

  // Shared spaces are made, renamed and deleted online (they're rare, and others see them).
  async createSpace(name, icon = null) {
    const data = await api('POST', '/api/v1/spaces', { name, icon });
    this.spaces = [...this.spaces, data.space];
    this.saveTree();
    this.setSpace(data.space.id);
    return data.space;
  }
  async updateSpace(id, fields) {
    const data = await api('PATCH', `/api/v1/spaces/${id}`, fields);
    this.spaces = this.spaces.map((s) => (s.id === id ? data.space : s));
    this.saveTree();
    this.emit('tree', {});
    return data.space;
  }
  // People in a shared space (their roles are kept by the shared sign-in, Collar).
  members(id) { return api('GET', `/api/v1/spaces/${id}/members`); }
  invite(id, fields) { return api('POST', `/api/v1/spaces/${id}/members`, fields); }
  setMemberRole(id, userId, role) { return api('PATCH', `/api/v1/spaces/${id}/members/${userId}`, { role }); }
  memberLinkCode(id, userId) { return api('POST', `/api/v1/spaces/${id}/members/${userId}/device`, {}); }
  removeMember(id, userId) { return api('DELETE', `/api/v1/spaces/${id}/members/${userId}`); }
  // Leaving a space: it and its pages drop out of this person's copy.
  async leaveSpace(id) {
    await this.removeMember(id, this.user.id);
    this.spaces = this.spaces.filter((s) => s.id !== id);
    for (const p of [...this.pages.values()]) if (p.space_id === id) { this.pages.delete(p.id); this.contents.delete(p.id); }
    this.fixSpace();
    this.saveTree();
    this.emit('tree', {});
  }
  get isOwner() { return !this.user || this.user.owner !== false; }

  async deleteSpace(id) {
    await api('DELETE', `/api/v1/spaces/${id}`);
    this.spaces = this.spaces.filter((s) => s.id !== id);
    for (const p of [...this.pages.values()]) if (p.space_id === id) { this.pages.delete(p.id); this.contents.delete(p.id); }
    this.fixSpace();
    this.saveTree();
    this.emit('tree', {});
  }

  subtree(id, includeTrashed = false) {
    const out = [id];
    for (let i = 0; i < out.length; i++) {
      for (const p of this.pages.values()) if (p.parent_id === out[i] && (includeTrashed || !p.trashed_at || p.trashed_at)) out.push(p.id);
    }
    return out;
  }

  applyLocal(op, t = Date.now()) {
    if (op.kind === 'create') {
      if (this.pages.has(op.id)) return;
      const b = op.body;
      this.pages.set(op.id, {
        id: op.id, space_id: b.space_id || null, parent_id: b.parent_id || null, kind: b.kind || 'page', title: b.title || '', icon: b.icon || null,
        cover: b.cover || null, pos: b.pos || 'm', fav: !!b.fav, template: !!b.template, props: b.props || null,
        schema: b.schema || null, share_key: null, trashed_at: null, trash_root: false, rev: 1, created_at: t, updated_at: t, _local: true,
      });
    } else if (op.kind === 'batch') {
      for (const b of op.body.pages) this.applyLocal({ kind: 'create', id: b.id, body: b }, t);
    } else if (op.kind === 'patch') {
      const p = this.pages.get(op.id);
      if (p) Object.assign(p, metaFields(op.body));
    }
    this.saveTree();
  }

  push(op) {
    // A change to a page that is already waiting (and not being sent) joins it.
    const last = this.outbox[this.outbox.length - 1];
    if (op.kind === 'patch' && last && last.kind === 'patch' && last.id === op.id && !last.sending) {
      Object.assign(last.body, op.body);
    } else if (op.kind === 'patch' && last && last.kind === 'create' && last.id === op.id && !last.sending) {
      Object.assign(last.body, op.body);
    } else {
      this.outbox.push(op);
    }
    this.saveOutbox();
    this.emit('status');
    clearTimeout(this._flushT);
    this._flushT = setTimeout(() => this.flush(), 50);
  }

  async flush() {
    if (this.flushing || !this.outbox.length) return;
    this.flushing = true;
    this.emit('status');
    try {
      while (this.outbox.length) {
        const op = this.outbox[0];
        op.sending = true;
        try {
          await this.send(op);
        } catch (err) {
          op.sending = false;
          if (!(err instanceof ApiError) || err.status >= 500 || err.status === 429 || err.status === 401) {
            if (err.status === 401) this.emit('signin', err.data);
            this.lastError = err;
            break; // keep it, try again later
          }
          if (err.status === 409 && err.code === 'conflict') this.emit('conflict', { id: op.id, page: err.data.page, mine: op.body });
          else if (!(op.kind === 'delete' && err.status === 404)) this.emit('problem', { error: err.message, code: err.code });
        }
        this.outbox.shift();
        await this.saveOutbox();
        this.lastError = null;
        this.emit('status');
      }
    } finally {
      this.flushing = false;
      this.emit('status');
    }
  }

  async send(op) {
    if (op.kind === 'create') {
      const out = await api('POST', '/api/v1/pages', op.body).catch((err) => { if (err.code === 'exists') return null; throw err; });
      const p = this.pages.get(op.id);
      if (p && out) { p.rev = out.page.rev; delete p._local; }
      return;
    }
    if (op.kind === 'batch') {
      await api('POST', '/api/v1/pages/batch', op.body).catch((err) => { if (err.code === 'exists') return null; throw err; });
      for (const b of op.body.pages) { const p = this.pages.get(b.id); if (p) delete p._local; }
      return;
    }
    if (op.kind === 'patch') {
      const body = { ...op.body };
      if ('content' in body && !body.force) {
        const c = this.contents.get(op.id);
        body.base_rev = (c && c.rev) || (this.pages.get(op.id) || {}).rev;
      }
      const out = await api('PATCH', `/api/v1/pages/${op.id}`, body);
      const p = this.pages.get(op.id);
      if (p) { p.rev = out.rev; p.updated_at = out.updated_at; p.share_key = out.share_key; }
      const c = this.contents.get(op.id);
      if (c) { c.rev = out.rev; kvSet(`page:${op.id}`, c); }
      this.saveTree();
      if ('share' in op.body) this.emit('tree', { changed: [op.id] });
      return;
    }
    if (op.kind === 'post') { await api('POST', op.path, op.body); return; }
    if (op.kind === 'delete') { await api('DELETE', op.path); }
  }

  // Keep my copy over a newer one from another device.
  forceMine(id, content) {
    this.push({ kind: 'patch', id, body: { content, force: true } });
  }
  async takeTheirs(id, page) {
    const entry = { content: page.content, rev: page.rev, backlinks: (this.contents.get(id) || {}).backlinks || [] };
    this.contents.set(id, entry);
    kvSet(`page:${id}`, entry);
    const p = this.pages.get(id);
    if (p) Object.assign(p, rowMeta(page));
    this.emit('reload', { id });
  }

  pendingCount() { return this.outbox.length; }
}

const META = ['parent_id', 'kind', 'title', 'icon', 'cover', 'pos', 'fav', 'template', 'props', 'schema'];
function metaFields(body) {
  const out = {};
  for (const k of META) if (k in body) out[k] = body[k];
  return out;
}
function rowMeta(p) {
  const out = metaFields(p);
  out.rev = p.rev; out.updated_at = p.updated_at; out.share_key = p.share_key; out.trashed_at = p.trashed_at;
  return out;
}

export const store = new Store();
export { kvGet, kvSet };
