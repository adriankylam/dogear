// Spaces: each person's private space plus shared ones (Family, Shopping...). The page tree
// response lists the spaces a person can use; these routes make, rename and delete shared
// spaces and move a page (with everything inside it) from one space to another.

import { json, error } from './lib/http.js';
import { access, SPACE_ID, ROLES } from './roles.js';
import { SUBTREE, IN_SUBTREE, deleteForever } from './api.js';

export const SPACE_LIMITS = { spaces: 50, name: 80 };
const POS = /^[0-9A-Za-z]{1,64}$/;

function newSpaceId() {
  const abc = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';
  return 'sp-' + Array.from(crypto.getRandomValues(new Uint8Array(16)), (x) => abc[x % 62]).join('');
}

async function body(req) { try { return await req.json(); } catch { return null; } }

function cleanName(v) { return String(v ?? '').replace(/\s+/g, ' ').trim().slice(0, SPACE_LIMITS.name); }

async function spaceRow(env, id) {
  return env.DB.prepare('SELECT id, name, icon, kind, owner_user, pos, created_at, updated_at FROM spaces WHERE id = ?').bind(id).first();
}

export const spaceRoutes = {
  'GET /api/v1/spaces': async (req, env, ctx) => {
    const a = await access(env, ctx);
    return json({ spaces: a.spaces, personal: a.personal, user: a.user });
  },

  // { name, icon?, id? } -> a new shared space, owned by whoever makes it.
  'POST /api/v1/spaces': async (req, env, ctx) => {
    const a = await access(env, ctx);
    const b = await body(req);
    const name = cleanName(b && b.name);
    if (!name) return error(400, 'bad_request', 'A space needs a name');
    const id = b && b.id != null ? String(b.id) : newSpaceId();
    if (!SPACE_ID.test(id)) return error(400, 'bad_request', 'id must be 8-40 letters, digits, - or _');
    if (a.spaces.length >= SPACE_LIMITS.spaces) return error(507, 'full', `You can be in up to ${SPACE_LIMITS.spaces} spaces`);
    const icon = b.icon ? String(b.icon).slice(0, 16) : null;
    const pos = POS.test(String(b.pos || '')) ? String(b.pos) : 'm';
    const t = Date.now();
    try {
      await env.DB.prepare(`INSERT INTO spaces (id, name, icon, kind, owner_user, pos, created_at, updated_at)
        VALUES (?, ?, ?, 'shared', ?, ?, ?, ?)`).bind(id, name, icon, a.user.id, pos, t, t).run();
    } catch (err) {
      if (/UNIQUE|PRIMARY KEY/i.test(String(err && err.message))) return error(409, 'exists', 'A space with that id already exists');
      throw err;
    }
    return json({ space: { ...(await spaceRow(env, id)), role: 'owner' } }, { status: 201 });
  },

  'PATCH /api/v1/spaces/:id': async (req, env, ctx, { id }) => {
    const a = await access(env, ctx);
    if (!a.role(id)) return error(404, 'not_found', 'No such space');
    if (!a.can(id, 'owner')) return error(403, 'not_owner', 'Only the space owner can change it');
    const b = await body(req);
    if (!b || typeof b !== 'object') return error(400, 'bad_request', 'Send a JSON object');
    const sets = [];
    const vals = [];
    if ('name' in b) {
      const name = cleanName(b.name);
      if (!name) return error(400, 'bad_request', 'A space needs a name');
      sets.push('name = ?'); vals.push(name);
    }
    if ('icon' in b) { sets.push('icon = ?'); vals.push(b.icon ? String(b.icon).slice(0, 16) : null); }
    if ('pos' in b) {
      if (!POS.test(String(b.pos))) return error(400, 'bad_request', 'pos must be 1-64 letters or digits');
      sets.push('pos = ?'); vals.push(String(b.pos));
    }
    if (!sets.length) return error(400, 'bad_request', 'Nothing to change');
    sets.push('updated_at = ?'); vals.push(Date.now());
    await env.DB.prepare(`UPDATE spaces SET ${sets.join(', ')} WHERE id = ?`).bind(...vals, id).run();
    return json({ space: { ...(await spaceRow(env, id)), role: a.role(id) } });
  },

  // Only an empty shared space can go: its pages, projects and tasks must be moved or deleted
  // first. Pages in its trash are deleted for good with it.
  'DELETE /api/v1/spaces/:id': async (req, env, ctx, { id }) => {
    const db = env.DB;
    const a = await access(env, ctx);
    const s = a.spaces.find((x) => x.id === id);
    if (!s) return error(404, 'not_found', 'No such space');
    if (s.kind === 'personal') return error(400, 'personal', "A private space can't be deleted");
    if (!a.can(id, 'owner')) return error(403, 'not_owner', 'Only the space owner can delete it');
    const [page, project, task] = await Promise.all([
      db.prepare('SELECT 1 AS x FROM pages WHERE space_id = ? AND trashed_at IS NULL LIMIT 1').bind(id).first(),
      db.prepare('SELECT 1 AS x FROM projects WHERE space_id = ? LIMIT 1').bind(id).first(),
      db.prepare('SELECT 1 AS x FROM tasks WHERE space_id = ? LIMIT 1').bind(id).first(),
    ]);
    if (page || project || task) return error(409, 'not_empty', 'Move or delete the pages, projects and tasks in this space first');
    const { results } = await db.prepare('SELECT id FROM pages WHERE space_id = ? LIMIT 2000').bind(id).all();
    await deleteForever(env, results.map((r) => r.id));
    await db.prepare('DELETE FROM spaces WHERE id = ?').bind(id).run();
    // Its roles in the shared sign-in go too (best effort: a leftover role opens nothing).
    if (env.COLLAR) {
      try {
        const r = await env.COLLAR.listMembers(id);
        for (const m of (r && r.ok && r.members) || []) await env.COLLAR.removeRole({ userId: m.userId, scope: id, by: byId(a) });
      } catch (err) { console.error('collar cleanup', err); }
    }
    return json({ ok: true });
  },

  // ---- People in a shared space (roles live in Collar, the shared sign-in; scope = space id) ----
  'GET /api/v1/spaces/:id/members': async (req, env, ctx, { id }) => {
    const a = await access(env, ctx);
    const s = a.spaces.find((x) => x.id === id);
    if (!s) return error(404, 'not_found', 'No such space');
    if (s.kind === 'personal') return json({ members: [], canManage: false, available: !!env.COLLAR });
    if (!env.COLLAR) return json({ members: [], canManage: false, available: false });
    const r = await env.COLLAR.listMembers(id);
    if (!r || !r.ok) return collarError(r);
    const members = r.members.map((m) => ({ userId: m.userId, email: m.email, name: m.name || '', role: m.role, status: m.status }));
    return json({ members, canManage: a.can(id, 'owner'), available: true, you: a.user.owner ? null : a.user.id });
  },

  // { email, name?, role } -> invites the person to this space through Collar. They see it
  // the next time they open Dogear.
  'POST /api/v1/spaces/:id/members': async (req, env, ctx, { id }) => {
    const a = await access(env, ctx);
    const fail = manageCheck(env, a, id);
    if (fail) return fail;
    const b = await body(req);
    const email = String((b && b.email) || '').trim().toLowerCase();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || email.length > 200) return error(400, 'bad_request', 'Enter an email address');
    const role = String((b && b.role) || 'editor');
    if (!ROLES.includes(role)) return error(400, 'bad_request', 'Role must be viewer, editor or owner');
    const name = String((b && b.name) || '').replace(/\s+/g, ' ').trim().slice(0, 80);
    const r = await env.COLLAR.invite({ email, name, scope: id, role, by: byId(a) });
    if (!r || !r.ok) return collarError(r);
    return json({ ok: true, created: !!r.created }, { status: 201 });
  },

  'PATCH /api/v1/spaces/:id/members/:userId': async (req, env, ctx, { id, userId }) => {
    const a = await access(env, ctx);
    const fail = manageCheck(env, a, id);
    if (fail) return fail;
    const b = await body(req);
    const role = String((b && b.role) || '');
    if (!ROLES.includes(role)) return error(400, 'bad_request', 'Role must be viewer, editor or owner');
    const r = await env.COLLAR.setRole({ userId, scope: id, role, by: byId(a) });
    if (!r || !r.ok) return collarError(r);
    return json({ ok: true });
  },

  'DELETE /api/v1/spaces/:id/members/:userId': async (req, env, ctx, { id, userId }) => {
    const a = await access(env, ctx);
    // Anyone may leave a space; only its owners remove others.
    if (!(a.role(id) && userId === a.user.id)) {
      const fail = manageCheck(env, a, id);
      if (fail) return fail;
    } else if (!env.COLLAR) return error(503, 'no_collar', 'Sharing is not set up');
    const r = await env.COLLAR.removeRole({ userId, scope: id, by: byId(a) });
    if (!r || !r.ok) return collarError(r);
    return json({ ok: true });
  },

  // The owner of this Dogear makes a phone link code for someone in a shared space, so that
  // person (or a demo account, e.g. for App Review) can link the iPhone app without signing in
  // on the web first. Only the Dogear owner may: a link code acts as that person.
  'POST /api/v1/spaces/:id/members/:userId/device': async (req, env, ctx, { id, userId }) => {
    const a = await access(env, ctx);
    const fail = manageCheck(env, a, id);
    if (fail) return fail;
    if (!a.user.owner) return error(403, 'owner_only', 'Only the owner of this Dogear can make link codes for other people');
    const r = await env.COLLAR.listMembers(id);
    if (!r || !r.ok) return collarError(r);
    const m = (r.members || []).find((x) => x.userId === userId);
    if (!m) return error(404, 'not_found', 'That person is not in this space');
    const b = await body(req);
    const name = String((b && b.name) || `${m.name || m.email}'s iPhone`).replace(/\s+/g, ' ').trim().slice(0, 60) || 'iPhone';
    const t = await env.COLLAR.issueDeviceToken({ userId, label: name });
    if (!t || !t.ok) return collarError(t);
    const server = new URL(req.url).origin;
    const pair = `dogear://pair?server=${encodeURIComponent(server)}&token=${t.device.token}&name=${encodeURIComponent(name)}`;
    return json({ device: { id: t.device.id, name }, pair }, { status: 201 });
  },

  // { space_id, pos? } -> the page and everything inside it (database rows, sub-pages, files)
  // move to the top level of that space. Needs editor rights in both spaces.
  'POST /api/v1/pages/:id/move': async (req, env, ctx, { id }) => {
    const db = env.DB;
    const a = await access(env, ctx);
    const b = await body(req);
    const to = b && String(b.space_id || '');
    const cur = await db.prepare('SELECT id, space_id, trashed_at FROM pages WHERE id = ?').bind(id).first();
    if (!cur || !a.can(cur.space_id, 'viewer')) return error(404, 'not_found', 'That page was deleted');
    if (!a.role(to)) return error(404, 'not_found', 'No such space');
    if (!a.can(cur.space_id, 'editor') || !a.can(to, 'editor')) return error(403, 'read_only', 'You need to be able to edit both spaces');
    if (cur.trashed_at != null) return error(409, 'in_trash', 'Restore the page first');
    if (cur.space_id === to) return json({ ok: true, moved: 0 });
    const pos = POS.test(String(b.pos || '')) ? String(b.pos) : 'm';
    const t = Date.now();
    const from = cur.space_id;
    const { results } = await db.prepare(`${SUBTREE} SELECT id FROM sub`).bind(id).all();
    const stmts = [
      db.prepare(`UPDATE pages SET space_id = ?, updated_at = ?, rev = rev + 1 WHERE ${IN_SUBTREE}`).bind(to, t, id),
      db.prepare('UPDATE pages SET parent_id = NULL, pos = ? WHERE id = ?').bind(pos, id),
    ];
    // People who can see the old space but not the new one drop these pages on their next sync.
    for (const r of results) {
      stmts.push(db.prepare(`INSERT INTO gone (id, at, space_id) VALUES (?, ?, ?)
        ON CONFLICT(id) DO UPDATE SET at = excluded.at, space_id = excluded.space_id`).bind(r.id, t, from));
    }
    for (let i = 0; i < stmts.length; i += 100) await db.batch(stmts.slice(i, i + 100));
    return json({ ok: true, moved: results.length, space_id: to, updated_at: t });
  },
};

// The Collar user id of whoever acts (null for the owner, whom Collar knows by email).
function byId(a) { return a.user.owner ? null : a.user.id; }

function manageCheck(env, a, id) {
  const s = a.spaces.find((x) => x.id === id);
  if (!s) return error(404, 'not_found', 'No such space');
  if (s.kind === 'personal') return error(400, 'personal', "A private space can't be shared. Make a shared space instead.");
  if (!a.can(id, 'owner')) return error(403, 'not_owner', 'Only the space owner can change who is in it');
  if (!env.COLLAR) return error(503, 'no_collar', 'Sharing is not set up (Dogear has no COLLAR binding)');
  return null;
}

function collarError(r) {
  if (!r) return error(503, 'collar_unavailable', 'The shared sign-in did not answer. Try again in a minute.');
  const status = r.status >= 400 && r.status < 600 ? r.status : 503;
  return error(status, r.code || 'collar_error', r.error || 'The shared sign-in refused that');
}
