// Dogear's /api/v1 routes (private, behind Access) and /api/public (shared pages, no sign-in).
import { router, json, error } from './lib/http.js';
import { searchText, pageLinks, fileKeys, ID_RE } from './text.js';
import { deviceRoutes } from './devices.js';
import { listRoutes } from './lists.js';
import { taskRoutes } from './tasks.js';
import { pushRoutes } from './push.js';
import { parkRoutes } from './park.js';
import { hubRoutes } from './hub.js';
import { bookRoutes } from './books.js';
import { alertRoutes } from './alerts.js';
import { keyRoutes } from './keys.js';
import { quickRoutes } from './taskapi.js';
import { badgeRoutes } from './badge.js';
import { vikunjaRoutes } from './vikunja.js';
import { guardPaused, retryAfter } from './lib/guard.js';
import { access, inSpaces } from './roles.js';
import { spaceRoutes } from './spaces.js';

export const LIMITS = {
  pages: 20000,                    // pages and database rows together
  pageBytes: 1024 * 1024,          // one page's content (D1 rows top out at 2 MB)
  totalBytes: 400 * 1024 * 1024,   // all page content (D1 Free: 500 MB per database)
  fileBytes: 20 * 1024 * 1024,     // one picture or file
  totalFileBytes: 5 * 1024 ** 3,   // R2 Free: 10 GB
  history: 50,                     // versions kept per page
  historyGapMs: 10 * 60 * 1000,    // at most one version per 10 minutes of editing
  trashDays: 30,
  batch: 200,
};

const KINDS = new Set(['page', 'db']);
const POS_RE = /^[0-9A-Za-z]{1,64}$/;
const SHARE_RE = /^[A-Za-z0-9_-]{20,40}$/;
const FILE_RE = /^[A-Za-z0-9_-]{8,40}$/;
const INLINE_TYPES = /^image\/(png|jpeg|gif|webp|avif)$/;
const TREE_COLS = `id, space_id, parent_id, kind, title, icon, cover, pos, fav, template, props, schema,
  share_key, edit_key, trashed_at, trash_root, rev, created_at, updated_at`;

const now = () => Date.now();

export function randomKey(len = 24) {
  const abc = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';
  const bytes = crypto.getRandomValues(new Uint8Array(len));
  let s = '';
  for (const b of bytes) s += abc[b % 62];
  return s;
}

function parseJson(text, fallback) {
  if (text == null) return fallback;
  try { return JSON.parse(text); } catch { return fallback; }
}

// A row as the page sees it: JSON columns parsed, flags as booleans.
export function rowOut(r, { content = false } = {}) {
  const out = {
    id: r.id, space_id: r.space_id, parent_id: r.parent_id, kind: r.kind, title: r.title, icon: r.icon, cover: r.cover,
    pos: r.pos, fav: !!r.fav, template: !!r.template,
    props: parseJson(r.props, null), schema: parseJson(r.schema, null),
    share_key: r.share_key || null, edit_key: r.edit_key || null,
    trashed_at: r.trashed_at, trash_root: !!r.trash_root,
    rev: r.rev, created_at: r.created_at, updated_at: r.updated_at,
  };
  if (content) out.content = parseJson(r.content, []);
  return out;
}

async function readBody(request) {
  try { return await request.json(); } catch { return null; }
}

function bad(message, code = 'bad_request') { return error(400, code, message); }

