// Park and Bone, through a service binding to Park's ParkDogear entrypoint
// (binding PARK in wrangler.jsonc). Nothing here is reachable without Access
// or a device token, and Park itself has no web address for these calls.
//
//   POST /api/v1/park/yap                 { title, text } -> { url }  a Yap pad holding a page
//   GET  /api/v1/park/leash               Leash boards that can be imported
//   POST /api/v1/park/leash/:id/import    { parent_id? } -> { page }  a new database from a board
//   POST /api/v1/files/:key/bone          { title?, days? } -> { url }  a Bone share link for a file
import { json, error } from './lib/http.js';
import { ID_RE } from './text.js';

const BOARD_RE = /^[A-Za-z0-9_-]{22}$/;
const FILE_RE = /^[A-Za-z0-9_-]{8,40}$/;
// Park's own limit for one call; Dogear's files are 20 MB at most anyway.
const BONE_MAX = 25 * 1024 * 1024;
const LABEL_COLORS = ['red', 'orange', 'yellow', 'green', 'blue', 'purple'];
const escapeHtml = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

const notSetUp = () => error(503, 'not_set_up', 'Park is not connected yet: add the PARK service binding (see the README)');

async function readBody(req) {
  try { return await req.json(); } catch { return {}; }
}

// Park answers { ok: false, code, error, status } instead of throwing.
function parkFailed(r) {
  const status = r && Number.isInteger(r.status) && r.status >= 400 && r.status < 600 ? r.status : 502;
  return error(status === 500 ? 502 : status, (r && r.code) || 'park_error', (r && r.error) || 'Park could not do that');
}

async function rpc(fn) {
  try {
    return await fn();
  } catch (err) {
    console.error('park rpc', err && err.message);
    return { ok: false, status: 502, code: 'park_unreachable', error: 'Park could not be reached' };
  }
}

// Positions for n rows in order: fixed-width base-62 strings, so they sort as given.
const DIGITS = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz';
export function positions(n) {
  const out = [];
  for (let i = 0; i < n; i++) {
    let v = (i + 1) * 16; let s = '';
    for (let k = 0; k < 4; k++) { s = DIGITS[v % 62] + s; v = Math.floor(v / 62); }
    out.push(`V${s}`);
  }
  return out;
}

const sid = (i, p) => `${p}${String(i).padStart(4, '0')}`.slice(0, 8);

// A Leash board as a Dogear database: one row per card, its list as Status,
// so the Board view shows the same columns.
export function leashToPages(board, { parentId = null, newKey }) {
  const dbId = newKey(16);
  const listOpts = board.lists.map((l, i) => ({ id: sid(i, 'l'), name: l.title || 'Untitled list', color: i === board.lists.length - 1 ? 'green' : i === 0 ? 'gray' : 'blue' }));
  const optOf = new Map(board.lists.map((l, i) => [l.id, listOpts[i].id]));
  const labels = Array.from({ length: board.labels || 6 }, (_, i) => ({ id: sid(i + 1, 'c'), name: `Label ${i + 1}`, color: LABEL_COLORS[i % LABEL_COLORS.length] }));
  const P = { list: 'pList', done: 'pDone', due: 'pDue', label: 'pLabel', who: 'pWho' };
  const schema = {
    props: [
      { id: P.list, name: 'List', type: 'status', options: listOpts },
      { id: P.done, name: 'Done', type: 'checkbox' },
      { id: P.due, name: 'Due', type: 'date' },
      { id: P.label, name: 'Label', type: 'select', options: labels },
      { id: P.who, name: 'Who', type: 'text' },
    ],
    views: [
      { id: 'vBoard', name: 'Board', type: 'board', group: P.list, filters: [], sorts: [], hidden: [] },
      { id: 'vTable', name: 'Table', type: 'table', filters: [], sorts: [], hidden: [] },
    ],
  };
  const pages = [{ id: dbId, kind: 'db', title: (board.title || 'Leash board').slice(0, 200), icon: '📋', parent_id: parentId, schema }];
  // Cards grouped by list in the board's order, then their own order.
  const listIndex = new Map(board.lists.map((l, i) => [l.id, i]));
  const cards = [...board.cards].sort((a, b) => (listIndex.get(a.list) ?? 1e9) - (listIndex.get(b.list) ?? 1e9) || a.o - b.o);
  const pos = positions(cards.length);
  cards.forEach((c, i) => {
    const props = {};
    if (optOf.has(c.list)) props[P.list] = optOf.get(c.list);
    if (c.done) props[P.done] = true;
    if (c.due) props[P.due] = c.due;
    if (c.label && labels[c.label - 1]) props[P.label] = labels[c.label - 1].id;
    if (c.who) props[P.who] = c.who.slice(0, 200);
    const lines = String(c.text || '').split('\n');
    const title = lines.shift().trim().slice(0, 200) || 'Untitled';
    const body = [...lines, ...(c.notes ? ['', ...String(c.notes).split('\n')] : [])].join('\n').trim();
    const content = body ? body.split('\n').map((t, n) => ({ id: `b${i.toString(36)}x${n.toString(36)}`, type: 'p', text: escapeHtml(t), indent: 0 })) : [];
    pages.push({ id: newKey(16), parent_id: dbId, kind: 'page', title, pos: pos[i], props, content });
  });
  return pages;
}

