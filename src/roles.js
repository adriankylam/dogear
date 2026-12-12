// Who is asking, and which spaces they may use with which role. This is the one seam for
// people and roles: today Dogear has one person (the owner, ALLOWED_EMAIL), who owns every
// space. When the shared sign-in service (Collar) exists, access() asks it instead
// (whoami + membership per space) and nothing else in Dogear changes.
//
// Roles: viewer < editor < owner. Viewers read; editors change pages and tasks; owners also
// rename, delete and (later) share the space.

export const OWNER_USER = 'owner';
export const PERSONAL = 'personal-owner';
const RANK = { viewer: 1, editor: 2, owner: 3 };
export const SPACE_ID = /^[A-Za-z0-9_-]{8,40}$/;

// One small read per request (spaces are few: a private one per person plus shared ones).
export async function access(env, ctx = {}) {
  if (ctx._access) return ctx._access;
  const { results } = await env.DB.prepare(`SELECT id, name, icon, kind, owner_user, pos, created_at, updated_at
    FROM spaces ORDER BY pos, created_at LIMIT 200`).all();
  const spaces = results.map((s) => ({ ...s, role: 'owner' }));
  const byId = new Map(spaces.map((s) => [s.id, s]));
  const personal = spaces.find((s) => s.kind === 'personal' && s.owner_user === OWNER_USER)?.id || PERSONAL;
  const a = {
    user: { id: OWNER_USER },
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
