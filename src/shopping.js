// Shopping lists. A shopping list is an ordinary page (to-do blocks, shareable with a list link)
// that is marked as one in meta, which also keeps its favourites and what was bought before:
//   meta 'shop:list:<pageId>'  { favs: [name], hist: { itemKey: { name, n, last } } }
//   meta 'shop:products'       { itemKey: { woolworths: url, coles: url } }   (every list)
// The same list screen (public/list/shopui.js) runs in the app (/api/v1/shopping/...) and on
// the list link (/api/public/list/KEY/...). No new tables, so no migration.

import { json, error } from './lib/http.js';
import { parse, escapeHtml, blockId, saveBlocks, loadPage, applyOps, view } from './lists.js';
import { access } from './roles.js';
import { mergeText, placeFor, plainText, itemKey, searchTerm, cleanProductUrl, STORES } from '../public/list/shopping.js';

const ID_RE = /^[A-Za-z0-9_-]{8,40}$/;
const KEY_RE = /^[A-Za-z0-9_-]{20,40}$/;
const MAX_PRODUCTS = 2000;
const MAX_HIST = 300;
const MAX_FAVS = 100;
const MAX_OPS = 50;

async function metaGet(env, key, d) {
  const row = await env.DB.prepare('SELECT value FROM meta WHERE key = ?').bind(key).first();
  if (!row) return d;
  try { return JSON.parse(row.value) ?? d; } catch { return d; }
}
async function metaSet(env, key, value) {
  if (value == null) return env.DB.prepare('DELETE FROM meta WHERE key = ?').bind(key).run();
  return env.DB.prepare('INSERT INTO meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value').bind(key, JSON.stringify(value)).run();
}
const listMeta = (env, id) => metaGet(env, `shop:list:${id}`, null);
const productsOf = (env) => metaGet(env, 'shop:products', {});

// What the list screen needs besides the blocks, or null for a list that isn't a shopping list
// (a packing list shared the same way gets the plain screen).
export async function shopInfo(env, pageId) {
  const m = await listMeta(env, pageId);
  if (!m) return null;
  const products = await productsOf(env);
  const recent = Object.values(m.hist || {}).sort((a, b) => b.last - a.last).slice(0, 60)
    .map(({ name, n, last }) => ({ name, n, last }));
  return { products, favs: m.favs || [], recent };
}

// Ticked items are remembered as "bought" (for Recently bought and suggestions).
export function remember(m, texts, t = Date.now()) {
  const hist = { ...(m.hist || {}) };
  for (const text of texts) {
    const name = searchTerm(text);
    const k = itemKey(name);
    if (!k) continue;
    const cur = hist[k] || { name, n: 0, last: 0 };
    hist[k] = { name: cur.name || name, n: cur.n + 1, last: t };
  }
  const keys = Object.keys(hist);
  if (keys.length > MAX_HIST) {
    for (const k of keys.sort((a, b) => hist[a].last - hist[b].last).slice(0, keys.length - MAX_HIST)) delete hist[k];
  }
  return { ...m, hist };
}

const listOut = async (env, row, out) => ({ ...view({ ...row, content: out.content, rev: out.rev, updated_at: out.at }), shop: await shopInfo(env, row.id) });

// Applies list edits (add, check, edit, delete, clear) with a rev check, retried if someone
// changed the list at the same moment. `load` reads the page row. Returns a Response.
export async function runOps(env, load, ops, { key = null } = {}) {
  if (!Array.isArray(ops) || !ops.length) return error(400, 'bad_request', 'Send { "ops": [...] }');
  if (ops.length > MAX_OPS) return error(400, 'bad_request', `At most ${MAX_OPS} changes at a time`);
  for (let attempt = 0; attempt < 3; attempt++) {
    const row = await load();
    if (!row) return error(404, 'not_found', key ? 'This list is no longer shared' : 'That list was deleted');
    const before = parse(row.content);
    const res = applyOps(before, ops);
    if (res.err) return error(400, 'bad_request', res.err);
    const out = await saveBlocks(env, row, res.blocks, { key });
    if (out.err) return out.err;
    if (!out.rev) continue; // read again and redo the changes on top
    const ticked = ops.filter((o) => o && o.op === 'check' && o.checked)
      .map((o) => before.find((b) => b.id === o.id && b.type === 'todo' && !b.checked)).filter(Boolean).map((b) => plainText(b.text));
    if (ticked.length) {
      const m = await listMeta(env, row.id);
      if (m) await metaSet(env, `shop:list:${row.id}`, remember(m, ticked));
    }
    return json({ list: await listOut(env, row, out) });
  }
  return error(409, 'busy', 'The list is changing a lot right now. Try again.');
}

