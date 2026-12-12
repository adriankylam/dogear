// A stand-in for Collar's CollarApp entrypoint (app 'dogear'): users by email, grants by scope.
export function fakeCollar() {
  const users = new Map(); // email -> { userId, email, name, status }
  const grants = new Map(); // `${userId}|${scope}` -> role
  let n = 0;
  const scopesOf = (id) => Object.fromEntries([...grants].filter(([k]) => k.startsWith(id + '|')).map(([k, r]) => [k.split('|')[1], r]));
  const c = {
    users, grants,
    async whoami(email) {
      const u = users.get(email);
      if (!u || ![...grants.keys()].some((k) => k.startsWith(u.userId + '|'))) return { ok: true, user: null };
      return { ok: true, user: { ...u, owner: false, admin: false, scopes: scopesOf(u.userId) } };
    },
    async invite({ email, name, scope, role }) {
      let u = users.get(email);
      const created = !u;
      if (!u) { u = { userId: `u_test${++n}`, email, name, status: 'active' }; users.set(email, u); }
      grants.set(`${u.userId}|${scope}`, role);
      return { ok: true, created, user: u };
    },
    async listMembers(scope) {
      return { ok: true, members: [...grants].filter(([k]) => k.endsWith('|' + scope)).map(([k, role]) => {
        const u = [...users.values()].find((x) => x.userId === k.split('|')[0]);
        return { ...u, role };
      }) };
    },
    async setRole({ userId, scope, role }) { grants.set(`${userId}|${scope}`, role); return { ok: true }; },
    async removeRole({ userId, scope }) { grants.delete(`${userId}|${scope}`); return { ok: true }; },
  };
  return c;
}

