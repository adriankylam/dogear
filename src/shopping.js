// Shopping lists: adding many items at once (amounts added up, new items under their aisle) and
// the store products people pick for an item (Woolworths, Coles). No new tables: the picked
// products live in meta 'shop:products' { itemKey: { woolworths: url, coles: url } }, one set
// for every list.

import { json, error } from './lib/http.js';
import { parse, escapeHtml, blockId, saveBlocks, loadPage } from './lists.js';
import { access } from './roles.js';
import { mergeText, placeFor, plainText, itemKey, searchTerm, cleanProductUrl, STORES } from '../public/list/shopping.js';

const ID_RE = /^[A-Za-z0-9_-]{8,40}$/;
const KEY_RE = /^[A-Za-z0-9_-]{20,40}$/;
const MAX_PRODUCTS = 2000;

async function productsOf(env) {
  const row = await env.DB.prepare("SELECT value FROM meta WHERE key = 'shop:products'").first();
  if (!row) return {};
  try { return JSON.parse(row.value) || {}; } catch { return {}; }
}
async function saveProducts(env, products) {
  return env.DB.prepare("INSERT INTO meta (key, value) VALUES ('shop:products', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").bind(JSON.stringify(products)).run();
}

// What the list page needs for its store buttons.
export async function shopInfo(env) {
  return { products: await productsOf(env) };
}

// ---------- Changing a list's blocks ----------
// Changes are small steps applied to the latest version of the page (rev check, retried), so a
// tick made at the same moment isn't overwritten.
export function applyChanges(blocks, changes) {
  const out = blocks.map((b) => ({ ...b }));
  for (const c of changes) {
    const i = c.id ? out.findIndex((b) => b.id === c.id) : -1;
    if (c.op === 'set' && i >= 0) out[i] = { ...out[i], ...c.fields };
    else if (c.op === 'add') {
      const after = c.after || placeFor(out, plainText(c.block.text));
      let at = after ? out.findIndex((b) => b.id === after) : -1;
      if (at < 0) { for (let j = out.length - 1; j >= 0; j--) if (out[j].type === 'todo') { at = j; break; } }
      if (at < 0) at = out.length - 1;
      out.splice(at + 1, 0, c.block);
    }
  }
  return out;
}

async function commit(env, pageId, changes) {
  if (!changes.length) return { rev: null };
  for (let attempt = 0; attempt < 3; attempt++) {
    const row = await loadPage(env, pageId);
    if (!row) return { err: error(404, 'not_found', 'That list was deleted') };
    const out = await saveBlocks(env, row, applyChanges(parse(row.content), changes));
    if (out.err || out.rev) return out;
  }
  return { err: error(409, 'busy', 'The list is changing a lot right now. Try again.') };
}

// "2 onions" onto a list with "1 onion" -> "3 onions"; anything new goes under its aisle.
export function mergeLines(blocks, lines) {
  const changes = [];
  let work = blocks.map((b) => ({ ...b }));
  let added = 0;
  let merged = 0;
  for (const line of lines) {
    const text = String(line || '').replace(/\s+/g, ' ').trim().slice(0, 500);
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

async function readJson(req) { try { return await req.json(); } catch { return null; } }

// Signed-in routes (owner and invited editors of the page's space).
export const shoppingRoutes = {
  // Adds many items: { lines: ["2 onions", ...] }.
  'POST /api/v1/shopping/:id/add': async (req, env, ctx, { id }) => {
    if (!ID_RE.test(id)) return error(404, 'not_found', 'No such page');
    const page = await env.DB.prepare('SELECT space_id, kind FROM pages WHERE id = ? AND trashed_at IS NULL').bind(id).first();
    const a = await access(env, ctx);
    if (!page || !a.can(page.space_id, 'viewer')) return error(404, 'not_found', 'That page was deleted');
    if (!a.can(page.space_id, 'editor')) return error(403, 'read_only', 'You can view this list but not change it');
    if (page.kind !== 'page') return error(400, 'bad_request', 'Only pages can be shopping lists');
    const body = await readJson(req);
    const lines = Array.isArray(body && body.lines) ? body.lines.slice(0, 200).map(String) : [];
    if (!lines.length) return error(400, 'bad_request', 'Send { "lines": ["2 onions", ...] }');
    const row = await loadPage(env, id);
    const m = mergeLines(parse(row.content), lines);
    const out = await commit(env, id, m.changes);
    if (out.err) return out.err;
    return json({ added: m.added, merged: m.merged });
  },
};

// List routes (anyone with the list's edit link).
export const publicShoppingRoutes = {
  // Remember which product to open for an item at a store: { name, store, url } (url null forgets it).
  'POST /api/public/list/:key/product': async (req, env, ctx, { key }) => {
    if (!KEY_RE.test(key)) return error(404, 'not_found', 'This list is not shared');
    const row = await env.DB.prepare('SELECT id FROM pages WHERE edit_key = ? AND trashed_at IS NULL').bind(key).first();
    if (!row) return error(404, 'not_found', 'This list is no longer shared');
    const body = await readJson(req);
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
    await saveProducts(env, products);
    return json({ products });
  },
};
