// Who is asking, and which spaces they may use with which role. The one seam for people:
//   - the owner (ALLOWED_EMAIL, plus their phones and API keys) is user 'owner'. They own their
//     private space and every shared space, and can use every Dogear feature;
//   - people invited through Collar (the shared sign-in) are "members": they get their own
//     private space, plus the shared spaces Collar gives them a role in (scope = space id).
//     They can use pages, tasks and spaces only (see MEMBER_PATHS in worker.js).
// Nobody, not even the owner, sees someone else's private space.
//
// Roles: viewer < editor < owner. Viewers read; editors change pages and tasks; owners also
// rename, delete and share the space.
import { collarRole } from './lib/collar.js';

export const OWNER_USER = 'owner';
export const PERSONAL = 'personal-owner';
export const ROLES = ['viewer', 'editor', 'owner'];
const RANK = { viewer: 1, editor: 2, owner: 3 };
export const SPACE_ID = /^[A-Za-z0-9_-]{8,40}$/;
const USER_ID = /^[A-Za-z0-9_-]{1,30}$/;

export function personalId(userId) { return userId === OWNER_USER ? PERSONAL : `personal-${userId}`; }

// ctx.member = the Collar user (set by the Worker after sign-in) for anyone but the owner.
function userOf(ctx) {
  const m = ctx && ctx.member;
  if (!m) return { id: OWNER_USER, owner: true };
  if (!USER_ID.test(String(m.userId))) throw new Error('bad Collar user id');
  return { id: m.userId, owner: false, email: m.email, name: m.name || '' };
}

function roleFor(user, member, s) {
  if (s.kind === 'personal') return s.owner_user === user.id ? 'owner' : null;
  if (user.owner || s.owner_user === user.id) return 'owner';
  const r = collarRole(member, s.id, ROLES);
  if (r === 'admin') return 'owner';
  return RANK[r] ? r : null;
}

// One small read per request (spaces are few: a private one per person plus shared ones).
export async function access(env, ctx = {}) {
  if (ctx && ctx._access) return ctx._access;
  const user = userOf(ctx);
  const read = () => env.DB.prepare(`SELECT id, name, icon, kind, owner_user, pos, created_at, updated_at
    FROM spaces ORDER BY pos, created_at LIMIT 200`).all();
  let { results } = await read();
  const personal = personalId(user.id);
  if (!results.some((s) => s.id === personal)) {
    // A member's first visit: make their private space (the owner's comes with migration 7).
    const t = Date.now();
    await env.DB.prepare(`INSERT INTO spaces (id, name, icon, kind, owner_user, pos, created_at, updated_at)
      VALUES (?, 'Private', NULL, 'personal', ?, 'a', ?, ?) ON CONFLICT(id) DO NOTHING`).bind(personal, user.id, t, t).run();
    ({ results } = await read());
  }
  const spaces = [];
  for (const s of results) {
    const role = roleFor(user, ctx && ctx.member, s);
    if (role) spaces.push({ ...s, role });
  }
  const byId = new Map(spaces.map((s) => [s.id, s]));
  const a = {
    user,
    spaces,
    ids: spaces.map((s) => s.id),
    personal,
    role(id) { return byId.get(id)?.role || null; },
    can(id, need = 'viewer') { const r = byId.get(id)?.role; return !!r && RANK[r] >= RANK[need]; },
  };
  if (ctx) ctx._access = a;
  return a;
}

// "col IN (?, ?)" for the spaces a person can see, with its values. No spaces: matches nothing.
export function inSpaces(col, ids) {
  if (!ids.length) return { sql: '0', binds: [] };
  return { sql: `${col} IN (${ids.map(() => '?').join(', ')})`, binds: ids };
}
