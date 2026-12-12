// Shopping lists: ingredients from Mealie recipes and meal plans, two-way sync with one Mealie
// shopping list, and the store products people pick for an item (Woolworths, Coles).
// No new tables: settings live in meta.
//   meta 'shop:<pageId>'   { mealie: listId, mealieName, seen: { mealieItemId: { t, c } }, syncedAt }
//   meta 'shop:products'   { itemKey: { woolworths: url, coles: url } }   (one set for every list)
// A list's to-do blocks that came from (or went to) Mealie carry `mealie: <item id>`.

import { json, error } from './lib/http.js';
import { parse, escapeHtml, blockId, saveBlocks, loadPage } from './lists.js';
import { access } from './roles.js';
import {
  MealieError, mealieReady, shoppingLists, shoppingList, addItem, updateItem, deleteItem,
  searchRecipes, recipe, mealPlan,
} from './mealie.js';
import { mergeText, placeFor, plainText, itemKey, searchTerm, cleanProductUrl, STORES, ingredientText } from '../public/list/shopping.js';

const ID_RE = /^[A-Za-z0-9_-]{8,40}$/;
const KEY_RE = /^[A-Za-z0-9_-]{20,40}$/;
const MAX_MEALIE_CALLS = 40; // Workers allow 50 subrequests per request
const PUBLIC_SYNC_GAP = 15000;
const MAX_PRODUCTS = 2000;

async function metaGet(env, key, d) {
  const row = await env.DB.prepare('SELECT value FROM meta WHERE key = ?').bind(key).first();
  if (!row) return d;
  try { return JSON.parse(row.value) ?? d; } catch { return d; }
}
async function metaSet(env, key, value) {
  if (value == null) return env.DB.prepare('DELETE FROM meta WHERE key = ?').bind(key).run();
  return env.DB.prepare('INSERT INTO meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value').bind(key, JSON.stringify(value)).run();
}
const settingsOf = (env, pageId) => metaGet(env, `shop:${pageId}`, {});
const productsOf = (env) => metaGet(env, 'shop:products', {});

// What the list page needs: picked products and whether the list syncs with Mealie.
export async function shopInfo(env, pageId) {
  const [s, products] = await Promise.all([settingsOf(env, pageId), productsOf(env)]);
  return { products, mealie: !!(s.mealie && mealieReady(env)), mealieName: s.mealie ? s.mealieName || '' : '' };
}

