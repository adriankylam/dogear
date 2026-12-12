// A shared list (/list/#KEY): anyone with the link can add, tick, change and remove items.
// Reads /api/public/list/KEY (one row); changes go as small edits that the server applies on top
// of the latest version, so two people shopping at once don't overwrite each other.
// Changes made with no signal wait in this browser and are sent when it's back online.
import { cleanInline, esc, plain } from '/share/render.js';
import { AISLES, OTHER, aisleOf, placeFor, mergeText, storeLink, listAsText, STORES, itemKey, searchTerm } from '/list/shopping.js';

const $ = (id) => document.getElementById(id);
const KEY_RE = /^[A-Za-z0-9_-]{20,40}$/;
const POLL_MS = 8000;
const MEALIE_MS = 60000;
let mealieAt = 0;
let picking = null; // item whose store products are being picked
let key = '';
let list = null;
let pending = [];
let sending = false;
let editing = null;
let timer = 0;

const store = {
  get: (k, d) => { try { return JSON.parse(localStorage.getItem(k)) ?? d; } catch { return d; } },
  set: (k, v) => { try { localStorage.setItem(k, JSON.stringify(v)); } catch { /* private mode */ } },
};

function say(text) {
  $('msg').textContent = text;
  $('msg').hidden = false;
  $('list').hidden = true;
}

function setStatus(text) { $('status').textContent = text; }

