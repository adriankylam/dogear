// Lists other people can edit with a link (shopping lists, packing lists), no sign-in needed.
// The page owner turns on "can edit" in Share; that sets pages.edit_key. Visitors at /list/#KEY
// can only add, tick, rename and delete to-do items: other blocks are shown but never changed.
// Each request reads one indexed row; edits are a compare-and-set on rev (retried once).

import { json, error } from './lib/http.js';
import { LIMITS } from './api.js';
import { searchText } from './text.js';
import { shopInfo } from './shopping.js';

const KEY_RE = /^[A-Za-z0-9_-]{20,40}$/;
const MAX_OPS = 50;
const MAX_ITEMS = 1000;
const MAX_TEXT = 500;
const BLOCK_ID_RE = /^[A-Za-z0-9_-]{1,40}$/;

export const escapeHtml = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

export function blockId() {
  const abc = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';
  let out = '';
  for (const b of crypto.getRandomValues(new Uint8Array(12))) out += abc[b % 62];
  return out;
}

export function parse(text) { try { const v = JSON.parse(text); return Array.isArray(v) ? v : []; } catch { return []; } }

// What a visitor sees: the blocks, with only the fields the list page needs.
function view(row) {
  const blocks = parse(row.content).map((b) => ({
    id: b.id, type: b.type, text: b.type === 'code' ? escapeHtml(b.text || '') : (b.text || ''),
    indent: b.indent || 0, checked: !!b.checked,
  })).filter((b) => b.type !== 'image' && b.type !== 'file' && b.type !== 'db' && b.type !== 'page');
  return { title: row.title, icon: row.icon, rev: row.rev, updated_at: row.updated_at, blocks };
}

// The list plus what its shopping tools need: picked store products and whether it syncs with Mealie.
async function listView(env, row) {
  return { ...view(row), shop: await shopInfo(env, row.id) };
}

// Applies a visitor's edits to the page's blocks. Returns { blocks } or { err }.
export function applyOps(blocks, ops) {
  const out = blocks.map((b) => ({ ...b }));
  const at = (id) => out.findIndex((b) => b.id === id);
  for (const op of ops) {
    if (!op || typeof op !== 'object') return { err: 'Each change must be an object' };
    const text = op.text == null ? '' : String(op.text).replace(/[\r\n\t]+/g, ' ').trim().slice(0, MAX_TEXT);
    if (op.op === 'add') {
      if (!text) continue;
      if (out.filter((b) => b.type === 'todo').length >= MAX_ITEMS) return { err: `A list can hold up to ${MAX_ITEMS} items` };
      const item = { id: blockId(), type: 'todo', text: escapeHtml(text), checked: false };
      let i = op.after ? at(String(op.after)) : -1;
      if (i < 0) {
        // After the last to-do, or at the end.
        for (let j = out.length - 1; j >= 0; j--) if (out[j].type === 'todo') { i = j; break; }
        if (i < 0) i = out.length - 1;
      }
      if (out[i] && out[i].type === 'todo' && out[i].indent) item.indent = out[i].indent;
      out.splice(i + 1, 0, item);
      continue;
    }
    if (!BLOCK_ID_RE.test(String(op.id || ''))) return { err: 'A change names no item' };
    const i = at(String(op.id));
    if (i < 0) continue; // someone else removed it already
    if (out[i].type !== 'todo') return { err: 'Only list items can be changed here' };
    if (op.op === 'check') out[i].checked = !!op.checked;
    else if (op.op === 'edit') { if (text) out[i].text = escapeHtml(text); }
    else if (op.op === 'delete') out.splice(i, 1);
    else return { err: `Unknown change "${String(op.op).slice(0, 20)}"` };
  }
  return { blocks: out };
}

// Writes a page's new blocks if nobody changed it since `row` was read (rev), keeping the old
// version in history (one per 10 minutes). Returns { rev, content, at }, {} if someone else
// got there first (read again and redo), or { err: Response }.
export async function saveBlocks(env, row, blocks, { key = null } = {}) {
  const db = env.DB;
  const content = JSON.stringify(blocks);
  if (content.length > LIMITS.pageBytes) return { err: error(413, 'too_large', 'This list is full') };
  const t = Date.now();
  const stmts = [];
  const last = await db.prepare('SELECT at FROM history WHERE page_id = ? ORDER BY at DESC LIMIT 1').bind(row.id).first();
  if (!last || t - last.at > LIMITS.historyGapMs) {
    stmts.push(db.prepare('INSERT INTO history (page_id, at, title, content, bytes) VALUES (?, ?, ?, ?, ?)').bind(row.id, t, row.title, row.content, row.bytes));
    stmts.push(db.prepare('DELETE FROM history WHERE page_id = ? AND id NOT IN (SELECT id FROM history WHERE page_id = ? ORDER BY at DESC LIMIT ?)').bind(row.id, row.id, LIMITS.history));
  }
  let props = null;
  try { props = row.props ? JSON.parse(row.props) : null; } catch { /* ignore */ }
  stmts.push(db.prepare(`UPDATE pages SET content = ?, bytes = ?, search_text = ?, rev = rev + 1, updated_at = ?
    WHERE id = ? AND rev = ? ${key ? 'AND edit_key = ?' : 'AND trashed_at IS NULL'} RETURNING rev`).bind(...[content, content.length, searchText(blocks, props), t, row.id, row.rev, ...(key ? [key] : [])]));
  const out = await db.batch(stmts);
  const done = out[out.length - 1].results && out[out.length - 1].results[0];
  return done ? { rev: done.rev, content, at: t } : {};
}

export async function loadPage(env, id) {
  return env.DB.prepare(`SELECT id, title, icon, content, bytes, rev, props, edit_key, updated_at FROM pages
    WHERE id = ? AND trashed_at IS NULL`).bind(id).first();
}

async function load(env, key) {
  return env.DB.prepare(`SELECT id, title, icon, content, bytes, rev, props, updated_at FROM pages
    WHERE edit_key = ? AND trashed_at IS NULL`).bind(key).first();
}

export const listRoutes = {
  'GET /api/public/list/:key': async (req, env, ctx, { key }) => {
    if (!KEY_RE.test(key)) return error(404, 'not_found', 'This list is not shared');
    const row = await load(env, key);
    if (!row) return error(404, 'not_found', 'This list is no longer shared, or the link is wrong');
    return json({ list: await listView(env, row) }, { cache: 'no-store' });
  },

  'POST /api/public/list/:key/ops': async (req, env, ctx, { key }) => {
    if (!KEY_RE.test(key)) return error(404, 'not_found', 'This list is not shared');
    let body;
    try { body = await req.json(); } catch { return error(400, 'bad_request', 'Send JSON'); }
    const ops = body && body.ops;
    if (!Array.isArray(ops) || !ops.length) return error(400, 'bad_request', 'Send { "ops": [...] }');
    if (ops.length > MAX_OPS) return error(400, 'bad_request', `At most ${MAX_OPS} changes at a time`);
    for (let attempt = 0; attempt < 3; attempt++) {
      const row = await load(env, key);
      if (!row) return error(404, 'not_found', 'This list is no longer shared');
      const res = applyOps(parse(row.content), ops);
      if (res.err) return error(400, 'bad_request', res.err);
      const out = await saveBlocks(env, row, res.blocks, { key });
      if (out.err) return out.err;
      if (out.rev) return json({ list: await listView(env, { ...row, content: out.content, rev: out.rev, updated_at: out.at }) });
      // Someone changed it at the same moment: read it again and redo the changes on top.
    }
    return error(409, 'busy', 'The list is changing a lot right now. Try again.');
  },
};