// ---------- Changing a list's blocks ----------
// Changes are kept as small steps and applied to the latest version of the page, so a sync or
// a recipe that took a few seconds talking to Mealie doesn't overwrite a tick made meanwhile.
export function applyChanges(blocks, changes) {
  let out = blocks.map((b) => ({ ...b }));
  for (const c of changes) {
    const i = c.id ? out.findIndex((b) => b.id === c.id) : -1;
    if (c.op === 'set' && i >= 0) {
      out[i] = { ...out[i], ...c.fields };
      for (const [k, v] of Object.entries(c.fields)) if (v === undefined) delete out[i][k];
    } else if (c.op === 'remove' && i >= 0) out.splice(i, 1);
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

// ---------- Two-way sync ----------
// A three-way compare: our list, Mealie's list, and what both looked like after the last sync
// (`seen`). Whichever side changed since then wins; an item new on one side is added to the other;
// an item deleted on one side is deleted on the other.
export function reconcile(blocks, items, seen = {}) {
  const changes = [];
  const toMealie = { add: [], update: [], remove: [] };
  const byM = new Map(blocks.filter((b) => b.type === 'todo' && b.mealie).map((b) => [b.mealie, b]));
  const inMealie = new Map(items.map((i) => [i.id, i]));
  const nextSeen = {};
  for (const it of items) {
    const b = byM.get(it.id);
    const s = seen[it.id];
    if (!b) {
      if (s) toMealie.remove.push(it.id); // ticked off and deleted here
      else {
        changes.push({ op: 'add', block: { id: blockId(), type: 'todo', text: escapeHtml(it.text), checked: it.checked, mealie: it.id } });
        nextSeen[it.id] = { t: it.text, c: it.checked };
      }
      continue;
    }
    const fields = {};
    const change = {};
    let checked = !!b.checked;
    if (checked !== it.checked) {
      if (s && s.c === it.checked) change.checked = checked; // changed here
      else { fields.checked = it.checked; checked = it.checked; }
    }
    let text = plainText(b.text).trim();
    if (text !== it.text) {
      if (s && s.t === it.text) change.note = text;
      else { fields.text = escapeHtml(it.text); text = it.text; }
    }
    if (Object.keys(fields).length) changes.push({ op: 'set', id: b.id, fields });
    if (Object.keys(change).length) toMealie.update.push({ item: it, change });
    nextSeen[it.id] = { t: text, c: checked };
  }
  for (const b of blocks) {
    if (b.type !== 'todo') continue;
    if (b.mealie && !inMealie.has(b.mealie)) {
      if (seen[b.mealie]) { changes.push({ op: 'remove', id: b.id }); continue; } // deleted in Mealie
      changes.push({ op: 'set', id: b.id, fields: { mealie: undefined } }); // from another list
    }
    if (!b.mealie || !inMealie.has(b.mealie)) {
      const text = plainText(b.text).trim();
      if (text) toMealie.add.push({ id: b.id, text, checked: !!b.checked });
    }
  }
  return { changes, toMealie, seen: nextSeen };
}

export async function syncList(env, pageId, { fetchImpl } = {}) {
  const opts = fetchImpl ? { fetchImpl } : undefined;
  const s = await settingsOf(env, pageId);
  if (!s.mealie) return { synced: false };
  const row = await loadPage(env, pageId);
  if (!row) throw new MealieError('That list was deleted', 404);
  const list = await shoppingList(env, s.mealie, opts);
  const r = reconcile(parse(row.content), list.items, s.seen || {});
  let calls = 1;
  const seen = r.seen;
  for (const u of r.toMealie.update) {
    if (calls++ >= MAX_MEALIE_CALLS) break;
    await updateItem(env, u.item, u.change, opts);
  }
  for (const id of r.toMealie.remove) {
    if (calls++ >= MAX_MEALIE_CALLS) { seen[id] = (s.seen || {})[id]; continue; }
    await deleteItem(env, id, opts);
  }
  for (const a of r.toMealie.add) {
    if (calls++ >= MAX_MEALIE_CALLS) break;
    const id = await addItem(env, s.mealie, a.text, a.checked, opts);
    if (!id) continue;
    r.changes.push({ op: 'set', id: a.id, fields: { mealie: id } });
    seen[id] = { t: a.text, c: a.checked };
  }
  const out = await commit(env, pageId, r.changes);
  if (out.err) throw new MealieError('The list changed too often to save the sync. Try again.', 409);
  await metaSet(env, `shop:${pageId}`, { ...s, mealieName: list.name || s.mealieName, seen, syncedAt: Date.now() });
  return { synced: true, changed: r.changes.length, sent: calls - 1, more: calls >= MAX_MEALIE_CALLS };
}

// ---------- Adding recipe ingredients ----------
export function mergeLines(blocks, lines) {
  const changes = [];
  let work = blocks.map((b) => ({ ...b }));
  let added = 0;
  let merged = 0;
  for (const line of lines) {
    const text = String(line || '').replace(/\s+/g, ' ').trim().slice(0, 500);
    if (!text) continue;
    const hit = work.find((b) => b.type === 'todo' && !b.checked && mergeText(plainText(b.text), text) != null);
    if (hit) {
      const next = mergeText(plainText(hit.text), text);
      const c = { op: 'set', id: hit.id, fields: { text: escapeHtml(next) } };
      changes.push(c);
      work = applyChanges(work, [c]);
      merged++;
    } else {
      const c = { op: 'add', block: { id: blockId(), type: 'todo', text: escapeHtml(text), checked: false } };
      changes.push(c);
      work = applyChanges(work, [c]);
      added++;
    }
  }
  return { changes, added, merged };
}

function mealieFail(err) {
  if (err instanceof MealieError) return error(err.status === 404 ? 404 : err.status === 400 ? 400 : 502, 'mealie', err.message);
  throw err;
}

async function ownPage(env, ctx, id) {
  if (!ID_RE.test(id)) return { err: error(404, 'not_found', 'No such page') };
  const row = await env.DB.prepare('SELECT id, space_id, kind FROM pages WHERE id = ? AND trashed_at IS NULL').bind(id).first();
  const a = await access(env, ctx);
  if (!row || !a.can(row.space_id, 'viewer')) return { err: error(404, 'not_found', 'That page was deleted') };
  if (!a.can(row.space_id, 'editor')) return { err: error(403, 'read_only', 'You can view this list but not change it') };
  if (row.kind !== 'page') return { err: error(400, 'bad_request', 'Only pages can be shopping lists') };
  return { row };
}

async function readJson(req) { try { return await req.json(); } catch { return null; } }

function dayIso(t) { return new Date(t).toISOString().slice(0, 10); }

// Owner routes (signed in). Invited people don't reach these (not in MEMBER_PATHS).
export const shoppingRoutes = {
  'GET /api/v1/mealie': async (req, env) => {
    if (!mealieReady(env)) return json({ ready: false, lists: [] });
    try { return json({ ready: true, lists: await shoppingLists(env) }); } catch (err) { return mealieFail(err); }
  },
  'GET /api/v1/mealie/recipes': async (req, env) => {
    const q = (new URL(req.url).searchParams.get('q') || '').slice(0, 100);
    try { return json({ recipes: await searchRecipes(env, q) }); } catch (err) { return mealieFail(err); }
  },
  'GET /api/v1/mealie/mealplan': async (req, env) => {
    const days = Math.min(28, Math.max(1, Number(new URL(req.url).searchParams.get('days')) || 7));
    const start = Date.now();
    try { return json({ meals: await mealPlan(env, dayIso(start), dayIso(start + (days - 1) * 86400000)) }); } catch (err) { return mealieFail(err); }
  },

  'GET /api/v1/shopping/:id': async (req, env, ctx, { id }) => {
    const { err } = await ownPage(env, ctx, id);
    if (err) return err;
    const s = await settingsOf(env, id);
    return json({ mealieReady: mealieReady(env), mealie: s.mealie || null, mealieName: s.mealieName || '', syncedAt: s.syncedAt || null });
  },

  // Link the list to one Mealie shopping list ({ mealie: id, name }), or unlink ({ mealie: null }).
  'PUT /api/v1/shopping/:id': async (req, env, ctx, { id }) => {
    const { err } = await ownPage(env, ctx, id);
    if (err) return err;
    const body = await readJson(req);
    if (!body || !('mealie' in body)) return error(400, 'bad_request', 'Send { "mealie": "<list id>" } or { "mealie": null }');
    const s = await settingsOf(env, id);
    if (!body.mealie) {
      await metaSet(env, `shop:${id}`, null);
      return json({ mealie: null });
    }
    if (!/^[A-Za-z0-9_-]{1,64}$/.test(String(body.mealie))) return error(400, 'bad_request', 'That is not a Mealie list id');
    if (s.mealie && s.mealie !== body.mealie) {
      // Another Mealie list: forget the old pairing so nothing is deleted on either side.
      const row = await loadPage(env, id);
      const changes = parse(row.content).filter((b) => b.mealie).map((b) => ({ op: 'set', id: b.id, fields: { mealie: undefined } }));
      await commit(env, id, changes);
    }
    const others = await env.DB.prepare("SELECT key FROM meta WHERE key LIKE 'shop:%' AND key != 'shop:products' AND key != ? AND value LIKE ?").bind(`shop:${id}`, `%"mealie":${JSON.stringify(String(body.mealie))}%`).first();
    if (others) return error(409, 'in_use', 'Another Dogear list already syncs with that Mealie list');
    await metaSet(env, `shop:${id}`, { mealie: String(body.mealie), mealieName: String(body.name || '').slice(0, 200), seen: s.mealie === body.mealie ? s.seen || {} : {} });
    try { return json({ mealie: body.mealie, ...(await syncList(env, id)) }); } catch (e) { return mealieFail(e); }
  },

  'POST /api/v1/shopping/:id/sync': async (req, env, ctx, { id }) => {
    const { err } = await ownPage(env, ctx, id);
    if (err) return err;
    try { return json(await syncList(env, id)); } catch (e) { return mealieFail(e); }
  },

  // Adds recipes' ingredients: { recipes: [{ slug, scale }] } and/or { lines: ["2 onions", ...] }.
  // Same items are added up ("2 onions" + "1 onion" = "3 onions"); new ones go under their aisle.
  'POST /api/v1/shopping/:id/add': async (req, env, ctx, { id }) => {
    const { err } = await ownPage(env, ctx, id);
    if (err) return err;
    const body = await readJson(req);
    const recipes = Array.isArray(body && body.recipes) ? body.recipes.slice(0, 12) : [];
    const lines = Array.isArray(body && body.lines) ? body.lines.slice(0, 200).map(String) : [];
    const names = [];
    try {
      for (const r of recipes) {
        if (!r || !/^[A-Za-z0-9_-]{1,200}$/.test(String(r.slug || ''))) return error(400, 'bad_request', 'Each recipe needs its slug');
        const scale = Math.min(20, Math.max(0.1, Number(r.scale) || 1));
        const rec = await recipe(env, r.slug);
        names.push(rec.name);
        for (const ing of rec.ingredients) lines.push(ingredientText(ing, scale));
      }
    } catch (e) { return mealieFail(e); }
    const row = await loadPage(env, id);
    const m = mergeLines(parse(row.content), lines);
    const out = await commit(env, id, m.changes);
    if (out.err) return out.err;
    let sync = null;
    try { sync = await syncList(env, id); } catch (e) { sync = { error: e.message }; }
    return json({ added: m.added, merged: m.merged, recipes: names, sync });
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
    await metaSet(env, 'shop:products', products);
    return json({ products });
  },

  // Sync with Mealie when the list is opened (at most every 15 seconds per list).
  'POST /api/public/list/:key/sync': async (req, env, ctx, { key }) => {
    if (!KEY_RE.test(key)) return error(404, 'not_found', 'This list is not shared');
    const row = await env.DB.prepare('SELECT id FROM pages WHERE edit_key = ? AND trashed_at IS NULL').bind(key).first();
    if (!row) return error(404, 'not_found', 'This list is no longer shared');
    const s = await settingsOf(env, row.id);
    if (!s.mealie || !mealieReady(env)) return json({ synced: false });
    if (s.syncedAt && Date.now() - s.syncedAt < PUBLIC_SYNC_GAP) return json({ synced: false, recent: true });
    try { return json(await syncList(env, row.id)); } catch (e) { return mealieFail(e); }
  },
};