async function call(method, path, body) {
  const res = await fetch(path, {
    method,
    headers: body ? { 'content-type': 'application/json', 'x-dogear': '1' } : { accept: 'application/json' },
    body: body ? JSON.stringify(body) : undefined,
    cache: 'no-store',
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) { const e = new Error((data.error && data.error.message) || `Error ${res.status}`); e.status = res.status; throw e; }
  return data;
}

// Shows changes at once, before the server answers.
function applyLocal(blocks, op) {
  const out = blocks.map((b) => ({ ...b }));
  const i = out.findIndex((b) => b.id === op.id);
  if (op.op === 'add') {
    const item = { id: `tmp${Math.random().toString(36).slice(2)}`, type: 'todo', text: esc(op.text), checked: false, pending: true };
    let at = op.after ? out.findIndex((b) => b.id === op.after) : -1;
    if (at < 0) { for (let j = out.length - 1; j >= 0; j--) if (out[j].type === 'todo') { at = j; break; } }
    if (at < 0) at = out.length - 1;
    out.splice(at + 1, 0, item);
  } else if (i >= 0) {
    if (op.op === 'check') out[i].checked = op.checked;
    if (op.op === 'edit') out[i].text = esc(op.text);
    if (op.op === 'delete') out.splice(i, 1);
  }
  return out;
}

function shown() {
  let blocks = list.blocks;
  for (const op of pending) blocks = applyLocal(blocks, op);
  return blocks;
}

const pkey = (b) => itemKey(searchTerm(plain(b.text)));
function storesOn() {
  const v = $('stores').value;
  return v === 'both' ? ['woolworths', 'coles'] : v === 'none' ? [] : [v];
}

function render() {
  if (!list) return;
  document.title = `${list.title || 'List'} · Dogear`;
  $('title').textContent = list.title || 'Untitled list';
  $('icon').textContent = list.icon || '🛒';
  const blocks = shown();
  const hide = $('hide').checked;
  const todos = blocks.filter((b) => b.type === 'todo');
  const left = todos.filter((b) => !b.checked).length;
  $('count').textContent = todos.length ? `${left} to get · ${todos.length - left} ticked` : 'No items yet';
  const heads = blocks.filter((b) => /^h[123]$/.test(b.type));
  const under = $('under');
  const was = under.value;
  under.hidden = !heads.length || $('aisles').checked;
  under.innerHTML = '<option value="">End of the list</option>' + heads.map((b) => `<option value="${esc(b.id)}">${esc(plain(b.text) || 'Section')}</option>`).join('');
  if (heads.some((b) => b.id === was)) under.value = was;
  const html = [];
  const aisles = $('aisles').checked;
  const shop = list.shop || { products: {} };
  const stores = storesOn();
  const item = (b) => `<li class="ls-item${b.checked ? ' done' : ''}${b.pending ? ' pending' : ''}" data-id="${esc(b.id)}" style="--indent:${aisles ? 0 : Math.min(4, b.indent || 0)}">
        <button type="button" class="ls-check${b.checked ? ' on' : ''}" data-act="check" aria-label="${b.checked ? 'Untick' : 'Tick'}" aria-pressed="${b.checked}"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="m5 12.5 4.5 4.5L19 7.5"/></svg></button>
        ${editing === b.id ? `<input class="ls-edit" value="${esc(plain(b.text))}" maxlength="500" aria-label="Item">` : `<span class="ls-text" data-act="edit" tabindex="0" role="button" aria-label="Change ${esc(plain(b.text))}">${cleanInline(b.text) || '&nbsp;'}</span>`}
        ${b.checked || editing === b.id ? '' : stores.map((st) => `<a class="ls-store ls-store--${st}${(shop.products[pkey(b)] || {})[st] ? ' picked' : ''}" href="${esc(storeLink(st, plain(b.text), shop.products))}" target="_blank" rel="noopener noreferrer" title="${(shop.products[pkey(b)] || {})[st] ? 'Your product at' : 'Search'} ${STORES[st].name}" aria-label="${STORES[st].name}: ${esc(plain(b.text))}">${STORES[st].short}</a>`).join('')}
        <button type="button" class="ls-more" data-act="more" aria-label="More for ${esc(plain(b.text))}"><svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="5" cy="12" r="1"/><circle cx="12" cy="12" r="1"/><circle cx="19" cy="12" r="1"/></svg></button></li>`;
  if (aisles) {
    const groups = new Map();
    const done = [];
    for (const b of blocks) {
      if (b.type !== 'todo') continue;
      if (b.checked) { if (!hide) done.push(b); continue; }
      const a = aisleOf(plain(b.text));
      if (!groups.has(a)) groups.set(a, []);
      groups.get(a).push(b);
    }
    for (const a of [...AISLES, OTHER]) {
      if (!groups.has(a)) continue;
      html.push(`<li class="ls-head">${esc(a.name)}</li>`, ...groups.get(a).map(item));
    }
    if (done.length) html.push('<li class="ls-head muted">In the trolley</li>', ...done.map(item));
  } else for (const b of blocks) {
    if (b.type === 'todo') {
      if (hide && b.checked) continue;
      html.push(item(b));
    } else if (/^h[123]$/.test(b.type)) {
      html.push(`<li class="ls-head">${cleanInline(b.text)}</li>`);
    } else if (b.type === 'divider') {
      html.push('<li class="ls-sep" aria-hidden="true"></li>');
    } else if (b.text && plain(b.text).trim()) {
      html.push(`<li class="ls-note muted">${b.type === 'code' ? b.text : cleanInline(b.text)}</li>`);
    }
  }
  $('mealie').hidden = !shop.mealie;
  $('mealie').textContent = shop.mealie ? `Syncs with Mealie${shop.mealieName ? ` (${shop.mealieName})` : ''}.` : '';
  $('items').innerHTML = html.join('');
  const input = $('items').querySelector('.ls-edit');
  if (input) { input.focus(); input.setSelectionRange(input.value.length, input.value.length); }
}

function queue(op) {
  pending.push(op);
  store.set(`dogear-list-${key}`, pending);
  render();
  send();
}

async function send() {
  if (sending || !pending.length) return;
  if (!navigator.onLine) { setStatus(`Offline: ${pending.length} change(s) will be sent when you're back online.`); return; }
  sending = true;
  const batch = pending.slice(0, 50);
  setStatus('Saving…');
  try {
    const { list: fresh } = await call('POST', `/api/public/list/${key}/ops`, { ops: batch.map(({ op, id, text, checked, after }) => ({ op, id, text, checked, after })) });
    pending = pending.slice(batch.length);
    store.set(`dogear-list-${key}`, pending);
    list = fresh;
    setStatus('Saved.');
  } catch (err) {
    if (err.status === 404) { pending = []; store.set(`dogear-list-${key}`, []); return say('This list is no longer shared.'); }
    if (err.status === 400) { pending = pending.slice(batch.length); store.set(`dogear-list-${key}`, pending); }
    setStatus(err.status ? `Not saved: ${err.message}` : `Offline: ${pending.length} change(s) will be sent when you're back online.`);
  } finally {
    sending = false;
    if (editing == null) render();
  }
  if (pending.length && navigator.onLine) setTimeout(send, 1500);
}

async function refresh() {
  if (sending || pending.length || editing != null || document.hidden) return;
  try {
    const { list: fresh } = await call('GET', `/api/public/list/${key}`);
    const changed = !list || fresh.rev !== list.rev;
    list = fresh;
    $('msg').hidden = true;
    $('list').hidden = false;
    if (changed) render();
  } catch (err) {
    if (err.status === 404) return say('This list is no longer shared, or the link is wrong. Ask for the link again.');
    if (err.status === 429) return setStatus('Lots of people on this list: updates are a little slower.');
    if (!list) say("You're offline, so this list can't load. Try again once you're connected.");
  }
}

function poll() {
  clearTimeout(timer);
  timer = setTimeout(async () => { await refresh(); poll(); }, POLL_MS);
}

$('add').addEventListener('submit', (e) => {
  e.preventDefault();
  const text = $('new').value.trim();
  if (!text) return;
  // The same thing already on the list: add the amounts up instead ("2 onions" + "1 onion").
  const same = shown().find((b) => b.type === 'todo' && !b.checked && !b.pending && mergeText(plain(b.text), text) != null);
  if (same) {
    const next = mergeText(plain(same.text), text);
    if (next !== plain(same.text)) queue({ op: 'edit', id: same.id, text: next });
    setStatus(`Already on the list: ${next}`);
  } else queue({ op: 'add', text, after: $('under').value || placeFor(shown(), text) || undefined });
  $('new').value = '';
  $('new').focus();
});

$('items').addEventListener('click', (e) => {
  const btn = e.target.closest('[data-act]');
  const li = e.target.closest('.ls-item');
  if (!btn || !li) return;
  const id = li.dataset.id;
  if (id.startsWith('tmp')) return; // still being added
  const b = shown().find((x) => x.id === id);
  if (!b) return;
  if (btn.dataset.act === 'check') { if (navigator.vibrate) navigator.vibrate(8); queue({ op: 'check', id, checked: !b.checked }); }
  if (btn.dataset.act === 'delete') queue({ op: 'delete', id });
  if (btn.dataset.act === 'edit') { editing = id; render(); }
  if (btn.dataset.act === 'more') openProducts(b);
});

$('items').addEventListener('keydown', (e) => {
  if (e.target.classList.contains('ls-text') && (e.key === 'Enter' || e.key === ' ')) { e.preventDefault(); e.target.click(); }
  if (!e.target.classList.contains('ls-edit')) return;
  if (e.key === 'Enter') { e.preventDefault(); e.target.blur(); }
  if (e.key === 'Escape') { editing = null; render(); }
});

$('items').addEventListener('focusout', (e) => {
  if (!e.target.classList.contains('ls-edit')) return;
  const id = editing;
  const text = e.target.value.trim();
  editing = null;
  const b = shown().find((x) => x.id === id);
  if (b && text && text !== plain(b.text)) queue({ op: 'edit', id, text });
  else render();
});

// Pick the exact product to open for an item ("this 2 L milk"), per store. Remembered for every list.
function openProducts(b) {
  picking = b;
  const name = plain(b.text);
  const picked = (list.shop && list.shop.products[pkey(b)]) || {};
  $('pk-name').textContent = name;
  for (const st of Object.keys(STORES)) {
    $(`pk-${st}`).value = picked[st] || '';
    $(`pk-${st}-search`).href = storeLink(st, name);
  }
  $('pk-msg').textContent = '';
  $('products').showModal();
}

$('products').addEventListener('submit', async (e) => {
  if (e.submitter && e.submitter.value === 'cancel') return;
  e.preventDefault();
  const b = picking;
  if (!b) return;
  const picked = (list.shop && list.shop.products[pkey(b)]) || {};
  try {
    for (const st of Object.keys(STORES)) {
      const url = $(`pk-${st}`).value.trim();
      if ((picked[st] || '') === url) continue;
      const out = await call('POST', `/api/public/list/${key}/product`, { name: plain(b.text), store: st, url: url || null });
      list.shop = { ...(list.shop || {}), products: out.products };
    }
    $('products').close();
    render();
  } catch (err) { $('pk-msg').textContent = err.status ? err.message : 'Saving needs a connection.'; }
});

$('copy').addEventListener('click', async () => {
  const text = listAsText(shown(), { grouped: $('aisles').checked });
  if (!text) { setStatus('Nothing left to buy.'); return; }
  try { await navigator.clipboard.writeText(text); setStatus('Copied. Paste it into Olive in the Woolworths app, or a Coles list.'); } catch { setStatus("Couldn't copy here. Select the list and copy it instead."); }
});

$('aisles').addEventListener('change', () => { store.set('dogear-list-aisles', $('aisles').checked); render(); });
$('stores').addEventListener('change', () => { store.set('dogear-list-stores', $('stores').value); render(); });

// Lists linked to Mealie sync when opened and every minute while open (the server skips it
// if someone synced in the last 15 seconds).
async function syncMealie() {
  if (!list || !list.shop || !list.shop.mealie || document.hidden || pending.length || Date.now() - mealieAt < MEALIE_MS - 1000) return;
  mealieAt = Date.now();
  try {
    const out = await call('POST', `/api/public/list/${key}/sync`, {});
    if (out.synced && out.changed) await refresh();
  } catch (err) { setStatus(`Mealie: ${err.message}`); }
}
setInterval(syncMealie, MEALIE_MS);

$('hide').addEventListener('change', () => { store.set('dogear-list-hide', $('hide').checked); render(); });
addEventListener('online', () => { send(); refresh(); });
addEventListener('offline', () => setStatus("Offline: changes will be sent when you're back online."));
document.addEventListener('visibilitychange', () => { if (!document.hidden) { send(); refresh(); syncMealie(); } });
addEventListener('hashchange', () => location.reload());

key = location.hash.slice(1);
if (!KEY_RE.test(key)) say('This link is missing part of its address. Ask for the link again.');
else {
  $('hide').checked = store.get('dogear-list-hide', false);
  $('aisles').checked = store.get('dogear-list-aisles', false);
  $('stores').value = store.get('dogear-list-stores', 'both');
  pending = store.get(`dogear-list-${key}`, []);
  refresh().then(() => { send(); poll(); syncMealie(); });
}