// Checks one page's editable fields; returns { fields } or { err }.
export function cleanFields(body, { creating = false } = {}) {
  const f = {};
  if (!body || typeof body !== 'object') return { err: 'Send a JSON object' };
  if (creating || 'kind' in body) {
    const kind = body.kind || 'page';
    if (!KINDS.has(kind)) return { err: 'kind must be page or db' };
    f.kind = kind;
  }
  if ('parent_id' in body) {
    if (body.parent_id !== null && !(typeof body.parent_id === 'string' && ID_RE.test(body.parent_id))) return { err: 'parent_id is not a page id' };
    f.parent_id = body.parent_id;
  }
  if ('title' in body) f.title = String(body.title ?? '').slice(0, 500);
  if ('icon' in body) f.icon = body.icon == null || body.icon === '' ? null : String(body.icon).slice(0, 64);
  if ('cover' in body) f.cover = body.cover == null || body.cover === '' ? null : String(body.cover).slice(0, 200);
  if ('pos' in body) {
    if (!POS_RE.test(String(body.pos))) return { err: 'pos must be 1-64 letters or digits' };
    f.pos = String(body.pos);
  }
  if ('fav' in body) f.fav = body.fav ? 1 : 0;
  if ('template' in body) f.template = body.template ? 1 : 0;
  if ('props' in body) {
    if (body.props !== null && (typeof body.props !== 'object' || Array.isArray(body.props))) return { err: 'props must be an object' };
    f.props = body.props === null ? null : JSON.stringify(body.props);
    if (f.props && f.props.length > 64 * 1024) return { err: 'Properties are too large (64 KB)' };
  }
  if ('schema' in body) {
    if (body.schema !== null && (typeof body.schema !== 'object' || Array.isArray(body.schema))) return { err: 'schema must be an object' };
    f.schema = body.schema === null ? null : JSON.stringify(body.schema);
    if (f.schema && f.schema.length > 64 * 1024) return { err: 'The database setup is too large (64 KB)' };
  }
  if ('content' in body) {
    if (!Array.isArray(body.content)) return { err: 'content must be an array of blocks' };
    f.content = JSON.stringify(body.content);
    if (f.content.length > LIMITS.pageBytes) return { err: `This page is over ${LIMITS.pageBytes / 1024 / 1024} MB. Split it into sub-pages.`, code: 'too_large' };
    f.bytes = f.content.length;
    f._blocks = body.content;
  }
  return { fields: f };
}

async function totals(db) {
  return (await db.prepare(`SELECT pages, bytes, files, file_bytes FROM totals WHERE id = 1`).first()) || { pages: 0, bytes: 0, files: 0, file_bytes: 0 };
}

function linkStatements(db, id, blocks) {
  const stmts = [db.prepare(`DELETE FROM links WHERE from_id = ?`).bind(id)];
  for (const to of pageLinks(blocks)) if (to !== id) stmts.push(db.prepare(`INSERT OR IGNORE INTO links (from_id, to_id) VALUES (?, ?)`).bind(id, to));
  return stmts;
}

// Would moving `id` under `parent` put a page inside itself? Walks up from the new parent.
async function makesLoop(db, id, parent) {
  let cur = parent;
  for (let i = 0; cur && i < 100; i++) {
    if (cur === id) return true;
    const r = await db.prepare(`SELECT parent_id FROM pages WHERE id = ?`).bind(cur).first();
    cur = r ? r.parent_id : null;
  }
  return false;
}

function insertStatement(db, id, f, t, space) {
  const props = 'props' in f ? f.props : null;
  const content = f.content ?? '[]';
  return db.prepare(`INSERT INTO pages (id, space_id, parent_id, kind, title, icon, cover, pos, fav, template, props, schema,
      content, search_text, bytes, rev, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?)`)
    .bind(id, space, f.parent_id ?? null, f.kind || 'page', f.title ?? '', f.icon ?? null, f.cover ?? null, f.pos ?? 'm',
      f.fav ?? 0, f.template ?? 0, props, f.schema ?? null, content,
      searchText(f._blocks || [], parseJson(props, null)), content.length, t, t);
}

// Subtree of a page (itself included), through the parent index.
export const SUBTREE = `WITH RECURSIVE sub(id) AS (SELECT ? UNION ALL SELECT p.id FROM pages p JOIN sub ON p.parent_id = sub.id)`;
export const IN_SUBTREE = `id IN (${SUBTREE} SELECT id FROM sub)`;