// ---------- Adding many items at once ----------
export function applyChanges(blocks, changes) {
  const out = blocks.map((b) => ({ ...b }));
  for (const c of changes) {
    const i = c.id ? out.findIndex((b) => b.id === c.id) : -1;
    if (c.op === 'set' && i >= 0) out[i] = { ...out[i], ...c.fields };
    else if (c.op === 'add') {
      const after = placeFor(out, plainText(c.block.text));
      let at = after ? out.findIndex((b) => b.id === after) : -1;
      if (at < 0) { for (let j = out.length - 1; j >= 0; j--) if (out[j].type === 'todo') { at = j; break; } }
      if (at < 0) at = out.length - 1;
      out.splice(at + 1, 0, c.block);
    }
  }
  return out;
}

// "2 onions" onto a list with "1 onion" -> "3 onions"; anything new goes under its aisle heading.
export function mergeLines(blocks, lines) {
  const changes = [];
  let work = blocks.map((b) => ({ ...b }));
  let added = 0;
  let merged = 0;
  for (const line of lines) {
    const text = String(line || '').replace(/^\s*(?:[-*•]|\[ ?\])\s*/, '').replace(/\s+/g, ' ').trim().slice(0, 500);
    if (!text) continue;
    const hit = work.find((b) => b.type === 'todo' && !b.checked && mergeText(plainText(b.text), text) != null);
    const c = hit
      ? { op: 'set', id: hit.id, fields: { text: escapeHtml(mergeText(plainText(hit.text), text)) } }
      : { op: 'add', block: { id: blockId(), type: 'todo', text: escapeHtml(text), checked: false } };
    if (hit) merged++; else added++;
    changes.push(c);
    work = applyChanges(work, [c]);
  }
  return { changes, added, merged };
}

async function addLines(env, load, lines, { key = null } = {}) {
  if (!lines.length) return error(400, 'bad_request', 'Send { "lines": ["2 onions", ...] }');
  for (let attempt = 0; attempt < 3; attempt++) {
    const row = await load();
    if (!row) return error(404, 'not_found', 'That list was deleted');
    const m = mergeLines(parse(row.content), lines);
    const out = await saveBlocks(env, row, applyChanges(parse(row.content), m.changes), { key });
    if (out.err) return out.err;
    if (out.rev) return json({ added: m.added, merged: m.merged, list: await listOut(env, row, out) });
  }
  return error(409, 'busy', 'The list is changing a lot right now. Try again.');
}

// ---------- Favourites and picked products ----------
async function setFav(env, pageId, body) {
  const m = await listMeta(env, pageId);
  if (!m) return error(400, 'bad_request', 'This list is not a shopping list');
  const name = searchTerm(String((body && body.name) || '').slice(0, 200));
  if (!name) return error(400, 'bad_request', 'Which item?');
  const k = itemKey(name);
  let favs = (m.favs || []).filter((f) => itemKey(f) !== k);
  if (body.on) favs = [name, ...favs].slice(0, MAX_FAVS);
  await metaSet(env, `shop:list:${pageId}`, { ...m, favs });
  return json({ favs });
}

async function setProduct(env, body) {
  const store = body && String(body.store || '');
  if (!STORES[store]) return error(400, 'bad_request', 'Store must be woolworths or coles');
  const k = itemKey(searchTerm(String(body.name || '').slice(0, 200)));
  if (!k) return error(400, 'bad_request', 'Which item?');
  let url = null;
  if (body.url) {
    url = cleanProductUrl(store, body.url);
    if (!url) return error(400, 'bad_request', `That isn't a ${STORES[store].name} product link. Open the product on their site and copy its address.`);
  }
  const products = await productsOf(env);
  const cur = { ...(products[k] || {}) };
  if (url) cur[store] = url; else delete cur[store];
  if (Object.keys(cur).length) products[k] = cur; else delete products[k];
  if (Object.keys(products).length > MAX_PRODUCTS) return error(413, 'too_large', 'Too many remembered products');
  await metaSet(env, 'shop:products', products);
  return json({ products });
}

async function readJson(req) { try { return await req.json(); } catch { return null; } }

// The signed-in person's page, checked against their spaces.
async function ownList(env, ctx, id, { write = true } = {}) {
  if (!ID_RE.test(id)) return { err: error(404, 'not_found', 'No such list') };
  const row = await env.DB.prepare('SELECT id, space_id, kind FROM pages WHERE id = ? AND trashed_at IS NULL').bind(id).first();
  const a = await access(env, ctx);
  if (!row || !a.can(row.space_id, 'viewer')) return { err: error(404, 'not_found', 'That list was deleted') };
  if (write && !a.can(row.space_id, 'editor')) return { err: error(403, 'read_only', 'You can view this list but not change it') };
  if (row.kind !== 'page') return { err: error(400, 'bad_request', 'Only pages can be shopping lists') };
  return { row };
}