export function parkRoutes({ createPages, randomKey, limits }) {
  return {
    'POST /api/v1/park/yap': async (req, env) => {
      if (!env.PARK) return notSetUp();
      const body = await readBody(req);
      const text = typeof body.text === 'string' ? body.text : '';
      if (text.length > 200_000) return error(413, 'too_large', 'Yap pads hold 200,000 characters at most');
      const r = await rpc(() => env.PARK.newYap({ title: String(body.title || 'From Dogear').slice(0, 80), text }));
      return r.ok ? json({ url: r.url, title: r.title }, { status: 201 }) : parkFailed(r);
    },

    'GET /api/v1/park/leash': async (req, env) => {
      if (!env.PARK) return notSetUp();
      const r = await rpc(() => env.PARK.leashBoards());
      return r.ok ? json({ boards: r.boards }) : parkFailed(r);
    },

    'POST /api/v1/park/leash/:id/import': async (req, env, ctx, { id }) => {
      if (!env.PARK) return notSetUp();
      if (!BOARD_RE.test(id)) return error(404, 'not_found', 'No such board');
      const body = await readBody(req);
      const parentId = body.parent_id == null ? null : String(body.parent_id);
      if (parentId !== null && !ID_RE.test(parentId)) return error(400, 'bad_request', 'parent_id is not a page id');
      const r = await rpc(() => env.PARK.leashBoard({ id }));
      if (!r.ok) return parkFailed(r);
      const pages = leashToPages(r, { parentId, newKey: randomKey });
      if (pages.length > limits.batch * 10) return error(413, 'too_large', 'That board has too many cards to import');
      // In batches, the database first so its rows have a parent.
      const made = [];
      for (let i = 0; i < pages.length; i += limits.batch) {
        const res = await createPages(env, pages.slice(i, i + limits.batch));
        if (res instanceof Response) return res;
        made.push(...res);
      }
      return json({ page: made[0], rows: made.length - 1 }, { status: 201 });
    },

    'POST /api/v1/files/:key/bone': async (req, env, ctx, { key }) => {
      if (!env.PARK) return notSetUp();
      if (!FILE_RE.test(key) || !env.FILES) return error(404, 'not_found', 'No such file');
      const row = await env.DB.prepare(`SELECT key, name, type, size FROM files WHERE key = ?`).bind(key).first();
      if (!row) return error(404, 'not_found', 'No such file');
      if (row.size > BONE_MAX) return error(413, 'too_large', 'That file is too big to send with Bone from here');
      const obj = await env.FILES.get(`files/${key}`);
      if (!obj) return error(404, 'not_found', 'No such file');
      const bytes = new Uint8Array(await obj.arrayBuffer());
      const body = await readBody(req);
      const days = Number.isInteger(body.days) && body.days >= 1 && body.days <= 365 ? body.days : 30;
      const r = await rpc(() => env.PARK.shareFile({ title: String(body.title || row.name).slice(0, 80), name: row.name, type: row.type, bytes, days }));
      return r.ok ? json({ url: r.url, expires: r.expires ?? null }, { status: 201 }) : parkFailed(r);
    },
  };
}