export async function deleteForever(env, ids) {
  const db = env.DB;
  if (!ids.length) return 0;
  const t = now();
  const keys = [];
  const spaceOf = new Map();
  for (const id of ids) {
    const { results } = await db.prepare(`SELECT key FROM files WHERE page_id = ?`).bind(id).all();
    keys.push(...results.map((r) => r.key));
    const r = await db.prepare(`SELECT space_id FROM pages WHERE id = ?`).bind(id).first();
    spaceOf.set(id, r ? r.space_id : null);
  }
  const stmts = [];
  for (const id of ids) {
    stmts.push(db.prepare(`DELETE FROM pages WHERE id = ?`).bind(id));
    stmts.push(db.prepare(`DELETE FROM links WHERE from_id = ?`).bind(id));
    stmts.push(db.prepare(`DELETE FROM history WHERE page_id = ?`).bind(id));
    stmts.push(db.prepare(`DELETE FROM files WHERE page_id = ?`).bind(id));
    stmts.push(db.prepare(`INSERT INTO gone (id, at, space_id) VALUES (?, ?, ?) ON CONFLICT(id) DO UPDATE SET at = excluded.at, space_id = excluded.space_id`).bind(id, t, spaceOf.get(id)));
  }
  for (let i = 0; i < stmts.length; i += 100) await db.batch(stmts.slice(i, i + 100));
  if (env.FILES && keys.length) {
    for (let i = 0; i < keys.length; i += 1000) await env.FILES.delete(keys.slice(i, i + 1000).map((k) => `files/${k}`));
  }
  return ids.length;
}

// Once a day (first tree load after midnight UTC): empty trash older than 30 days and forget
// old "gone" markers. Reads one meta row otherwise.
export async function housekeeping(env, t = now()) {
  const db = env.DB;
  const day = new Date(t).toISOString().slice(0, 10);
  const row = await db.prepare(`SELECT value FROM meta WHERE key = 'housekeeping'`).first();
  if (row && row.value === day) return false;
  await db.prepare(`INSERT INTO meta (key, value) VALUES ('housekeeping', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value`).bind(day).run();
  const cutoff = t - LIMITS.trashDays * 86400000;
  const { results } = await db.prepare(`SELECT id FROM pages WHERE trashed_at IS NOT NULL AND trashed_at < ? LIMIT 500`).bind(cutoff).all();
  await deleteForever(env, results.map((r) => r.id));
  await db.prepare(`DELETE FROM gone WHERE at < ?`).bind(t - 90 * 86400000).run();
  return true;
}