// Signed-in routes (/api/v1/shopping...). Owner only for now (not in MEMBER_PATHS).
export const shoppingRoutes = {
  // Every shopping list this person can see, with how many items are left.
  'GET /api/v1/shopping': async (req, env, ctx) => {
    const { results } = await env.DB.prepare(`SELECT p.id, p.title, p.icon, p.space_id, p.content, p.edit_key FROM meta m
      JOIN pages p ON p.id = substr(m.key, 11) WHERE m.key LIKE 'shop:list:%' AND p.trashed_at IS NULL`).all();
    const a = await access(env, ctx);
    const lists = results.filter((r) => a.can(r.space_id, 'viewer')).map((r) => ({
      id: r.id, title: r.title, icon: r.icon, space_id: r.space_id, edit_key: r.edit_key || null,
      left: parse(r.content).filter((b) => b.type === 'todo' && !b.checked).length,
    })).sort((x, y) => (x.title || '').localeCompare(y.title || ''));
    return json({ lists });
  },

  // Mark a page as a shopping list ({ list: true }) or back to a plain page ({ list: false }).
  'PUT /api/v1/shopping/:id': async (req, env, ctx, { id }) => {
    const { err } = await ownList(env, ctx, id);
    if (err) return err;
    const body = await readJson(req);
    if (!body || typeof body.list !== 'boolean') return error(400, 'bad_request', 'Send { "list": true } or { "list": false }');
    const m = await listMeta(env, id);
    if (body.list && !m) await metaSet(env, `shop:list:${id}`, { favs: [], hist: {} });
    if (!body.list) await metaSet(env, `shop:list:${id}`, null);
    return json({ id, list: body.list });
  },

  'GET /api/v1/shopping/:id': async (req, env, ctx, { id }) => {
    const { err } = await ownList(env, ctx, id, { write: false });
    if (err) return err;
    const row = await loadPage(env, id);
    return json({ list: { ...view(row), edit_key: row.edit_key || null, shop: await shopInfo(env, id) } });
  },
  'POST /api/v1/shopping/:id/ops': async (req, env, ctx, { id }) => {
    const { err } = await ownList(env, ctx, id);
    if (err) return err;
    const body = await readJson(req);
    return runOps(env, () => loadPage(env, id), body && body.ops);
  },
  'POST /api/v1/shopping/:id/add': async (req, env, ctx, { id }) => {
    const { err } = await ownList(env, ctx, id);
    if (err) return err;
    const body = await readJson(req);
    const lines = Array.isArray(body && body.lines) ? body.lines.slice(0, 200).map(String) : [];
    return addLines(env, () => loadPage(env, id), lines);
  },
  'POST /api/v1/shopping/:id/fav': async (req, env, ctx, { id }) => {
    const { err } = await ownList(env, ctx, id);
    if (err) return err;
    return setFav(env, id, await readJson(req));
  },
  'POST /api/v1/shopping/:id/product': async (req, env, ctx, { id }) => {
    const { err } = await ownList(env, ctx, id);
    if (err) return err;
    return setProduct(env, await readJson(req));
  },
};

// List link routes (anyone with the list's edit link).
export async function byKey(env, key) {
  if (!KEY_RE.test(key)) return null;
  return env.DB.prepare(`SELECT id, title, icon, content, bytes, rev, props, updated_at FROM pages
    WHERE edit_key = ? AND trashed_at IS NULL`).bind(key).first();
}

export const publicShoppingRoutes = {
  'POST /api/public/list/:key/add': async (req, env, ctx, { key }) => {
    if (!await byKey(env, key)) return error(404, 'not_found', 'This list is no longer shared');
    const body = await readJson(req);
    const lines = Array.isArray(body && body.lines) ? body.lines.slice(0, 200).map(String) : [];
    return addLines(env, () => byKey(env, key), lines, { key });
  },
  'POST /api/public/list/:key/fav': async (req, env, ctx, { key }) => {
    const row = await byKey(env, key);
    if (!row) return error(404, 'not_found', 'This list is no longer shared');
    return setFav(env, row.id, await readJson(req));
  },
  'POST /api/public/list/:key/product': async (req, env, ctx, { key }) => {
    const row = await byKey(env, key);
    if (!row) return error(404, 'not_found', 'This list is no longer shared');
    return setProduct(env, await readJson(req));
  },
};
