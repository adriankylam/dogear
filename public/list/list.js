// A shared list (/list/#KEY): anyone with the link can add, tick, change and remove items.
// Reads /api/public/list/KEY (one row); changes go as small edits that the server applies on top
// of the latest version, so two people shopping at once don't overwrite each other.
// Changes made with no signal wait in this browser and are sent when it's back online.
import { cleanInline, esc, plain } from '/share/render.js';

const $ = (id) => document.getElementById(id);
const KEY_RE = /^[A-Za-z0-9_-]{20,40}$/;
const POLL_MS = 8000;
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
  under.hidden = !heads.length;
  under.innerHTML = '<option value="">End of the list</option>' + heads.map((b) => `<option value="${esc(b.id)}">${esc(plain(b.text) || 'Section')}</option>`).join('');
  if (heads.some((b) => b.id === was)) under.value = was;
  const html = [];
  for (const b of blocks) {
    if (b.type === 'todo') {
      if (hide && b.checked) continue;
      html.push(`<li class="ls-item${b.checked ? ' done' : ''}${b.pending ? ' pending' : ''}" data-id="${esc(b.id)}" style="--indent:${Math.min(4, b.indent || 0)}">
        <button type="button" class="ls-check${b.checked ? ' on' : ''}" data-act="check" aria-label="${b.checked ? 'Untick' : 'Tick'}" aria-pressed="${b.checked}"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="m5 12.5 4.5 4.5L19 7.5"/></svg></button>
        ${editing === b.id ? `<input class="ls-edit" value="${esc(plain(b.text))}" maxlength="500" aria-label="Item">` : `<span class="ls-text" data-act="edit" tabindex="0" role="button" aria-label="Change ${esc(plain(b.text))}">${cleanInline(b.text) || '&nbsp;'}</span>`}
        <button type="button" class="ls-del" data-act="delete" aria-label="Remove"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 6l12 12M18 6 6 18"/></svg></button></li>`);
    } else if (/^h[123]$/.test(b.type)) {
      html.push(`<li class="ls-head">${cleanInline(b.text)}</li>`);
    } else if (b.type === 'divider') {
      html.push('<li class="ls-sep" aria-hidden="true"></li>');
    } else if (b.text && plain(b.text).trim()) {
      html.push(`<li class="ls-note muted">${b.type === 'code' ? b.text : cleanInline(b.text)}</li>`);
    }
  }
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
  queue({ op: 'add', text, after: $('under').value || undefined });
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

$('hide').addEventListener('change', () => { store.set('dogear-list-hide', $('hide').checked); render(); });
addEventListener('online', () => { send(); refresh(); });
addEventListener('offline', () => setStatus("Offline: changes will be sent when you're back online."));
document.addEventListener('visibilitychange', () => { if (!document.hidden) { send(); refresh(); } });
addEventListener('hashchange', () => location.reload());

key = location.hash.slice(1);
if (!KEY_RE.test(key)) say('This link is missing part of its address. Ask for the link again.');
else {
  $('hide').checked = store.get('dogear-list-hide', false);
  pending = store.get(`dogear-list-${key}`, []);
  refresh().then(() => { send(); poll(); });
}