export function makeApi() {
  return router({
    ...parkRoutes({ createPages, randomKey, limits: LIMITS }),
    ...hubRoutes,
    ...bookRoutes,
    ...alertRoutes,
    ...spaceRoutes,
    ...deviceRoutes,
    ...taskRoutes,
    ...quickRoutes,
    ...badgeRoutes,
    ...keyRoutes,
    ...vikunjaRoutes,
    ...pushRoutes,
    // Page list, synced by "changed since": the page keeps a copy and asks only for changes.
    'GET /api/v1/tree': async (req, env, ctx, p, url) => {
      const db = env.DB;
      const since = Math.max(0, Number(url.searchParams.get('since')) || 0);
      const t = now();
      if (!since) await housekeeping(env, t).catch((err) => console.error('housekeeping', err));
      const a = await access(env, ctx);
      const S = inSpaces('space_id', a.ids);
      const pages = since
        ? (await db.prepare(`SELECT ${TREE_COLS} FROM pages WHERE ${S.sql} AND updated_at >= ?`).bind(...S.binds, since - 2000).all()).results
        : (await db.prepare(`SELECT ${TREE_COLS} FROM pages WHERE ${S.sql}`).bind(...S.binds).all()).results;
      // Deleted pages, and pages moved to a space this person can't see. A page moved between two
      // spaces they can see is in `pages` instead.
      const gone = since ? (await db.prepare(`SELECT g.id FROM gone g WHERE g.at >= ?
          AND (g.space_id IS NULL OR g.${S.sql})
          AND NOT EXISTS (SELECT 1 FROM pages p WHERE p.id = g.id AND p.${S.sql})`)
        .bind(since - 2000, ...S.binds, ...S.binds).all()).results.map((r) => r.id) : [];
      return json({ now: t, full: !since, pages: pages.map((r) => rowOut(r)), gone, spaces: a.spaces, personal: a.personal, user: a.user, totals: await totals(db), limits: LIMITS });
    },

    'GET /api/v1/pages/:id': async (req, env, ctx, { id }) => {
      const db = env.DB;
      const a = await access(env, ctx);
      const r = await db.prepare(`SELECT * FROM pages WHERE id = ?`).bind(id).first();
      if (!r || !a.can(r.space_id, 'viewer')) return error(404, 'not_found', 'That page was deleted');
      const S = inSpaces('p.space_id', a.ids);
      const back = await db.prepare(`SELECT p.id, p.title, p.icon FROM links l JOIN pages p ON p.id = l.from_id
        WHERE l.to_id = ? AND p.trashed_at IS NULL AND ${S.sql} LIMIT 100`).bind(id, ...S.binds).all();
      return json({ page: rowOut(r, { content: true }), backlinks: back.results });
    },

    // Many pages' contents at once, for keeping a full copy on the device (offline use).
    'POST /api/v1/contents': async (req, env, ctx) => {
      const body = await readBody(req);
      const ids = Array.isArray(body && body.ids) ? body.ids.map(String).filter((x) => ID_RE.test(x)) : [];
      if (!ids.length) return json({ pages: [] });
      if (ids.length > 50) return bad('At most 50 pages at a time');
      const S = inSpaces('space_id', (await access(env, ctx)).ids);
      const { results } = await env.DB.prepare(`SELECT id, rev, content FROM pages WHERE id IN (${ids.map(() => '?').join(',')}) AND ${S.sql}`).bind(...ids, ...S.binds).all();
      return json({ pages: results.map((r) => ({ id: r.id, rev: r.rev, content: parseJson(r.content, []) })) });
    },

    'POST /api/v1/pages': async (req, env, ctx) => {
      const body = await readBody(req);
      const res = await createPages(env, [body], ctx);
      if (res instanceof Response) return res;
      return json({ page: res[0] }, { status: 201 });
    },

    // Many pages at once (import, duplicate, templates), up to 200.
    'POST /api/v1/pages/batch': async (req, env, ctx) => {
      const body = await readBody(req);
      if (!body || !Array.isArray(body.pages)) return bad('Send { "pages": [...] }');
      if (body.pages.length > LIMITS.batch) return bad(`At most ${LIMITS.batch} pages at a time`);
      const res = await createPages(env, body.pages, ctx);
      if (res instanceof Response) return res;
      return json({ pages: res }, { status: 201 });
    },

    'PATCH /api/v1/pages/:id': async (req, env, ctx, { id }) => {
      const db = env.DB;
      const body = await readBody(req);
      const { fields: f, err, code } = cleanFields(body);
      if (err) return error(code === 'too_large' ? 413 : 400, code || 'bad_request', err);
      const a = await access(env, ctx);
      const cur = await db.prepare(`SELECT id, space_id, parent_id, kind, title, content, bytes, rev, share_key, edit_key, props FROM pages WHERE id = ?`).bind(id).first();
      if (!cur || !a.can(cur.space_id, 'viewer')) return error(404, 'not_found', 'That page was deleted');
      if (!a.can(cur.space_id, 'editor')) return error(403, 'read_only', 'You can view this space but not change it');
      if ('parent_id' in f && f.parent_id) {
        const parent = await db.prepare(`SELECT space_id FROM pages WHERE id = ?`).bind(f.parent_id).first();
        if (parent && parent.space_id !== cur.space_id) return bad('To put a page in another space, use Move to space');
      }
      // Content edits carry the version they were made on. A newer version from another
      // device is not overwritten unless the page says so (force).
      if ('content' in f && body.base_rev != null && Number(body.base_rev) !== cur.rev && !body.force) {
        const full = await db.prepare(`SELECT * FROM pages WHERE id = ?`).bind(id).first();
        return error(409, 'conflict', 'This page was changed on another device', { extra: { page: rowOut(full, { content: true }) } });
      }
      if ('parent_id' in f && f.parent_id && await makesLoop(db, id, f.parent_id)) return bad('A page cannot go inside itself');
      if ('content' in f) {
        const tot = await totals(db);
        if (tot.bytes - cur.bytes + f.bytes > LIMITS.totalBytes) return error(507, 'full', 'Storage is full (400 MB of pages). Delete old pages or empty the trash.');
      }
      if ('share' in body) f.share_key = body.share ? (cur.share_key || randomKey(24)) : null;
      if ('edit' in body) {
        if (body.edit && cur.kind !== 'page') return bad('Only pages can be shared for editing');
        f.edit_key = body.edit ? (cur.edit_key || randomKey(24)) : null;
      }
      const t = now();
      const stmts = [];
      // Keep the version before this edit, at most one per 10 minutes, 50 per page.
      if (('content' in f && f.content !== cur.content) || ('title' in f && f.title !== cur.title)) {
        const last = await db.prepare(`SELECT at FROM history WHERE page_id = ? ORDER BY at DESC LIMIT 1`).bind(id).first();
        if (!last || t - last.at > LIMITS.historyGapMs) {
          stmts.push(db.prepare(`INSERT INTO history (page_id, at, title, content, bytes, user_id) VALUES (?, ?, ?, ?, ?, ?)`).bind(id, t, cur.title, cur.content, cur.bytes, a.user.id));
          stmts.push(db.prepare(`DELETE FROM history WHERE page_id = ? AND id NOT IN (SELECT id FROM history WHERE page_id = ? ORDER BY at DESC LIMIT ?)`).bind(id, id, LIMITS.history));
        }
      }
      const sets = [];
      const vals = [];
      for (const k of ['parent_id', 'kind', 'title', 'icon', 'cover', 'pos', 'fav', 'template', 'props', 'schema', 'content', 'bytes', 'share_key', 'edit_key']) {
        if (k in f) { sets.push(`${k} = ?`); vals.push(f[k]); }
      }
      if ('content' in f || 'title' in f || 'props' in f) {
        let blocks = f._blocks;
        if (!blocks) blocks = parseJson(cur.content, []);
        sets.push('search_text = ?');
        vals.push(searchText(blocks, parseJson('props' in f ? f.props : cur.props, null)));
      }
      sets.push('rev = rev + 1', 'updated_at = ?');
      vals.push(t);
      stmts.push(db.prepare(`UPDATE pages SET ${sets.join(', ')} WHERE id = ? RETURNING rev, updated_at, share_key, edit_key`).bind(...vals, id));
      if ('content' in f) stmts.push(...linkStatements(db, id, f._blocks));
      const out = await db.batch(stmts);
      const row = out.find((o) => o.results && o.results[0] && 'rev' in o.results[0]).results[0];
      return json({ id, rev: row.rev, updated_at: row.updated_at, share_key: row.share_key || null, edit_key: row.edit_key || null });
    },

    // Move a page and everything inside it to the trash (or back).
    'POST /api/v1/pages/:id/trash': async (req, env, ctx, { id }) => {
      const db = env.DB;
      const denied = await needEditor(env, ctx, id);
      if (denied) return denied;
      const t = now();
      const res = await db.prepare(`UPDATE pages SET trashed_at = ?, trash_root = (id = ?), updated_at = ?
        WHERE ${IN_SUBTREE} AND trashed_at IS NULL`).bind(t, id, t, id).run();
      if (!res.meta.changes) return error(404, 'not_found', 'That page is gone or already in the trash');
      return json({ ok: true, trashed: res.meta.changes, at: t });
    },

    'POST /api/v1/pages/:id/restore': async (req, env, ctx, { id }) => {
      const db = env.DB;
      const denied = await needEditor(env, ctx, id);
      if (denied) return denied;
      const root = await db.prepare(`SELECT p.trashed_at, p.parent_id, q.trashed_at AS parent_trashed, q.id AS parent_exists
        FROM pages p LEFT JOIN pages q ON q.id = p.parent_id WHERE p.id = ?`).bind(id).first();
      if (!root || root.trashed_at == null) return error(404, 'not_found', 'That page is not in the trash');
      const t = now();
      const stmts = [db.prepare(`UPDATE pages SET trashed_at = NULL, trash_root = 0, updated_at = ?
        WHERE ${IN_SUBTREE} AND trashed_at = ?`).bind(t, id, root.trashed_at)];
      // Its parent is still in the trash or gone: bring it back at the top level.
      if (root.parent_id && (!root.parent_exists || root.parent_trashed != null)) {
        stmts.push(db.prepare(`UPDATE pages SET parent_id = NULL, updated_at = ? WHERE id = ?`).bind(t, id));
      }
      await db.batch(stmts);
      return json({ ok: true });
    },

    // Delete for good (only from the trash).
    'DELETE /api/v1/pages/:id': async (req, env, ctx, { id }) => {
      const db = env.DB;
      const a = await access(env, ctx);
      const r = await db.prepare(`SELECT trashed_at, space_id FROM pages WHERE id = ?`).bind(id).first();
      if (!r || !a.can(r.space_id, 'viewer')) return json({ ok: true, deleted: 0 });
      if (!a.can(r.space_id, 'editor')) return error(403, 'read_only', 'You can view this space but not change it');
      if (r.trashed_at == null) return error(409, 'not_in_trash', 'Move the page to the trash first');
      const { results } = await db.prepare(`${SUBTREE} SELECT id FROM sub`).bind(id).all();
      return json({ ok: true, deleted: await deleteForever(env, results.map((x) => x.id)) });
    },

    'POST /api/v1/trash/empty': async (req, env, ctx) => {
      const a = await access(env, ctx);
      const S = inSpaces('space_id', a.ids.filter((x) => a.can(x, 'editor')));
      const { results } = await env.DB.prepare(`SELECT id FROM pages WHERE trashed_at IS NOT NULL AND ${S.sql} LIMIT 2000`).bind(...S.binds).all();
      return json({ ok: true, deleted: await deleteForever(env, results.map((x) => x.id)) });
    },

    'GET /api/v1/pages/:id/history': async (req, env, ctx, { id }) => {
      if (!(await canSee(env, ctx, id))) return error(404, 'not_found', 'That page was deleted');
      const { results } = await env.DB.prepare(`SELECT id, at, title, bytes FROM history WHERE page_id = ? ORDER BY at DESC LIMIT ?`).bind(id, LIMITS.history).all();
      return json({ versions: results });
    },

    'GET /api/v1/history/:hid': async (req, env, ctx, { hid }) => {
      const r = await env.DB.prepare(`SELECT id, page_id, at, title, content FROM history WHERE id = ?`).bind(Number(hid) || 0).first();
      if (!r || !(await canSee(env, ctx, r.page_id))) return error(404, 'not_found', 'That version is gone');
      return json({ version: { ...r, content: parseJson(r.content, []) } });
    },

    'GET /api/v1/search': async (req, env, ctx, p, url) => {
      const q = (url.searchParams.get('q') || '').trim().slice(0, 200);
      const terms = q.split(/\s+/).map((w) => w.replace(/["*^():{}[\]]/g, '')).filter(Boolean).slice(0, 8);
      if (!terms.length) return json({ results: [] });
      const match = terms.map((w) => `"${w}"*`).join(' ');
      const S = inSpaces('p.space_id', (await access(env, ctx)).ids);
      const { results } = await env.DB.prepare(`SELECT p.id, p.space_id, p.title, p.icon, p.parent_id, p.kind,
          snippet(pages_fts, 1, '[[', ']]', ' … ', 14) AS snippet
        FROM pages_fts JOIN pages p ON p.rowid = pages_fts.rowid
        WHERE pages_fts MATCH ? AND p.trashed_at IS NULL AND ${S.sql} ORDER BY rank LIMIT 30`).bind(match, ...S.binds).all();
      return json({ results });
    },

    // Pictures and files: the raw bytes in the body, name and page in the query string.
    'POST /api/v1/files': async (req, env, ctx, p, url) => {
      const denied = await needEditor(env, ctx, url.searchParams.get('page') || '');
      if (denied) return denied;
      if (!env.FILES) return error(503, 'not_set_up', 'Pictures and files need the FILES R2 bucket (see the README)');
      // Kennel's cost guard: new uploads wait while a free allowance is nearly used up.
      const paused = await guardPaused(env, 'dogear:uploads');
      if (paused) {
        const when = paused.until ? ` until ${new Date(paused.until).toISOString().slice(11, 16)} UTC` : '';
        return error(503, 'paused', `New pictures and files are paused${when} to keep within the free plan. Writing and syncing still work.`,
          { headers: { 'Retry-After': String(retryAfter(paused)) } });
      }
      const page = url.searchParams.get('page') || '';
      if (!ID_RE.test(page)) return bad('page is not a page id');
      const name = (url.searchParams.get('name') || 'file').replace(/[\u0000-\u001f\\/]/g, '_').slice(0, 200) || 'file';
      const type = String(req.headers.get('content-type') || 'application/octet-stream').split(';')[0].trim().toLowerCase().slice(0, 100);
      const size = Number(req.headers.get('content-length') || 0);
      if (size > LIMITS.fileBytes) return error(413, 'too_large', `Files can be up to ${LIMITS.fileBytes / 1024 / 1024} MB`);
      const tot = await totals(env.DB);
      if (tot.file_bytes + size > LIMITS.totalFileBytes) return error(507, 'full', 'File storage is full (5 GB)');
      const buf = await req.arrayBuffer();
      if (buf.byteLength > LIMITS.fileBytes) return error(413, 'too_large', `Files can be up to ${LIMITS.fileBytes / 1024 / 1024} MB`);
      if (!buf.byteLength) return bad('The file is empty');
      const key = randomKey(24);
      await env.FILES.put(`files/${key}`, buf, { httpMetadata: { contentType: type } });
      await env.DB.prepare(`INSERT INTO files (key, page_id, name, type, size, created_at) VALUES (?, ?, ?, ?, ?, ?)`)
        .bind(key, page, name, type, buf.byteLength, now()).run();
      return json({ file: { key, name, type, size: buf.byteLength } }, { status: 201 });
    },

    'GET /api/v1/files/:key': async (req, env, ctx, { key }) => {
      if (!FILE_RE.test(key)) return error(404, 'not_found', 'No such file');
      const r = await env.DB.prepare(`SELECT f.key, f.name, f.type, p.space_id FROM files f LEFT JOIN pages p ON p.id = f.page_id WHERE f.key = ?`).bind(key).first();
      if (r && r.space_id && !(await access(env, ctx)).can(r.space_id, 'viewer')) return error(404, 'not_found', 'No such file');
      return serveFile(env, r, 'private, max-age=31536000, immutable');
    },

    // Everything, for a backup or to move elsewhere (the page turns it into Markdown files).
    'GET /api/v1/export': async (req, env, ctx) => {
      const S = inSpaces('space_id', (await access(env, ctx)).ids);
      const { results } = await env.DB.prepare(`SELECT * FROM pages WHERE ${S.sql}`).bind(...S.binds).all();
      return json({ app: 'dogear', exported_at: new Date().toISOString(), pages: results.map((r) => rowOut(r, { content: true })) });
    },

    // For Kennel and the dashboard (an Access service token may read this one).
    'GET /api/v1/health': async (req, env) => {
      const t = await totals(env.DB);
      const problems = [];
      if (t.bytes > LIMITS.totalBytes * 0.8) problems.push('Page storage is over 80% full');
      if (t.file_bytes > LIMITS.totalFileBytes * 0.8) problems.push('File storage is over 80% full');
      if (t.pages > LIMITS.pages * 0.9) problems.push('Over 90% of the page limit');
      return json({ ok: !problems.length, problems, pages: t.pages, bytes: t.bytes, files: t.files, file_bytes: t.file_bytes, files_ready: !!env.FILES, updated: new Date().toISOString() });
    },
  });
}

// A page's space: its parent's (made in the same batch or already saved), else the one asked
// for, else the person's private space. Creating needs editor rights there.
async function createPages(env, list, ctx = {}) {
  const db = env.DB;
  const a = await access(env, ctx);
  const spaceOf = new Map();
  const tot = await totals(db);
  if (tot.pages + list.length > LIMITS.pages) return error(507, 'full', `You have reached ${LIMITS.pages} pages. Empty the trash or delete old pages.`);
  const t = now();
  const stmts = [];
  const made = [];
  let bytes = 0;
  for (const body of list) {
    const { fields: f, err, code } = cleanFields(body, { creating: true });
    if (err) return error(code === 'too_large' ? 413 : 400, code || 'bad_request', err);
    const id = body.id == null ? randomKey(16) : String(body.id);
    if (!ID_RE.test(id)) return bad('id must be 8-32 letters, digits, - or _');
    let space = null;
    if (f.parent_id) {
      if (!spaceOf.has(f.parent_id)) {
        const r = await db.prepare(`SELECT space_id FROM pages WHERE id = ?`).bind(f.parent_id).first();
        spaceOf.set(f.parent_id, r ? r.space_id : null);
      }
      space = spaceOf.get(f.parent_id);
    }
    if (!space) space = typeof body.space_id === 'string' && a.role(body.space_id) ? body.space_id : a.personal;
    if (!a.can(space, 'editor')) return error(403, 'read_only', 'You can view this space but not add to it');
    spaceOf.set(id, space);
    bytes += (f.content || '[]').length;
    stmts.push(insertStatement(db, id, f, t, space));
    if (f._blocks) stmts.push(...linkStatements(db, id, f._blocks));
    made.push({ id, f });
  }
  if (tot.bytes + bytes > LIMITS.totalBytes) return error(507, 'full', 'Storage is full (400 MB of pages)');
  try {
    for (let i = 0; i < stmts.length; i += 100) await db.batch(stmts.slice(i, i + 100));
  } catch (err) {
    if (/UNIQUE|PRIMARY KEY/i.test(String(err && err.message))) return error(409, 'exists', 'A page with that id already exists');
    throw err;
  }
  return made.map(({ id, f }) => ({ id, space_id: spaceOf.get(id), rev: 1, created_at: t, updated_at: t, parent_id: f.parent_id ?? null, kind: f.kind || 'page' }));
}

// 403/404 unless this person can change the page's space.
async function needEditor(env, ctx, id) {
  const a = await access(env, ctx);
  const r = await env.DB.prepare(`SELECT space_id FROM pages WHERE id = ?`).bind(id).first();
  if (!r) return null; // the route says what is missing
  if (!a.can(r.space_id, 'viewer')) return error(404, 'not_found', 'That page was deleted');
  if (!a.can(r.space_id, 'editor')) return error(403, 'read_only', 'You can view this space but not change it');
  return null;
}

async function canSee(env, ctx, id) {
  const r = await env.DB.prepare(`SELECT space_id FROM pages WHERE id = ?`).bind(id).first();
  return !!r && (await access(env, ctx)).can(r.space_id, 'viewer');
}

export async function serveFile(env, r, cache) {
  if (!r || !env.FILES) return error(404, 'not_found', 'No such file');
  const obj = await env.FILES.get(`files/${r.key}`);
  if (!obj) return error(404, 'not_found', 'No such file');
  const inline = INLINE_TYPES.test(r.type);
  const h = new Headers({
    'content-type': inline ? r.type : 'application/octet-stream',
    'cache-control': cache,
    'x-content-type-options': 'nosniff',
    'content-security-policy': "default-src 'none'; sandbox",
    'content-disposition': `${inline ? 'inline' : 'attachment'}; filename*=UTF-8''${encodeURIComponent(r.name)}`,
  });
  return new Response(obj.body, { headers: h });
}

// Shared pages (no sign-in): one indexed row per request, cached at the edge for a minute.
export const publicApi = router({
  ...listRoutes,
  'GET /api/public/:key': async (req, env) => {
    const key = new URL(req.url).pathname.split('/')[3];
    if (!SHARE_RE.test(key)) return error(404, 'not_found', 'This page is not shared');
    const r = await env.DB.prepare(`SELECT id, title, icon, cover, content, updated_at FROM pages
      WHERE share_key = ? AND trashed_at IS NULL`).bind(key).first();
    if (!r) return error(404, 'not_found', 'This page is not shared (or no longer)');
    return json({ page: { title: r.title, icon: r.icon, cover: r.cover, updated_at: r.updated_at, content: parseJson(r.content, []) } },
      { cache: 'public, max-age=60' });
  },
  'GET /api/public/:key/files/:file': async (req, env, ctx, { key, file }) => {
    if (!SHARE_RE.test(key) || !FILE_RE.test(file)) return error(404, 'not_found', 'No such file');
    const r = await env.DB.prepare(`SELECT f.key, f.name, f.type FROM files f JOIN pages p ON p.id = f.page_id
      WHERE f.key = ? AND p.share_key = ? AND p.trashed_at IS NULL`).bind(file, key).first();
    return serveFile(env, r, 'public, max-age=3600');
  },
}, { prefix: '/api/public/' });
