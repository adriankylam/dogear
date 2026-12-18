// Dogear: the app shell. Sidebar (page tree), page view (title, properties, editor or
// database), quick find, trash, settings, sharing, history, import and export.
import { esc, renderReadOnly, plain } from '/share/render.js';
import { store, api, newId, posBetween, byPos, ApiError } from './store.js';
import { $, $$, h, menu, popover, closeMenus, ICONS, toast, confirmDialog, promptDialog, emojiPicker, relTime, dateTime, debounce } from './ui.js';
import { createEditor } from './editor.js';
import { mountDatabase, renderRowProps, defaultSchema, configure as configureDb, schemaOf, downloadCsv } from './dbview.js';
import { blocksToMd } from './md.js';
import { STARTERS, starterBlocks } from './templates.js';
import { importFiles, exportAll, exportPageMd } from './transfer.js';
import { tasks, taskNav, mountTasks, newProject, quickAddDialog, homeTasks } from './tasks.js';
import { mountHome, mountFeeds, mountShop, HUB_ICONS } from './hub.js';
import { mountBooks } from './books.js';
import { mountAlerts, sanitizeHtml } from './alerts.js';
import { initSwipeBack, noteRoute } from './swipeback.js';

// Inside the iPhone or iPad app (it sets data-shell before the page loads).
const IN_APP = document.documentElement.dataset.shell === 'ios';

const app = $('#app');
const side = $('#side');
const main = $('#main');
const status = $('#status');
let current = null; // { id, editor, db, unsub }
const COVERS = ['sky', 'dusk', 'meadow', 'sand', 'rose', 'slate', 'ocean', 'paper'];

// ---------- Settings (this device) ----------
const settings = Object.assign({ wide: false, font: 'sans', small: false, offline: IN_APP }, JSON.parse(localStorage.getItem('dogear:settings') || '{}'));
function applySettings() {
  document.documentElement.dataset.font = settings.font;
  document.documentElement.classList.toggle('de-wide', !!settings.wide);
  document.documentElement.classList.toggle('de-small', !!settings.small);
}
function saveSettings() { localStorage.setItem('dogear:settings', JSON.stringify(settings)); applySettings(); store.keepAll = !!settings.offline; if (store.keepAll) store.keepOffline(); }
store.keepAll = !!settings.offline;
applySettings();

const openSet = new Set(JSON.parse(localStorage.getItem('dogear:open') || '[]'));
const saveOpen = () => localStorage.setItem('dogear:open', JSON.stringify([...openSet].slice(-500)));
const recent = JSON.parse(localStorage.getItem('dogear:recent') || '[]');
function addRecent(id) {
  const i = recent.indexOf(id);
  if (i >= 0) recent.splice(i, 1);
  recent.unshift(id);
  recent.length = Math.min(recent.length, 20);
  localStorage.setItem('dogear:recent', JSON.stringify(recent));
}

// ---------- Helpers ----------
const lookup = (id) => store.get(id) || null;
const titleOf = (p) => (p && p.title) || (p && p.kind === 'db' ? 'Untitled database' : 'Untitled');
const iconOf = (p) => (p && p.icon) || (p && p.kind === 'db' ? '▤' : '📄');
const isRow = (p) => store.isRow(p);
function pathOf(p) { return store.ancestors(p.id).map(titleOf).join(' / '); }

// Title search over the page list on this device (no server reads).
function findPages(q, limit = 10, { rows = true } = {}) {
  q = (q || '').trim().toLowerCase();
  const out = [];
  for (const p of store.pages.values()) {
    if (p.trashed_at || (p.template && !q)) continue;
    if (!rows && isRow(p)) continue;
    const t = titleOf(p).toLowerCase();
    let score = -1;
    if (!q) score = 1;
    else if (t === q) score = 100;
    else if (t.startsWith(q)) score = 50;
    else if (t.includes(q)) score = 20;
    else if (q.split(/\s+/).every((w) => t.includes(w))) score = 10;
    if (score < 0) continue;
    const r = recent.indexOf(p.id);
    if (r >= 0) score += 5 - r / 4;
    out.push({ p, score });
  }
  return out.sort((a, b) => b.score - a.score || b.p.updated_at - a.p.updated_at).slice(0, limit).map((x) => ({ ...x.p, path: pathOf(x.p) }));
}

export function go(path) { if (location.hash !== `#${path}`) location.hash = path; else route(); }
function openPage(id, o = {}) { pendingFocusTitle = !!o.focusTitle; go(`/p/${id}`); }
let pendingFocusTitle = false;

function newPage({ parent = null, kind = 'page', title = '', content, schema, icon, open = true, template = false } = {}) {
  const fields = { parent_id: parent, kind, title, icon: icon || null, template };
  if (content) fields.content = content;
  if (kind === 'db') fields.schema = schema || defaultSchema();
  const p = store.create(fields);
  if (parent) { openSet.add(parent); saveOpen(); }
  if (open) openPage(p.id, { focusTitle: !title });
  return p;
}

async function uploadFile(file, pageId) {
  if (file.size > 20 * 1024 * 1024) throw new Error('Files can be up to 20 MB');
  const data = await api('POST', `/api/v1/files?page=${encodeURIComponent(pageId)}&name=${encodeURIComponent(file.name || 'file')}`, file, { raw: true, headers: { 'content-type': file.type || 'application/octet-stream' } });
  return data.file;
}
const fileUrl = (key) => `/api/v1/files/${encodeURIComponent(key)}`;

// ---------- Sidebar ----------
function renderSide() {
  const favs = [...store.pages.values()].filter((p) => p.fav && !p.trashed_at).sort((a, b) => titleOf(a).localeCompare(titleOf(b)));
  const templates = [...store.pages.values()].filter((p) => p.template && !p.trashed_at && !isRow(p));
  const trashCount = [...store.pages.values()].filter((p) => p.trashed_at && p.trash_root).length;
  const roots = store.children(null).filter((p) => !p.template);
  const scroll = $('.de-tree-wrap', side)?.scrollTop || 0;
  side.querySelector('.de-side-body').innerHTML = `
    ${hubNav()}
    ${taskNav()}
    ${spaceSwitch()}
    ${favs.length ? `<section class="de-sec"><h2 class="de-sec-title">Favourites</h2><ul class="de-tree" role="tree">${favs.map((p) => treeItem(p, 0, true)).join('')}</ul></section>` : ''}
    <section class="de-sec"><h2 class="de-sec-title">Pages <button type="button" class="icon-btn tiny" data-act="newroot" aria-label="New page" title="New page">${ICONS.plus}</button></h2>
      <ul class="de-tree" role="tree" data-root="1">${roots.map((p) => treeItem(p, 0)).join('') || '<li class="de-tree-empty muted">No pages yet</li>'}</ul></section>
    ${templates.length ? `<section class="de-sec"><h2 class="de-sec-title">Templates</h2><ul class="de-tree">${templates.map((p) => treeItem(p, 0, true)).join('')}</ul></section>` : ''}
    <ul class="de-side-links">
      <li><a href="#/trash" data-nav="trash">${ICONS.trash}<span>Trash</span>${trashCount ? `<small>${trashCount}</small>` : ''}</a></li>
      <li><a href="#/settings" data-nav="settings">${ICONS.settings}<span>Settings, import, export</span></a></li>
    </ul>`;
  const wrap = $('.de-tree-wrap', side);
  if (wrap) wrap.scrollTop = scroll;
  markActive();
}

// ---------- Spaces (private, plus shared ones such as Family) ----------
function spaceLabel(s) { return `${s.icon || (s.kind === 'personal' ? '🔒' : '👥')} ${s.kind === 'personal' ? 'Private' : s.name}`; }

function spaceSwitch() {
  const cur = store.spaceInfo(store.space);
  if (!cur) return '';
  return `<button type="button" class="de-space-btn" data-act="space" aria-haspopup="menu" title="Switch space">
    <span class="de-space-name">${esc(spaceLabel(cur))}</span>${ICONS.chevron}</button>`;
}

function spaceMenu(anchor) {
  const cur = store.spaceInfo(store.space);
  menu(anchor, [
    { heading: 'Spaces' },
    ...store.spaces.map((sp) => ({ label: spaceLabel(sp), checked: sp.id === store.space, onClick: () => { store.setSpace(sp.id); go('/'); } })),
    '-',
    cur && cur.kind !== 'personal' ? { label: cur.role === 'owner' ? 'People and sharing…' : 'People…', icon: '👥', onClick: () => peopleDialog(cur) } : null,
    { label: 'New shared space…', icon: ICONS.plus, onClick: newSpace },
    cur && cur.kind !== 'personal' && cur.role === 'owner' ? { label: 'Rename this space…', icon: '✎', onClick: () => renameSpace(cur) } : null,
    cur && cur.kind !== 'personal' && cur.role === 'owner' ? { label: 'Change its icon…', icon: '🙂', onClick: () => emojiPicker(anchor, (em) => store.updateSpace(cur.id, { icon: em }).catch((err) => toast(err.message))) } : null,
    cur && cur.kind !== 'personal' && cur.role !== 'owner' ? { label: 'Leave this space…', icon: '↩', danger: true, onClick: () => leaveSpace(cur) } : null,
    cur && cur.kind !== 'personal' && cur.role === 'owner' ? { label: 'Delete this space…', icon: ICONS.trash, danger: true, onClick: () => deleteSpace(cur) } : null,
  ]);
}

async function newSpace() {
  const name = await promptDialog('New shared space', { placeholder: 'e.g. Family', ok: 'Create', label: 'Name' });
  if (!name || !name.trim()) return;
  try {
    const sp = await store.createSpace(name.trim());
    toast(`Made "${sp.name}". Pages you add here stay in this space.`);
    go('/');
  } catch (err) { toast(err.code === 'signin' ? 'Sign in again first' : `Not made: ${err.message}`); }
}

async function renameSpace(sp) {
  const name = await promptDialog('Rename space', { value: sp.name, label: 'Name' });
  if (!name || !name.trim()) return;
  try { await store.updateSpace(sp.id, { name: name.trim() }); } catch (err) { toast(`Not renamed: ${err.message}`); }
}

async function deleteSpace(sp) {
  if (!(await confirmDialog(`Delete "${sp.name}"?`, 'Only an empty space can be deleted. Move its pages and task projects to another space first. Pages in its trash are deleted for good.', { ok: 'Delete', danger: true }))) return;
  try { await store.deleteSpace(sp.id); toast('Space deleted'); go('/'); }
  catch (err) { toast(err.code === 'not_empty' ? 'Move or delete its pages, projects and tasks first' : `Not deleted: ${err.message}`); }
}

const ROLE_INFO = { viewer: 'Can view', editor: 'Can edit', owner: 'Owner (can edit and share)' };
const roleSelect = (name, value) => `<select name="${name}">${Object.entries(ROLE_INFO).map(([r, t]) => `<option value="${r}"${r === value ? ' selected' : ''}>${esc(t)}</option>`).join('')}</select>`;

// Who is in a shared space; owners invite people, change roles and remove people here.
async function peopleDialog(sp) {
  const d = h(`<dialog class="de-dialog de-people"><form method="dialog"><h2>People in ${esc(sp.name)}</h2>
    <div class="de-people-list muted">Loading…</div>
    <div class="de-people-invite" hidden>
      <h3>Invite someone</h3>
      <div class="de-people-row"><label class="field">Email<input name="email" type="email" autocomplete="off" placeholder="name@example.com"></label>
      <label class="field">Name (optional)<input name="name" autocomplete="off"></label>
      <label class="field">Access${roleSelect('role', 'editor')}</label></div>
      <p class="muted small">They sign in to Dogear with that email, once it is also allowed in Cloudflare Access. Each person keeps their own private pages; only this space is shared.</p>
      <p><button type="button" class="btn primary" data-invite>Invite</button></p>
      <div class="de-invite-note" hidden></div>
    </div>
    <div class="de-dialog-actions"><button class="btn" value="done">Done</button></div></form></dialog>`);
  document.body.append(d);
  d.addEventListener('close', () => d.remove());
  d.showModal();
  const list = $('.de-people-list', d);
  const render = async () => {
    let data;
    try { data = await store.members(sp.id); } catch (err) { list.textContent = err.code === 'offline' ? 'People can be seen when you are online.' : `Could not load people: ${err.message}`; return; }
    if (!data.available) { list.textContent = 'Sharing with other people is not set up for this Dogear yet.'; return; }
    $('.de-people-invite', d).hidden = !data.canManage;
    list.classList.remove('muted');
    const ownerLine = `<li><span><b>Owner of this Dogear</b></span><span class="muted">Owner</span></li>`;
    list.innerHTML = `<ul class="de-people-ul">${ownerLine}${data.members.map((m) => `<li data-user="${esc(m.userId)}">
      <span><b>${esc(m.name || m.email)}</b>${m.name ? ` <span class="muted">${esc(m.email)}</span>` : ''}${m.userId === data.you ? ' <span class="muted">(you)</span>' : ''}${m.status === 'paused' ? ' <span class="muted">(paused)</span>' : ''}</span>
      ${data.canManage ? `${roleSelect('r', m.role)}${store.isOwner ? `<button type="button" class="icon-btn" data-link title="iPhone link code" aria-label="iPhone link code for ${esc(m.email)}">📱</button>` : ''}<button type="button" class="icon-btn" data-remove aria-label="Remove ${esc(m.email)}">${ICONS.trash}</button>` : `<span class="muted">${esc(ROLE_INFO[m.role] || m.role)}</span>`}
    </li>`).join('')}</ul>${data.members.length ? '' : '<p class="muted">Nobody else is in this space yet.</p>'}`;
    for (const li of list.querySelectorAll('li[data-user]')) {
      const uid = li.dataset.user;
      const sel = li.querySelector('select');
      if (sel) sel.onchange = () => store.setMemberRole(sp.id, uid, sel.value).then(() => toast('Role changed'), (err) => { toast(`Not changed: ${err.message}`); render(); });
      const ln = li.querySelector('[data-link]');
      if (ln) ln.onclick = () => store.memberLinkCode(sp.id, uid).then((r) => showLinkCode(d, r.pair), (err) => toast(`No code: ${err.message}`));
      const rm = li.querySelector('[data-remove]');
      if (rm) rm.onclick = async () => {
        if (!(await confirmDialog('Remove from this space?', 'They lose access to this space at once (within a minute on open pages). Their private pages are not touched.', { ok: 'Remove', danger: true }))) return;
        store.removeMember(sp.id, uid).then(() => { toast('Removed'); render(); }, (err) => toast(`Not removed: ${err.message}`));
      };
    }
  };
  $('[data-invite]', d).onclick = async () => {
    const f = $('form', d);
    const email = f.email.value.trim();
    if (!email) { f.email.focus(); return; }
    try {
      const name = f.name.value.trim();
      await store.invite(sp.id, { email, name, role: f.role.value });
      f.email.value = ''; f.name.value = '';
      showInviteNote(d, email, name, sp);
      render();
    } catch (err) { toast(`Not invited: ${err.message}`); }
  };
  render();
}

// A link code made by the owner for someone in the space: they paste it on the iPhone app's
// link screen. It works like their own phone, and they (or the owner) can remove it later.
function showLinkCode(d, pair) {
  const box = $('.de-invite-note', d);
  box.innerHTML = `<p class="small"><b>iPhone link code.</b> In the Dogear iPhone app, paste this under "Or paste the code" on the link screen. Anyone with it can act as this person, so share it privately.</p>
    <textarea readonly rows="3"></textarea>
    <p><button type="button" class="btn" data-copy-link>Copy code</button></p>`;
  const ta = $('textarea', box);
  ta.value = pair;
  box.hidden = false;
  $('[data-copy-link]', box).onclick = () => navigator.clipboard.writeText(pair).then(() => toast('Copied'), () => { ta.select(); toast('Select and copy the code'); });
}

// Dogear can't send email yet (Cloudflare only mails verified addresses for free), so the
// owner sends the invite themselves: a ready-made message with the link.
function showInviteNote(d, email, name, sp) {
  const box = $('.de-invite-note', d);
  const text = `Hi${name ? ` ${name.split(' ')[0]}` : ''}, I've shared "${sp.name}" with you in Dogear, my notes app. Open ${location.origin}/ and sign in as ${email} (you can ask for a one-time code by email). Your own pages stay private to you.`;
  box.innerHTML = `<p class="small"><b>${esc(email)} is invited.</b> Dogear doesn't send an email, so send them this:</p>
    <p class="small de-access-reminder"><b>One more step:</b> ${store.isOwner
      ? 'add their email to the <b>collar-members</b> rule group in Cloudflare Access (Zero Trust, Access controls, Rule groups). Until then the sign-in page turns them away.'
      : 'ask the owner of this Dogear to let their email in at sign-in. Until then the sign-in page turns them away.'}</p>
    <textarea readonly rows="4"></textarea>
    <p><button type="button" class="btn" data-copy-invite>Copy message</button></p>`;
  const ta = $('textarea', box);
  ta.value = text;
  box.hidden = false;
  $('[data-copy-invite]', box).onclick = () => navigator.clipboard.writeText(text).then(() => toast('Copied'), () => { ta.select(); toast('Select and copy the message'); });
}

async function leaveSpace(sp) {
  if (!(await confirmDialog(`Leave "${sp.name}"?`, 'Its pages disappear from your Dogear. An owner of the space can invite you again.', { ok: 'Leave', danger: true }))) return;
  try { await store.leaveSpace(sp.id); toast('You left the space'); go('/'); } catch (err) { toast(`Not left: ${err.message}`); }
}

function moveToSpaceMenu(anchor, p) {
  const here = store.spaceOf(p);
  const others = store.spaces.filter((sp) => sp.id !== here && store.canEdit(sp.id));
  if (!others.length) { toast('Make a shared space first (from the space menu at the top of the sidebar)'); return; }
  menu(anchor, [
    { heading: 'Move to space' },
    ...others.map((sp) => ({ label: spaceLabel(sp), onClick: () => {
      const n = store.subtree(p.id).length;
      store.moveToSpace(p.id, sp.id);
      store.setSpace(sp.id);
      toast(`Moved${n > 1 ? ` with ${n - 1} page${n === 2 ? '' : 's'} inside` : ''} to ${sp.kind === 'personal' ? 'Private' : sp.name}`);
    } })),
  ]);
}

function showOfflineStatus() {
  const el = $('[data-offline-status]', main);
  if (!el) return;
  el.textContent = !settings.offline ? 'Off: pages you have opened before still open offline.'
    : store.offlineLeft ? `Copying pages to this device: ${store.offlineLeft} to go.`
    : store.offlineAt ? 'Every page is on this device.' : 'Copying pages to this device…';
}
store.addEventListener('offline', showOfflineStatus);

// ---------- Reminders (Web Push) ----------
async function setupReminders() {
  const sec = $('[data-reminders]', main);
  if (!sec) return;
  const status = $('[data-push-status]', sec);
  const on = $('[data-act="push-on"]', sec);
  const off = $('[data-act="push-off"]', sec);
  const test = $('[data-act="push-test"]', sec);
  const supported = 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window;
  const standalone = matchMedia('(display-mode: standalone)').matches || navigator.standalone;
  if (!supported) {
    on.hidden = true;
    status.textContent = /iPhone|iPad/.test(navigator.userAgent) && !standalone
      ? 'On an iPhone: Share › Add to Home Screen, open Dogear from there, then turn reminders on.'
      : 'This browser can\'t show reminders.';
    return;
  }
  const reg = await navigator.serviceWorker.ready;
  const show = async () => {
    const sub = await reg.pushManager.getSubscription();
    on.hidden = !!sub; off.hidden = !sub; test.hidden = !sub;
    status.textContent = Notification.permission === 'denied' ? 'Notifications are blocked for Dogear in this browser\'s settings.'
      : sub ? 'On for this device.' : 'Off for this device.';
  };
  on.onclick = async () => {
    on.disabled = true;
    try {
      if ((await Notification.requestPermission()) !== 'granted') { await show(); return; }
      const { key } = await api('GET', '/api/v1/push/key');
      const raw = Uint8Array.from(atob(key.replace(/-/g, '+').replace(/_/g, '/') + '==='.slice((key.length + 3) % 4)), (c) => c.charCodeAt(0));
      const sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: raw });
      const name = /iPhone/.test(navigator.userAgent) ? 'iPhone' : /iPad/.test(navigator.userAgent) ? 'iPad' : /Android/.test(navigator.userAgent) ? 'Android' : /Mac/.test(navigator.userAgent) ? 'Mac' : 'Computer';
      await api('POST', '/api/v1/push/subscribe', { subscription: sub.toJSON(), name });
      toast('Reminders are on for this device');
    } catch (err) { toast(`Couldn't turn reminders on: ${err.message}`); }
    on.disabled = false;
    show();
  };
  off.onclick = async () => {
    const sub = await reg.pushManager.getSubscription();
    if (sub) { await api('POST', '/api/v1/push/unsubscribe', { endpoint: sub.endpoint }).catch(() => {}); await sub.unsubscribe(); }
    show();
  };
  test.onclick = async () => {
    try { const r = await api('POST', '/api/v1/push/test'); toast(r.sent ? 'Sent. It should appear in a few seconds.' : 'No device got it. Turn reminders off and on again.'); }
    catch (err) { toast(err.message); }
  };
  show();
}

// ---------- Linked phones and tablets ----------
async function loadDevices() {
  const list = $('.de-devices', main);
  if (!list) return;
  try {
    const { devices } = await api('GET', '/api/v1/devices');
    list.innerHTML = devices.length ? devices.map((d) => `<li data-id="${esc(d.id)}"><span class="de-dev-name">${esc(d.name)}</span>
      <span class="muted small">Linked ${esc(dateTime(d.created_at))} · ${d.last_used_at ? `last used ${esc(relTime(d.last_used_at))}` : 'not used yet'}</span>
      <button type="button" class="btn small danger" data-act="unlink">Remove</button></li>`).join('') : '<li class="muted small">No devices linked yet.</li>';
  } catch (err) { list.innerHTML = `<li class="muted small">${esc(err.message)}</li>`; }
  list.onclick = async (e) => {
    const b = e.target.closest('[data-act="unlink"]');
    if (!b) return;
    const li = b.closest('li');
    if (!(await confirmDialog('Remove this device?', `${$('.de-dev-name', li).textContent} is signed out at once. Your notes stay in your account.`, { ok: 'Remove', danger: true }))) return;
    try { await api('DELETE', `/api/v1/devices/${li.dataset.id}`); loadDevices(); } catch (err) { toast(err.message); }
  };
  $('[data-act="link-device"]', main).onclick = linkDevice;
}

async function linkDevice() {
  const name = await promptDialog('Link a device', { label: 'Device name', value: 'iPhone', ok: 'Make a link code' });
  if (!name) return;
  let out;
  try { out = await api('POST', '/api/v1/devices', { name }); } catch (err) { toast(err.message); return; }
  const { default: qrcode } = await import('/assets/vendor/qrcode-generator.2.0.4.js');
  const qr = qrcode(0, 'M');
  qr.addData(out.pair);
  qr.make();
  const dlg = h(`<dialog class="de-dialog de-pair"><h2>Scan with the Dogear app</h2>
    <p class="muted small">Open Dogear on ${esc(name)} and tap <b>Scan link code</b>. This code works once: it is shown only now.</p>
    <div class="de-qr">${qr.createSvgTag({ cellSize: 5, margin: 4, scalable: true })}</div>
    <details><summary class="small">Can't scan? Copy the code instead</summary><div class="de-share-link"><input readonly aria-label="Link code" value="${esc(out.pair)}"><button type="button" class="btn small" data-copy>Copy</button></div></details>
    <div class="de-dialog-actions"><button type="button" class="btn primary" data-close>Done</button></div></dialog>`);
  document.body.append(dlg);
  dlg.querySelector('[data-copy]').onclick = async () => { await navigator.clipboard.writeText(out.pair); toast('Copied'); };
  dlg.querySelector('[data-close]').onclick = () => dlg.close();
  dlg.addEventListener('close', () => { dlg.remove(); loadDevices(); });
  dlg.showModal();
}

function treeItem(p, depth, flat = false) {
  const kids = flat || p.kind === 'db' ? [] : store.children(p.id).filter((c) => !c.template);
  const open = openSet.has(p.id);
  return `<li role="treeitem" aria-expanded="${kids.length ? open : 'false'}" data-id="${p.id}">
    <div class="de-ti" style="--depth:${depth}" draggable="false">
      <button type="button" class="de-ti-arrow${kids.length ? '' : ' none'}${open ? ' open' : ''}" data-act="toggle" aria-label="${open ? 'Close' : 'Open'}" tabindex="-1">${ICONS.chevron}</button>
      <a href="#/p/${p.id}" class="de-ti-link"><span class="de-ti-icon">${esc(iconOf(p))}</span><span class="de-ti-title">${esc(titleOf(p))}</span></a>
      <span class="de-ti-tools"><button type="button" class="icon-btn tiny" data-act="more" aria-label="More" tabindex="-1">${ICONS.dots}</button>${p.kind !== 'db' && !flat ? `<button type="button" class="icon-btn tiny" data-act="add" aria-label="Add a page inside" title="Add a page inside" tabindex="-1">${ICONS.plus}</button>` : ''}</span>
    </div>
    ${kids.length && open ? `<ul role="group">${kids.map((c) => treeItem(c, depth + 1)).join('')}</ul>` : ''}</li>`;
}

function markActive() {
  $$('.de-ti.active', side).forEach((x) => x.classList.remove('active'));
  if (current && current.id) $$(`li[data-id="${current.id}"] > .de-ti`, side).forEach((x) => x.classList.add('active'));
  $$('[data-nav]', side).forEach((a) => a.classList.toggle('active', location.hash === `#/${a.dataset.nav}`));
  // Today and Upcoming are part of the main task list now.
  if (/^#\/tasks\/(today|upcoming)$/.test(location.hash)) $$('[data-nav="tasks"]', side).forEach((a) => a.classList.add('active'));
  const hub = /^#\/(feeds|shop|alerts|books)\//.exec(location.hash);
  if (hub) $$(`[data-nav="${hub[1]}"]`, side).forEach((a) => a.classList.add('active'));
}

side.addEventListener('click', (e) => {
  const act = e.target.closest('[data-act]')?.dataset.act;
  const li = e.target.closest('li[data-id]');
  const id = li && li.dataset.id;
  if (act === 'quickadd') { quickAddDialog(); return; }
  if (act === 'newproject') { e.preventDefault(); newProject(); return; }
  if (act === 'toggle' && id) { if (openSet.has(id)) openSet.delete(id); else openSet.add(id); saveOpen(); renderSide(); return; }
  if (act === 'add' && id) { newPage({ parent: id }); return; }
  if (act === 'more' && id) { pageMenu(e.target.closest('button'), store.get(id)); return; }
  if (act === 'newroot') { newMenu(e.target.closest('button')); return; }
  if (act === 'new') { newMenu(e.target.closest('button')); return; }
  if (act === 'space') { spaceMenu(e.target.closest('button')); return; }
  if (act === 'find') { quickFind(); return; }
  if (e.target.closest('a') && window.matchMedia('(max-width: 800px)').matches) closeSide();
});
side.addEventListener('contextmenu', (e) => {
  const li = e.target.closest('li[data-id]');
  if (!li) return;
  e.preventDefault();
  pageMenu({ left: e.clientX, right: e.clientX, top: e.clientY, bottom: e.clientY, width: 0, height: 0 }, store.get(li.dataset.id));
});

// Drag pages in the sidebar: above, below or inside another page.
side.addEventListener('pointerdown', (e) => {
  const ti = e.target.closest('.de-ti');
  if (!ti || e.button > 0 || e.target.closest('button') || e.pointerType === 'touch') return;
  const li = ti.parentElement;
  const id = li.dataset.id;
  const start = { x: e.clientX, y: e.clientY };
  let dragging = false;
  let target = null;
  const line = h('<div class="de-tree-drop" hidden></div>');
  const move = (ev) => {
    if (!dragging && Math.hypot(ev.clientX - start.x, ev.clientY - start.y) > 6) { dragging = true; document.body.append(line); ti.classList.add('dragging'); ti.setPointerCapture(ev.pointerId); }
    if (!dragging) return;
    const over = document.elementFromPoint(ev.clientX, ev.clientY)?.closest('.de-ti');
    $$('.de-ti.drop-in', side).forEach((x) => x.classList.remove('drop-in'));
    line.hidden = true;
    target = null;
    if (!over || over === ti || li.contains(over)) return;
    const overId = over.parentElement.dataset.id;
    const r = over.getBoundingClientRect();
    const y = (ev.clientY - r.top) / r.height;
    const op = store.get(overId);
    if (y > 0.3 && y < 0.7 && op && op.kind !== 'db') { over.classList.add('drop-in'); target = { mode: 'in', id: overId }; return; }
    target = { mode: y <= 0.3 ? 'before' : 'after', id: overId };
    line.hidden = false;
    line.style.top = `${(y <= 0.3 ? r.top : r.bottom) - 1}px`;
    line.style.left = `${r.left + parseFloat(getComputedStyle(over).paddingLeft)}px`;
    line.style.width = `${r.width - parseFloat(getComputedStyle(over).paddingLeft)}px`;
  };
  const up = () => {
    ti.removeEventListener('pointermove', move); ti.removeEventListener('pointerup', up); ti.removeEventListener('pointercancel', up);
    line.remove();
    ti.classList.remove('dragging');
    $$('.de-ti.drop-in', side).forEach((x) => x.classList.remove('drop-in'));
    if (!dragging || !target) return;
    li.dataset.dragged = '1';
    const o = store.get(target.id);
    if (target.mode === 'in') {
      const kids = store.children(o.id);
      store.update(id, { parent_id: o.id, pos: posBetween(kids.length ? kids[kids.length - 1].pos : '', '') });
      openSet.add(o.id); saveOpen();
    } else {
      const sibs = store.children(o.parent_id || null).filter((x) => x.id !== id);
      const i = sibs.findIndex((x) => x.id === o.id);
      const pos = target.mode === 'before' ? posBetween(i > 0 ? sibs[i - 1].pos : '', o.pos) : posBetween(o.pos, sibs[i + 1] ? sibs[i + 1].pos : '');
      store.update(id, { parent_id: o.parent_id || null, pos });
    }
  };
  ti.addEventListener('pointermove', move); ti.addEventListener('pointerup', up); ti.addEventListener('pointercancel', up);
});
side.addEventListener('click', (e) => { const li = e.target.closest('li[data-dragged]'); if (li) { e.preventDefault(); delete li.dataset.dragged; } }, true);

function newMenu(anchor) {
  const own = [...store.pages.values()].filter((p) => p.template && !p.trashed_at && !isRow(p));
  menu(anchor, [
    { heading: 'New' },
    { label: 'Page', icon: ICONS.page, kbd: 'Alt+N', onClick: () => newPage() },
    { label: 'Database', icon: ICONS.db, onClick: () => newPage({ kind: 'db', title: '' }) },
    { heading: 'From a template' },
    ...STARTERS.map((s) => ({ label: s.title, icon: esc(s.icon), hint: s.hint, onClick: () => useStarter(s) })),
    ...own.map((t) => ({ label: titleOf(t), icon: esc(iconOf(t)), hint: 'Your template', onClick: () => fromTemplate(t) })),
  ]);
}

function useStarter(s, parent = null) {
  if (s.kind === 'db') {
    const db = newPage({ parent, kind: 'db', title: s.title, icon: s.icon, schema: s.schema(), open: false });
    const rows = s.rows ? s.rows(db.schema) : [];
    if (rows.length) store.createMany(rows.map((r, i) => ({ parent_id: db.id, pos: posBetween('', '') + i, ...r })));
    openPage(db.id);
    return db;
  }
  return newPage({ parent, title: s.title, icon: s.icon, content: starterBlocks(s) });
}

async function fromTemplate(t, parent = null) {
  let content = [];
  try { content = (await store.content(t.id)).content; } catch { toast('That template is not available offline'); return; }
  const fresh = content.map((b) => ({ ...b, id: newId().slice(0, 10) }));
  const title = t.title && /\{date\}/i.test(t.title) ? t.title.replace(/\{date\}/ig, new Date().toLocaleDateString()) : t.title;
  if (t.kind === 'db') return newPage({ parent, kind: 'db', title, icon: t.icon, schema: schemaOf(t) });
  return newPage({ parent, title, icon: t.icon, content: fresh });
}

// ---------- Page menu (sidebar ••• and the page's ••• button) ----------
function pageMenu(anchor, p) {
  if (!p) return;
  const row = isRow(p);
  menu(anchor, [
    { heading: titleOf(p) },
    { label: p.fav ? 'Remove from favourites' : 'Add to favourites', icon: ICONS.star, onClick: () => store.update(p.id, { fav: !p.fav }) },
    { label: 'Rename', icon: '✎', onClick: async () => { const t = await promptDialog('Rename page', { value: p.title }); if (t != null) store.update(p.id, { title: t.slice(0, 500) }); } },
    { label: 'Open in a new tab', icon: ICONS.open, onClick: () => window.open(`#/p/${p.id}`, '_blank') },
    { label: 'Copy link', icon: ICONS.link, onClick: () => navigator.clipboard.writeText(`${location.origin}/#/p/${p.id}`).then(() => toast('Link copied')) },
    { label: 'Duplicate', icon: ICONS.copy, onClick: () => duplicatePage(p) },
    { label: 'Move to…', icon: '↪', onClick: () => moveDialog(p) },
    !row && store.spaces.length ? { label: 'Move to space…', icon: '⇄', onClick: () => moveToSpaceMenu(anchor, p) } : null,
    p.kind !== 'db' ? { label: 'Add a page inside', icon: ICONS.plus, onClick: () => newPage({ parent: p.id }) } : null,
    !row ? { label: p.template ? 'Stop using as a template' : 'Use as a template', icon: ICONS.template, onClick: () => { store.update(p.id, { template: !p.template }); toast(p.template ? 'Saved as a template. Find it under New.' : 'No longer a template'); } } : null,
    '-',
    { label: 'Share…', icon: ICONS.share, onClick: () => shareDialog(p) },
    p.kind !== 'db' ? { label: 'Page history', icon: ICONS.history, onClick: () => historyDialog(p) } : null,
    p.kind === 'db' ? { label: 'Download as CSV', icon: ICONS.export, onClick: () => downloadCsv(p) } : { label: 'Download as Markdown', icon: ICONS.export, onClick: () => exportPageMd(p, { lookup, fileUrl }) },
    '-',
    { label: 'Move to trash', icon: ICONS.trash, danger: true, kbd: '', onClick: () => trashPage(p) },
  ]);
}

function trashPage(p) {
  store.trash(p.id);
  toast(`Moved "${titleOf(p)}" to the trash`, { action: 'Undo', onAction: () => store.restore(p.id) });
  if (current && store.subtree(p.id).includes(current.id)) go(p.parent_id ? `/p/${p.parent_id}` : '/');
}

async function duplicatePage(p) {
  const ids = store.subtree(p.id).filter((id) => !store.get(id)?.trashed_at);
  if (ids.length > 200) { toast('That page has over 200 pages inside. Duplicate a smaller part.'); return; }
  const map = new Map(ids.map((id) => [id, newId()]));
  const list = [];
  for (const id of ids) {
    const src = store.get(id);
    let content = [];
    try { content = (await store.content(id)).content; } catch { toast('Duplicating needs a connection'); return; }
    let text = JSON.stringify(content);
    for (const [a, b] of map) text = text.split(a).join(b);
    list.push({
      id: map.get(id), parent_id: id === p.id ? p.parent_id : map.get(src.parent_id), kind: src.kind,
      title: id === p.id ? `${titleOf(src)} (copy)` : src.title, icon: src.icon, cover: src.cover,
      pos: id === p.id ? posBetween(src.pos, store.children(src.parent_id || null).find((x) => x.pos > src.pos)?.pos || '') : src.pos,
      props: src.props, schema: src.schema, content: JSON.parse(text),
    });
  }
  store.createMany(list);
  openPage(map.get(p.id));
}

function moveDialog(p) {
  pagePicker(document.querySelector('.de-crumbs') || main, (target) => {
    if (target === undefined) return;
    const parent = target ? target.id : null;
    if (parent && store.subtree(p.id).includes(parent)) { toast("A page can't go inside itself"); return; }
    if (target && store.spaceOf(target) !== store.spaceOf(p)) { toast('That page is in another space. Use "Move to space" first.'); return; }
    if (target && target.kind === 'db' && p.kind === 'db') { toast("A database can't go inside a database"); return; }
    const kids = store.children(parent);
    store.update(p.id, { parent_id: parent, pos: posBetween(kids.length ? kids[kids.length - 1].pos : '', '') });
    toast(`Moved to ${target ? titleOf(target) : 'the top level'}`);
  }, { top: true, exclude: p.id, title: 'Move to' });
}

function pagePicker(anchor, cb, { top = false, exclude = null, title = 'Link to page', dbs = true } = {}) {
  const el = h(`<div class="de-picker"><input type="text" placeholder="Search pages" aria-label="${esc(title)}"><div class="de-picker-list" role="listbox"></div></div>`);
  const input = el.querySelector('input');
  const list = el.querySelector('.de-picker-list');
  let items = [];
  let idx = 0;
  const draw = () => {
    items = findPages(input.value, 12, { rows: true }).filter((p) => !exclude || !store.subtree(exclude).includes(p.id)).filter((p) => dbs || p.kind !== 'db');
    if (top) items.unshift({ id: null, title: 'Top level (no parent)', icon: '⌂', path: '' });
    idx = Math.min(idx, items.length - 1);
    list.innerHTML = items.map((p, i) => `<button type="button" class="de-mi${i === idx ? ' active' : ''}" data-i="${i}"><span class="de-mi-icon">${esc(p.id ? iconOf(p) : p.icon)}</span><span class="de-mi-label">${esc(p.id ? titleOf(p) : p.title)}</span><span class="de-mi-hint">${esc(p.path || '')}</span></button>`).join('') || '<div class="de-menu-empty">No pages found</div>';
  };
  let picked = false;
  const pick = (i) => { picked = true; closeMenus(); const p = items[i]; cb(p && p.id ? store.get(p.id) : p ? null : undefined); };
  list.addEventListener('click', (e) => { const b = e.target.closest('button'); if (b) pick(Number(b.dataset.i)); });
  input.addEventListener('input', () => { idx = 0; draw(); });
  input.addEventListener('keydown', (e) => {
    if (e.key === 'ArrowDown') { e.preventDefault(); idx = Math.min(items.length - 1, idx + 1); draw(); }
    if (e.key === 'ArrowUp') { e.preventDefault(); idx = Math.max(0, idx - 1); draw(); }
    if (e.key === 'Enter') { e.preventDefault(); pick(idx); }
  });
  draw();
  popover(anchor, el, { className: 'de-pop-picker', onClose: () => { if (!picked) cb(undefined); } });
}

// ---------- Page view ----------
function closeCurrent() {
  if (closeTasks) { closeTasks(); closeTasks = null; }
  if (!current) return;
  if (current.editor) current.editor.destroy();
  if (current.db) current.db.destroy();
  current = null;
}

async function showPage(id) {
  const p = store.get(id);
  if (current && current.id === id) return;
  closeCurrent();
  if (!p) {
    if (!store.lastSync) { main.innerHTML = '<div class="de-loading muted">Loading…</div>'; await store.sync(); if (store.get(id)) return showPage(id); }
    main.innerHTML = `<div class="de-empty-state"><h1>Page not found</h1><p class="muted">It may have been deleted for good.</p><p><a class="btn" href="#/">Go home</a></p></div>`;
    return;
  }
  addRecent(id);
  localStorage.setItem('dogear:last', id);
  // Opening a page from another space (a link, search) shows that space in the sidebar.
  if (store.spaceOf(p) && store.spaceOf(p) !== store.space) { store.space = store.spaceOf(p); localStorage.setItem('dogear:space', store.space); renderSideSoon(); }
  current = { id };
  const row = isRow(p);
  main.innerHTML = `
    <div class="de-pagebar">
      <button type="button" class="icon-btn de-menu-btn" data-act="side" aria-label="Show the sidebar">${ICONS.menu}</button>
      <nav class="de-crumbs" aria-label="Breadcrumbs"></nav>
      <span class="de-saving" id="saving" aria-live="polite"></span>
      <button type="button" class="btn small de-sharebtn" data-act="share">${ICONS.share}<span>Share</span></button>
      <button type="button" class="icon-btn" data-act="fav" aria-pressed="${!!p.fav}" aria-label="Favourite" title="Favourite">${ICONS.star}</button>
      <button type="button" class="icon-btn" data-act="pagemenu" aria-label="Page options" title="Page options">${ICONS.dots}</button>
    </div>
    <div class="de-conflict" id="conflict" hidden></div>
    <article class="de-page${p.kind === 'db' ? ' is-db' : ''}" data-page="${p.id}">
      <div class="de-cover" hidden></div>
      <div class="de-head">
        <div class="de-head-tools">
          <button type="button" class="btn ghost small" data-act="icon">😀 <span>Add icon</span></button>
          <button type="button" class="btn ghost small" data-act="cover">🖼 <span>Add cover</span></button>
          ${p.template ? '<span class="de-badge">Template</span>' : ''}
        </div>
        <button type="button" class="de-icon" data-act="icon" aria-label="Change the icon" hidden></button>
        <h1 class="de-title" contenteditable="true" spellcheck="true" data-ph="${p.kind === 'db' ? 'Untitled database' : 'Untitled'}" role="textbox" aria-label="Page title"></h1>
      </div>
      <div class="de-props" hidden></div>
      <div class="de-body"></div>
      <section class="de-inside" hidden></section>
      <section class="de-backlinks" hidden></section>
    </article>`;
  renderCrumbs(p);
  renderHead(p);
  const titleEl = $('.de-title', main);
  titleEl.textContent = p.title || '';
  if (row) renderRowProps($('.de-props', main), p);
  const body = $('.de-body', main);
  if (p.kind === 'db') {
    current.db = mountDatabase(body, p.id);
    if (pendingFocusTitle || !p.title) { pendingFocusTitle = false; titleEl.focus(); }
    markActive();
    renderSide();
    return;
  }
  body.innerHTML = '<div class="de-loading muted">Loading…</div>';
  let entry;
  try {
    entry = await store.content(id);
  } catch (err) {
    if (!current || current.id !== id) return;
    body.innerHTML = `<div class="de-empty-state"><p>${err.status === 404 ? 'This page was deleted.' : "This page isn't saved on this device yet, and there's no connection."}</p></div>`;
    return;
  }
  if (!current || current.id !== id) return;
  body.innerHTML = '';
  // Viewers of a shared space read the page; nothing they type could be saved.
  if (!store.canEdit(store.spaceOf(p))) {
    titleEl.contentEditable = 'false';
    body.innerHTML = `<p class="muted small">You can view this space, not change it.</p><div class="rb-doc">${renderReadOnly(entry.content, { lookup, fileUrl })}</div>`;
    markActive();
    renderSide();
    return;
  }
  const editor = createEditor(body, {
    lookup,
    owner: store.isOwner,
    findPage: (q, n) => findPages(q, n),
    onChange: (blocks) => { store.update(id, { content: blocks }); },
    openPage: (pid, o) => openPage(pid, o),
    createChild: async (f) => newPage({ parent: id, title: f.title || '', open: false }),
    createDb: async () => { const d = newPage({ parent: id, kind: 'db', title: 'Untitled database', open: false }); return d; },
    pickPage: (anchor, cb) => pagePicker(anchor, (pg) => cb(pg || null)),
    upload: (file) => uploadFile(file, id),
    fileUrl,
    mountDb: (el, dbId) => mountDatabase(el, dbId, { inline: true }),
  });
  current.editor = editor;
  editor.setBlocks(entry.content);
  renderInside(p, entry.content);
  renderBacklinks(entry.backlinks || []);
  if (entry.offline) setSaving('Offline copy');
  if (pendingFocusTitle || (!p.title && !entry.content.length)) { pendingFocusTitle = false; titleEl.focus(); }
  markActive();
}

function renderCrumbs(p) {
  const crumbs = $('.de-crumbs', main);
  if (!crumbs) return;
  const chain = [...store.ancestors(p.id), p];
  crumbs.innerHTML = chain.map((x, i) => `${i ? '<span class="de-crumb-sep">/</span>' : ''}<a href="#/p/${x.id}" class="de-crumb${i === chain.length - 1 ? ' current' : ''}"><span>${esc(iconOf(x))}</span> <span>${esc(titleOf(x))}</span></a>`).join('');
}

function renderHead(p) {
  const cover = $('.de-cover', main);
  const iconBtn = $('.de-icon', main);
  if (!cover) return;
  cover.hidden = !p.cover;
  cover.dataset.cover = p.cover || '';
  cover.innerHTML = p.cover ? `<button type="button" class="btn small de-cover-change" data-act="cover">Change cover</button>` : '';
  iconBtn.hidden = !p.icon;
  iconBtn.textContent = p.icon || '';
  $('[data-act="icon"].btn', main).hidden = !!p.icon;
  $('[data-act="cover"].btn', main).hidden = !!p.cover;
  const fav = $('[data-act="fav"]', main);
  if (fav) fav.setAttribute('aria-pressed', String(!!p.fav));
  const share = $('[data-act="share"]', main);
  if (share) share.classList.toggle('on', !!(p.share_key || p.edit_key));
  document.title = `${p.icon ? `${p.icon} ` : ''}${titleOf(p)} · Dogear`;
}

// Pages inside this one that the content doesn't already show as page blocks.
function renderInside(p, content) {
  const el = $('.de-inside', main);
  if (!el || p.kind === 'db') return;
  const shown = new Set((content || (current && current.editor ? current.editor.getBlocks() : [])).filter((b) => b.type === 'page' || b.type === 'db').map((b) => b.page));
  const kids = store.children(p.id).filter((c) => !shown.has(c.id) && !c.template);
  el.hidden = !kids.length;
  el.innerHTML = kids.length ? `<h2>Pages inside</h2><ul>${kids.map((c) => `<li><a href="#/p/${c.id}"><span>${esc(iconOf(c))}</span> ${esc(titleOf(c))}</a></li>`).join('')}</ul>` : '';
}

function renderBacklinks(list) {
  const el = $('.de-backlinks', main);
  if (!el) return;
  const live = list.filter((b) => store.get(b.id) && !store.get(b.id).trashed_at);
  el.hidden = !live.length;
  el.innerHTML = live.length ? `<h2>Linked from</h2><ul>${live.map((b) => `<li><a href="#/p/${b.id}"><span>${esc(iconOf(store.get(b.id)))}</span> ${esc(titleOf(store.get(b.id)))}</a></li>`).join('')}</ul>` : '';
}

main.addEventListener('click', (e) => {
  const act = e.target.closest('[data-act]')?.dataset.act;
  if (!act) return;
  const p = current && store.get(current.id);
  if (act === 'side') { openSide(); return; }
  if (!p) return;
  const btn = e.target.closest('[data-act]');
  if (act === 'fav') store.update(p.id, { fav: !p.fav });
  if (act === 'pagemenu') pageMenu(btn, p);
  if (act === 'share') shareDialog(p, btn);
  if (act === 'icon') emojiPicker(btn, (em) => store.update(p.id, { icon: em }));
  if (act === 'cover') {
    menu(btn, [{ heading: 'Cover' }, ...COVERS.map((c) => ({ label: c[0].toUpperCase() + c.slice(1), icon: `<span class="de-swatch" data-cover="${c}"></span>`, checked: p.cover === c, onClick: () => store.update(p.id, { cover: c }) })), p.cover ? '-' : null, p.cover ? { label: 'Remove cover', danger: true, onClick: () => store.update(p.id, { cover: null }) } : null]);
  }
  if (act === 'conflict-mine') { store.forceMine(p.id, current.editor.getBlocks()); $('#conflict').hidden = true; }
  if (act === 'conflict-theirs') { store.takeTheirs(p.id, current.conflict); $('#conflict').hidden = true; }
});

// The title: plain text, Enter goes to the first block.
main.addEventListener('input', (e) => {
  if (!e.target.classList.contains('de-title') || !current) return;
  const t = e.target.textContent.replace(/\n/g, ' ');
  if (!t && e.target.innerHTML) e.target.innerHTML = '';
  saveTitle(current.id, t);
});
const saveTitle = debounce((id, t) => store.update(id, { title: t.slice(0, 500) }), 400);
main.addEventListener('keydown', (e) => {
  if (!e.target.classList.contains('de-title')) return;
  if (e.key === 'Enter' || (e.key === 'ArrowDown')) {
    e.preventDefault();
    saveTitle.flush(current.id, e.target.textContent);
    if (current.editor) { if (e.key === 'Enter') current.editor.newFirst(); else current.editor.focusStart(); }
  }
});
main.addEventListener('paste', (e) => {
  if (!e.target.classList.contains('de-title')) return;
  e.preventDefault();
  document.execCommand('insertText', false, e.clipboardData.getData('text/plain').replace(/\s+/g, ' '));
});

function setSaving(text) { const el = $('#saving'); if (el) el.textContent = text; }

// ---------- Share, history ----------
function shareDialog(p, anchor) {
  const isDb = p.kind === 'db';
  const el = h(`<div class="de-share"><h3>Share "${esc(titleOf(p))}"</h3>
    <div data-mode="share">
      <label class="de-switch"><input type="checkbox" ${p.share_key ? 'checked' : ''} ${isDb ? 'disabled' : ''}><span>Anyone with the link can <b>read</b> this page</span></label>
      <div class="de-share-link" hidden><input readonly aria-label="Read-only link"><button type="button" class="btn small" data-copy>Copy</button><a class="btn small" target="_blank" rel="noopener" data-view>View</a></div>
    </div>
    <div data-mode="edit">
      <label class="de-switch"><input type="checkbox" ${p.edit_key ? 'checked' : ''} ${isDb ? 'disabled' : ''}><span>Anyone with the link can <b>edit the list</b> (add, tick and remove to-do items)</span></label>
      <div class="de-share-link" hidden><input readonly aria-label="List link"><button type="button" class="btn small" data-copy>Copy</button><a class="btn small" target="_blank" rel="noopener" data-view>Open</a></div>
    </div>
    <p class="muted small">Good for shopping lists: people open the list link on their phone with no sign-in. Only this page is shared, not the pages inside it. Turning a link off stops it at once.</p>
    ${isDb ? '<p class="muted small">Databases can\'t be shared yet. Share a row instead.</p>' : ''}
    ${store.isOwner ? '<hr><button type="button" class="btn small" data-yap>Copy to a Park Yap pad</button> <span class="muted small">to write it with others live</span>' : ''}</div>`);
  const modes = { share: { key: 'share_key', path: '/share/#' }, edit: { key: 'edit_key', path: '/list/#' } };
  const fill = () => {
    const cur = store.get(p.id);
    for (const [mode, m] of Object.entries(modes)) {
      const box = el.querySelector(`[data-mode="${mode}"]`);
      const url = cur[m.key] ? `${location.origin}${m.path}${cur[m.key]}` : '';
      const link = box.querySelector('.de-share-link');
      link.hidden = !url;
      link.querySelector('input').value = url;
      link.querySelector('[data-view]').href = url || '#';
    }
  };
  el.addEventListener('change', async (e) => {
    const wrap = e.target.closest('[data-mode]');
    if (!wrap) return;
    const box = e.target;
    const mode = wrap.dataset.mode;
    box.disabled = true;
    try {
      // Send any unsaved edits first, so they aren't caught up in a change from a visitor.
      if (current && current.editor) current.editor.flush();
      await store.flush().catch(() => {});
      const out = await api('PATCH', `/api/v1/pages/${p.id}`, { [mode]: box.checked });
      const cur = store.get(p.id);
      cur.share_key = out.share_key; cur.edit_key = out.edit_key; cur.rev = out.rev;
      const c = store.contents.get(p.id); if (c) c.rev = out.rev;
      store.saveTree();
      fill();
      renderHead(cur);
    } catch (err) { box.checked = !box.checked; toast(err.status ? err.message : 'Sharing needs a connection'); }
    box.disabled = false;
  });
  el.addEventListener('click', async (e) => {
    const copy = e.target.closest('[data-copy]');
    if (copy) navigator.clipboard.writeText(copy.parentElement.querySelector('input').value).then(() => toast('Link copied'));
    if (e.target.closest('[data-yap]')) copyToYap(p);
  });
  fill();
  popover(anchor || $('[data-act="share"]', main) || main, el, { align: 'end', className: 'de-pop-share' });
}

async function copyToYap(p) {
  let content = [];
  try { content = p.kind === 'db' ? [] : (await store.content(p.id)).content; } catch { toast('This needs a connection'); return; }
  const md = `# ${titleOf(p)}\n\n${blocksToMd(content, { lookup })}`;
  try {
    const out = await api('POST', '/api/v1/park/yap', { title: titleOf(p), text: md });
    closeMenus();
    toast('Yap pad made', { action: 'Open', onAction: () => window.open(out.url, '_blank', 'noopener'), ms: 10000 });
  } catch (err) {
    toast(err.code === 'not_set_up' ? 'Park is not connected yet (see the README)' : err.message || 'Park could not be reached');
  }
}

// A Leash board from Park becomes a database: one row per card, its list as Status.
async function importLeash(anchor) {
  let boards;
  try { boards = (await api('GET', '/api/v1/park/leash')).boards; } catch (err) {
    toast(err.code === 'not_set_up' ? 'Park is not connected yet (see the README)' : err.message || 'Park could not be reached');
    return;
  }
  if (!boards.length) { toast('There are no Leash boards in Park yet'); return; }
  menu(anchor, boards.map((b) => ({ label: b.title || 'Untitled board', icon: ICONS.board, onClick: async () => {
    toast('Importing…', { ms: 60000 });
    try {
      const out = await api('POST', `/api/v1/park/leash/${encodeURIComponent(b.id)}/import`, {});
      await store.sync();
      toast(`Imported ${out.rows} card(s)`);
      openPage(out.page.id);
    } catch (err) { toast(`Import failed: ${err.message}`); }
  } })));
}

async function importVikunja(file, includeDone) {
  toast('Importing from Vikunja…', { ms: 60000 });
  try {
    const out = await api('POST', `/api/v1/import/vikunja?done=${includeDone ? 1 : 0}&tz=${encodeURIComponent(Intl.DateTimeFormat().resolvedOptions().timeZone || '')}`,
      file, { raw: true, headers: { 'content-type': file.type || 'application/octet-stream' } });
    await tasks.sync();
    const left = [out.skipped.attachments && `${out.skipped.attachments} attachment(s)`, out.skipped.assignees && `${out.skipped.assignees} assignee(s)`].filter(Boolean);
    toast(`Imported ${out.tasks} task(s) (${out.open} open) in ${out.projects} project(s)${left.length ? `. Not brought over: ${left.join(', ')}` : ''}`, { ms: 10000 });
    go('/tasks');
  } catch (err) { toast(`Import failed: ${err.message}`, { ms: 10000 }); }
}

async function loadKeys() {
  const list = $('.de-keys', main);
  if (!list) return;
  try {
    const { keys } = await api('GET', '/api/v1/keys');
    list.innerHTML = keys.length ? keys.map((k) => `<li data-id="${esc(k.id)}"><span class="de-dev-name">${esc(k.name)}</span>
      <span class="muted small">Made ${esc(dateTime(k.created_at))} · ${k.last_used_at ? `last used ${esc(relTime(k.last_used_at))}` : 'not used yet'}</span>
      <button type="button" class="btn small danger" data-act="revoke">Remove</button></li>`).join('') : '<li class="muted small">No API keys yet.</li>';
  } catch (err) { list.innerHTML = `<li class="muted small">${esc(err.message)}</li>`; }
  list.onclick = async (e) => {
    const b = e.target.closest('[data-act="revoke"]');
    if (!b) return;
    const li = b.closest('li');
    if (!(await confirmDialog('Remove this API key?', `Anything using "${$('.de-dev-name', li).textContent}" stops working at once.`, { ok: 'Remove', danger: true }))) return;
    try { await api('DELETE', `/api/v1/keys/${li.dataset.id}`); loadKeys(); } catch (err) { toast(err.message); }
  };
  $('[data-act="new-key"]', main).onclick = newKey;
}

async function newKey() {
  const name = await promptDialog('Make an API key', { label: 'What is it for?', value: 'Shortcuts', ok: 'Make key' });
  if (!name) return;
  let out;
  try { out = await api('POST', '/api/v1/keys', { name }); } catch (err) { toast(err.message); return; }
  const dlg = h(`<dialog class="de-dialog de-pair"><h2>Your API key</h2>
    <p class="muted small">Copy it now: it is shown only once. Anyone with it can add and tick off your tasks, so keep it private.</p>
    <div class="de-share-link"><input readonly aria-label="API key" value="${esc(out.secret)}"><button type="button" class="btn small" data-copy>Copy</button></div>
    <p class="muted small">Address: <code>${esc(out.base)}</code></p>
    <div class="de-dialog-actions"><button type="button" class="btn primary" data-close>Done</button></div></dialog>`);
  document.body.append(dlg);
  dlg.querySelector('[data-copy]').onclick = async () => { await navigator.clipboard.writeText(out.secret); toast('Copied'); };
  dlg.querySelector('[data-close]').onclick = () => dlg.close();
  dlg.addEventListener('close', () => { dlg.remove(); loadKeys(); });
  dlg.showModal();
}

async function historyDialog(p) {
  const d = h(`<dialog class="de-dialog de-history"><div class="de-history-wrap"><aside><h2>Page history</h2><ul class="de-hlist"><li class="muted">Loading…</li></ul></aside>
    <section class="de-hpreview"><p class="muted">Pick a version to see it.</p></section></div>
    <div class="de-dialog-actions"><button type="button" class="btn" data-close>Close</button><button type="button" class="btn primary" data-restore disabled>Restore this version</button></div></dialog>`);
  document.body.append(d);
  d.addEventListener('close', () => d.remove());
  d.showModal();
  let chosen = null;
  d.querySelector('[data-close]').onclick = () => d.close();
  try {
    const { versions } = await api('GET', `/api/v1/pages/${p.id}/history`);
    const ul = d.querySelector('.de-hlist');
    ul.innerHTML = versions.length ? versions.map((v) => `<li><button type="button" class="de-hitem" data-h="${v.id}"><strong>${esc(dateTime(v.at))}</strong><span class="muted small">${esc(v.title || 'Untitled')}</span></button></li>`).join('') : '<li class="muted">No earlier versions yet. Dogear keeps one every 10 minutes while you edit, up to 50.</li>';
    ul.addEventListener('click', async (e) => {
      const b = e.target.closest('[data-h]');
      if (!b) return;
      $$('.de-hitem', ul).forEach((x) => x.classList.toggle('active', x === b));
      const { version } = await api('GET', `/api/v1/history/${b.dataset.h}`);
      chosen = version;
      d.querySelector('.de-hpreview').innerHTML = `<h1>${esc(version.title || 'Untitled')}</h1><div class="rb-doc">${renderReadOnly(version.content, { lookup, fileUrl })}</div>`;
      d.querySelector('[data-restore]').disabled = false;
    });
  } catch (err) {
    d.querySelector('.de-hlist').innerHTML = `<li class="muted">${esc(err.status ? err.message : 'History needs a connection')}</li>`;
  }
  d.querySelector('[data-restore]').onclick = () => {
    if (!chosen) return;
    store.update(p.id, { title: chosen.title, content: chosen.content });
    d.close();
    if (current && current.id === p.id) { closeCurrent(); showPage(p.id); }
    toast('Restored. The version before it is in the history too.');
  };
}

// ---------- Quick find ----------
function quickFind() {
  if ($('.de-find')) return;
  const d = h(`<dialog class="de-dialog de-find" aria-label="Find a page"><div class="de-find-top">${ICONS.search}<input type="text" placeholder="Find a page, or search inside pages…" aria-label="Search"></div><div class="de-find-list" role="listbox"></div><div class="de-find-foot muted small">↑↓ to move · Enter to open · Ctrl+Enter for a new page with this title</div></dialog>`);
  document.body.append(d);
  const input = d.querySelector('input');
  const list = d.querySelector('.de-find-list');
  let items = [];
  let idx = 0;
  let full = [];
  let seq = 0;
  const draw = () => {
    const q = input.value.trim();
    const titles = q ? findPages(q, 12) : recent.map((id) => store.get(id)).filter((p) => p && !p.trashed_at).slice(0, 10).map((p) => ({ ...p, path: pathOf(p) }));
    const seen = new Set(titles.map((p) => p.id));
    items = [...titles.map((p) => ({ p })), ...full.filter((r) => !seen.has(r.id) && store.get(r.id)).map((r) => ({ p: { ...store.get(r.id), path: pathOf(store.get(r.id)) }, snippet: r.snippet }))];
    if (q) items.push({ create: q });
    idx = Math.min(idx, Math.max(0, items.length - 1));
    list.innerHTML = (q ? '' : '<div class="de-menu-head">Recent</div>') + items.map((it, i) => it.create
      ? `<button type="button" class="de-mi${i === idx ? ' active' : ''}" data-i="${i}"><span class="de-mi-icon">${ICONS.plus}</span><span class="de-mi-label">New page "${esc(it.create)}"</span></button>`
      : `<button type="button" class="de-mi${i === idx ? ' active' : ''}" data-i="${i}"><span class="de-mi-icon">${esc(iconOf(it.p))}</span><span class="de-mi-label">${esc(titleOf(it.p))}${it.snippet ? `<small class="de-snip">${esc(it.snippet).replace(/\[\[/g, '<mark>').replace(/\]\]/g, '</mark>')}</small>` : ''}</span><span class="de-mi-hint">${esc(it.p.path || '')}</span></button>`).join('');
    list.querySelector('.active')?.scrollIntoView({ block: 'nearest' });
  };
  const searchServer = debounce(async () => {
    const q = input.value.trim();
    const my = ++seq;
    if (q.length < 2) { full = []; draw(); return; }
    try { const out = await api('GET', `/api/v1/search?q=${encodeURIComponent(q)}`); if (my === seq) { full = out.results; draw(); } } catch { /* offline: titles only */ }
  }, 250);
  const pick = (i, newTab) => {
    const it = items[i];
    if (!it) return;
    d.close();
    if (it.create) newPage({ title: it.create });
    else if (newTab) window.open(`#/p/${it.p.id}`, '_blank');
    else openPage(it.p.id);
  };
  input.addEventListener('input', () => { idx = 0; draw(); searchServer(); });
  input.addEventListener('keydown', (e) => {
    if (e.key === 'ArrowDown') { e.preventDefault(); idx = Math.min(items.length - 1, idx + 1); draw(); }
    if (e.key === 'ArrowUp') { e.preventDefault(); idx = Math.max(0, idx - 1); draw(); }
    if (e.key === 'Enter') { e.preventDefault(); if ((e.ctrlKey || e.metaKey) && input.value.trim()) { d.close(); newPage({ title: input.value.trim() }); } else pick(idx, e.shiftKey); }
  });
  list.addEventListener('click', (e) => { const b = e.target.closest('button'); if (b) pick(Number(b.dataset.i)); });
  d.addEventListener('close', () => d.remove());
  d.addEventListener('click', (e) => { if (e.target === d) d.close(); });
  d.showModal();
  draw();
}

// ---------- Trash ----------
function showTrash() {
  closeCurrent();
  document.title = 'Trash · Dogear';
  const roots = [...store.pages.values()].filter((p) => p.trashed_at && p.trash_root).sort((a, b) => b.trashed_at - a.trashed_at);
  main.innerHTML = `<div class="de-pagebar"><button type="button" class="icon-btn de-menu-btn" data-act="side" aria-label="Show the sidebar">${ICONS.menu}</button><nav class="de-crumbs"><span class="de-crumb current">${ICONS.trash} Trash</span></nav></div>
    <div class="de-panel"><h1>Trash</h1><p class="muted">Pages here are deleted for good after 30 days.</p>
    <div class="de-panel-tools"><input type="search" placeholder="Filter" aria-label="Filter the trash" class="de-input">${roots.length ? '<button type="button" class="btn danger" data-act="empty">Empty the trash</button>' : ''}</div>
    <ul class="de-trash">${roots.map((p) => `<li data-id="${p.id}"><span class="de-trash-title">${esc(iconOf(p))} ${esc(titleOf(p))}</span><span class="muted small">${esc(relTime(p.trashed_at))}${p.parent_id && store.get(p.parent_id) ? ` · from ${esc(titleOf(store.get(p.parent_id)))}` : ''}</span><span class="de-trash-actions"><button type="button" class="btn small" data-restore>Restore</button><button type="button" class="btn small danger" data-kill>Delete for good</button></span></li>`).join('') || '<li class="muted">The trash is empty.</li>'}</ul></div>`;
  const filter = $('.de-panel-tools input', main);
  filter.addEventListener('input', () => { const q = filter.value.toLowerCase(); $$('.de-trash li[data-id]', main).forEach((li) => { li.hidden = !li.textContent.toLowerCase().includes(q); }); });
  main.onclick = null;
  $('.de-trash', main).addEventListener('click', async (e) => {
    const li = e.target.closest('li[data-id]');
    if (!li) return;
    const p = store.get(li.dataset.id);
    if (e.target.closest('[data-restore]')) { store.restore(p.id); toast(`Restored "${titleOf(p)}"`); showTrash(); }
    if (e.target.closest('[data-kill]') && await confirmDialog('Delete for good?', `"${titleOf(p)}" and every page inside it will be gone. This can't be undone.`, { ok: 'Delete', danger: true })) { store.destroy(p.id); showTrash(); }
  });
  const empty = $('[data-act="empty"]', main);
  if (empty) empty.addEventListener('click', async (e) => { e.stopPropagation(); if (await confirmDialog('Empty the trash?', `${roots.length} pages and everything inside them will be gone for good.`, { ok: 'Empty', danger: true })) { store.emptyTrash(); showTrash(); } });
  markActive();
}

// ---------- Settings, import, export ----------
function showSettings() {
  closeCurrent();
  document.title = 'Settings · Dogear';
  const t = store.totals;
  const lim = store.limits;
  const pct = (a, b) => (b ? Math.min(100, Math.round((a / b) * 100)) : 0);
  const mb = (n) => `${(n / 1024 / 1024).toFixed(n > 100 * 1024 * 1024 ? 0 : 1)} MB`;
  main.innerHTML = `<div class="de-pagebar"><button type="button" class="icon-btn de-menu-btn" data-act="side" aria-label="Show the sidebar">${ICONS.menu}</button><nav class="de-crumbs"><span class="de-crumb current">${ICONS.settings} Settings</span></nav></div>
    <div class="de-panel de-settings">
      <h1>Settings</h1>
      <nav class="de-tabs" role="tablist" aria-label="Settings sections">
        <button type="button" role="tab" data-pane-btn="general">General</button>
        <button type="button" role="tab" data-pane-btn="transfer">Import and export</button>
        ${IN_APP ? '' : `<button type="button" role="tab" data-pane-btn="connect">${store.isOwner ? 'Devices and API keys' : 'Devices'}</button>`}
        ${store.isOwner ? '<button type="button" role="tab" data-pane-btn="storage">Storage</button>' : ''}
      </nav>

      <div data-pane="general" role="tabpanel">
      <section class="de-card"><h2>Appearance</h2><p class="muted small">Saved on this device. Light or dark follows your device. The theme button in the apps menu (top right) can force light or dark in all your apps for a few hours.</p>
        <label class="field">Font<select data-set="font"><option value="sans">Sans serif</option><option value="serif">Serif</option><option value="mono">Monospace</option></select></label>
        <label class="de-switch"><input type="checkbox" data-set="wide"><span>Full width pages</span></label>
        <label class="de-switch"><input type="checkbox" data-set="small"><span>Smaller text</span></label></section>
      <section class="de-card"><h2>Tasks</h2>
        <label class="field">When nothing is due today, My tasks also shows<select data-undated><option value="inbox">Inbox tasks</option><option value="all">Inbox and every collection</option><option value="none">Nothing more</option></select></label>
        <p class="muted small">Only tasks without a date. Saved with your account, so it's the same on every device.</p></section>
      <section class="de-card"><h2>Offline</h2>
        <label class="de-switch"><input type="checkbox" data-set="offline"><span>Keep every page on this device, so all of them open offline</span></label>
        <p class="muted small" data-offline-status></p></section>
      <section class="de-card" data-reminders ${IN_APP || !store.isOwner ? 'hidden' : ''}><h2>Reminders</h2><p class="muted small">Tasks with a time send a notification at that time to each device where reminders are on.</p>
        <p class="small" data-push-status></p>
        <div class="de-row"><button type="button" class="btn" data-act="push-on">Turn on reminders on this device</button>
        <button type="button" class="btn" data-act="push-off" hidden>Turn off on this device</button>
        <button type="button" class="btn ghost" data-act="push-test" hidden>Send a test</button></div></section>
      <section class="de-card"><h2>Keyboard</h2><p class="muted small">Press <kbd>?</kbd> anywhere for every shortcut. The essentials: <kbd>Ctrl</kbd>+<kbd>K</kbd> find, <kbd>Alt</kbd>+<kbd>N</kbd> new page, <kbd>/</kbd> in a block for the block menu, <kbd>[[</kbd> to link a page.</p></section>
      </div>

      <div data-pane="transfer" role="tabpanel" hidden>
      <section class="de-card"><h2>Import</h2>
        <ul class="de-choices">
          <li><div><strong>Files</strong><p class="muted small">Markdown, CSV (becomes a database), a .zip of those (folders become nested pages) or a Dogear backup. They go under a new "Imported" page.</p></div>
            <button type="button" class="btn" data-act="import">${ICONS.import} Choose files…</button></li>
          <li ${store.isOwner ? '' : 'hidden'}><div><strong>Vikunja tasks</strong><p class="muted small">The zip from Vikunja's "Export your data". Importing it again updates those tasks instead of copying them.</p>
            <label class="de-switch inline small"><input type="checkbox" checked data-vk-done><span>Include finished tasks</span></label></div>
            <button type="button" class="btn" data-act="import-vikunja">${ICONS.import} Choose zip…</button>
            <input type="file" accept=".zip,.json,application/zip,application/json" data-vk-file hidden></li>
          <li ${store.isOwner ? '' : 'hidden'}><div><strong>Leash board</strong><p class="muted small">A board from Park becomes a database with a board view.</p></div>
            <button type="button" class="btn" data-act="import-leash">${ICONS.board} Pick a board…</button></li>
        </ul></section>
      <section class="de-card"><h2>Export</h2><p class="muted small">Everything as a .zip: one Markdown file per page, a CSV per database, your pictures and files, and a full backup that Import can read back.</p>
        <div class="de-row"><button type="button" class="btn" data-act="export">${ICONS.export} Export everything</button> <label class="de-switch inline"><input type="checkbox" checked data-files><span>Include pictures and files</span></label></div></section>
      </div>

      <div data-pane="connect" role="tabpanel" hidden>
      <section class="de-card" data-devices ${IN_APP ? 'hidden' : ''}><h2>iPhone and iPad</h2><p class="muted small">Link the Dogear app on a phone or tablet. Each device gets its own key, so removing one signs only that device out.</p>
        <ul class="de-devices"></ul>
        <button type="button" class="btn" data-act="link-device">${ICONS.plus} Link a device…</button></section>
      <section class="de-card" data-keys ${IN_APP || !store.isOwner ? 'hidden' : ''}><h2>API keys</h2><p class="muted small">For Shortcuts, Zapier, IFTTT, n8n or your own scripts. A key can only add, list and tick off tasks.</p>
        <ul class="de-devices de-keys"></ul>
        <button type="button" class="btn" data-act="new-key">${ICONS.plus} Make an API key…</button>
        <details class="small de-api-more"><summary>How to use a key</summary><p class="muted">Address <code>${esc(location.origin)}/api/ext/v1</code>, header <code>Authorization: Bearer dgk_…</code></p><pre class="de-api-help">GET  /tasks?view=today      today and overdue
GET  /tasks?view=upcoming   the next 7 days
     (also view=overdue, inbox, open; &amp;project=Home; &amp;tz=Australia/Melbourne)
POST /tasks                 {"text": "Buy milk tomorrow 5pm #Home @shops p1"}
     or {"title": "…", "due": "2026-12-24", "time": "09:00", "project": "Home"}
POST /tasks/ID/complete     tick off (a repeating task moves on)
POST /tasks/ID/reopen
GET  /projects</pre></details></section>
      </div>

      <div data-pane="storage" role="tabpanel" hidden>
      <section class="de-card"><h2>Storage</h2>${t && lim ? `
        <div class="de-meter"><span>Pages</span><meter min="0" max="100" low="70" high="90" value="${pct(t.pages, lim.pages)}"></meter><span>${t.pages.toLocaleString()} of ${lim.pages.toLocaleString()}</span></div>
        <div class="de-meter"><span>Text</span><meter min="0" max="100" low="70" high="90" value="${pct(t.bytes, lim.totalBytes)}"></meter><span>${mb(t.bytes)} of ${mb(lim.totalBytes)}</span></div>
        <div class="de-meter"><span>Files</span><meter min="0" max="100" low="70" high="90" value="${pct(t.file_bytes, lim.totalFileBytes)}"></meter><span>${mb(t.file_bytes)} of ${(lim.totalFileBytes / 1024 ** 3).toFixed(0)} GB · ${t.files} files</span></div>` : '<p class="muted">Connect to see storage.</p>'}</section>
      <section class="de-card"><h2>Sync</h2><p class="muted small">Waiting to sync: ${store.pendingCount()} change(s). Last synced ${store.lastSync ? relTime(store.lastSync) : 'not yet'}.</p></section>
      </div>
    </div>`;
  $('[data-set="font"]', main).value = settings.font;
  const und = $('[data-undated]', main);
  und.value = tasks.goals().undated || 'inbox';
  und.onchange = () => { tasks.setGoals({ undated: und.value }); toast('Saved'); };
  $('[data-set="wide"]', main).checked = settings.wide;
  $('[data-set="small"]', main).checked = settings.small;
  $('[data-set="offline"]', main).checked = !!settings.offline;
  showOfflineStatus();
  // Tabs: the last one used opens again.
  const tabBtns = [...main.querySelectorAll('[data-pane-btn]')];
  const pick = (name) => {
    if (!tabBtns.some((b) => b.dataset.paneBtn === name)) name = 'general';
    main.querySelectorAll('[data-pane]').forEach((p) => { p.hidden = p.dataset.pane !== name; });
    tabBtns.forEach((b) => { b.setAttribute('aria-selected', String(b.dataset.paneBtn === name)); b.tabIndex = b.dataset.paneBtn === name ? 0 : -1; });
    sessionStorage.setItem('dogear:settings-tab', name);
  };
  const tabs = $('.de-tabs', main);
  tabs.addEventListener('click', (e) => { const b = e.target.closest('[data-pane-btn]'); if (b) pick(b.dataset.paneBtn); });
  tabs.addEventListener('keydown', (e) => {
    if (e.key !== 'ArrowRight' && e.key !== 'ArrowLeft') return;
    const i = tabBtns.indexOf(document.activeElement);
    const next = tabBtns[(i + (e.key === 'ArrowRight' ? 1 : tabBtns.length - 1)) % tabBtns.length];
    pick(next.dataset.paneBtn); next.focus();
  });
  pick(sessionStorage.getItem('dogear:settings-tab') || 'general');
  $('.de-panel', main).addEventListener('change', (e) => {
    const k = e.target.dataset.set;
    if (!k) return;
    settings[k] = e.target.type === 'checkbox' ? e.target.checked : e.target.value;
    saveSettings();
  });
  $('[data-act="import"]', main).addEventListener('click', () => {
    const input = h('<input type="file" multiple accept=".md,.markdown,.txt,.csv,.zip,.json" hidden>');
    document.body.append(input);
    input.addEventListener('change', async () => {
      const files = [...input.files];
      input.remove();
      if (!files.length) return;
      toast('Importing…', { ms: 60000 });
      try {
        const out = await importFiles(files, { newPage, fileUpload: uploadFile, findByTitle: (t) => findPages(t, 1).find((p) => titleOf(p).toLowerCase() === t.toLowerCase())?.id });
        toast(`Imported ${out.pages} page(s)`);
        if (out.root) openPage(out.root);
      } catch (err) { toast(`Import failed: ${err.message}`); }
    });
    input.click();
  });
  $('[data-act="import-leash"]', main).addEventListener('click', (e) => importLeash(e.target.closest('button')));
  const vkFile = $('[data-vk-file]', main);
  $('[data-act="import-vikunja"]', main).addEventListener('click', () => vkFile.click());
  vkFile.addEventListener('change', () => { if (vkFile.files[0]) importVikunja(vkFile.files[0], $('[data-vk-done]', main).checked); vkFile.value = ''; });
  $('[data-act="export"]', main).addEventListener('click', async (e) => {
    const b = e.target.closest('button');
    b.disabled = true;
    try { await exportAll({ lookup, files: $('[data-files]', main).checked, onProgress: (t2) => toast(t2, { ms: 60000 }) }); toast('Export ready'); }
    catch (err) { toast(`Export failed: ${err.message}`); }
    b.disabled = false;
  });
  if (!IN_APP) { loadDevices(); if (store.isOwner) { loadKeys(); setupReminders(); } }
  markActive();
}

// ---------- Home ----------
function showHome() {
  // In the iPhone app the task list is home; the app itself picks any other first screen.
  if (IN_APP) { go('/tasks'); return; }
  const last = localStorage.getItem('dogear:last');
  const lastPage = last && store.get(last);
  if (lastPage && !lastPage.trashed_at && store.spaceOf(lastPage) === store.space) { go(`/p/${last}`); return; }
  const first = store.children(null).find((p) => !p.template);
  if (first) { go(`/p/${first.id}`); return; }
  closeCurrent();
  document.title = 'Dogear';
  const sp = store.spaceInfo(store.space);
  if (sp && sp.kind !== 'personal') {
    main.innerHTML = `<div class="de-pagebar"><button type="button" class="icon-btn de-menu-btn" data-act="side" aria-label="Show the sidebar">${ICONS.menu}</button></div>
      <div class="de-panel de-welcome"><div class="de-welcome-icon" aria-hidden="true">${esc(sp.icon || '👥')}</div><h1>${esc(sp.name)}</h1>
      <p class="muted">A shared space. Pages and task projects you add here stay in this space, apart from your private pages. To bring a page in, open it and choose Move to space.</p>
      <p><button type="button" class="btn primary" data-blank>New page</button></p></div>`;
    $('[data-blank]', main).onclick = () => newPage();
    return;
  }
  main.innerHTML = `<div class="de-pagebar"><button type="button" class="icon-btn de-menu-btn" data-act="side" aria-label="Show the sidebar">${ICONS.menu}</button></div>
    <div class="de-panel de-welcome"><img src="/icons/icon.v3.svg" alt="" width="72" height="72"><h1>Welcome to Dogear</h1>
    <p class="muted">Your notes, in pages inside pages. Write with blocks, keep lists in databases, and find anything with <kbd>Ctrl</kbd>+<kbd>K</kbd>.</p>
    <p><button type="button" class="btn primary" data-start>Start with a few example pages</button> <button type="button" class="btn" data-blank>Blank page</button></p></div>`;
  $('[data-start]', main).onclick = () => {
    const home = newPage({ title: 'Getting started', icon: '🐾', content: starterBlocks(STARTERS.find((s) => s.id === 'welcome')), open: false });
    useStarter(STARTERS.find((s) => s.id === 'tasks'), home.id);
    useStarter(STARTERS.find((s) => s.id === 'journal'), home.id);
    openPage(home.id);
  };
  $('[data-blank]', main).onclick = () => newPage();
}

// ---------- Tasks ----------
let closeTasks = null;
function showTasks(hash) {
  closeCurrent();
  const m = /^\/tasks(?:\/(today|upcoming|inbox|p|l|f|filters|done|progress|archived))?(?:\/(.+))?$/.exec(hash) || [];
  const view = m[1] || 'main';
  const param = m[2] ? decodeURIComponent(m[2]) : null;
  if (view === 'p' && param && !tasks.projects.get(param) && tasks.projects.size) { location.hash = '#/tasks/inbox'; return; }
  main.innerHTML = `<div class="de-pagebar tk-pagebar"><button type="button" class="icon-btn de-menu-btn" data-act="side" aria-label="Show the sidebar">${ICONS.menu}</button><nav class="de-crumbs"><a class="de-crumb" href="#/tasks">✅ Tasks</a></nav></div><div class="tk-host"></div>`;
  closeTasks = mountTasks($('.tk-host', main), view, param);
  markActive();
}
tasks.addEventListener('change', () => { renderSideSoon(); });

// ---------- Home, Feeds and Shopping (owner only; src/hub.js) ----------
function showHub(hash) {
  closeCurrent();
  if (!store.isOwner) { location.hash = '#/tasks'; return; }
  const m = /^\/(home|feeds|shop)(?:\/(.*))?$/.exec(hash) || [];
  main.innerHTML = '<div class="hb-host"></div>';
  const host = $('.hb-host', main);
  closeTasks = m[1] === 'home' ? mountHome(host, { tasksCard: homeTasks, alertsCard }) : m[1] === 'feeds' ? mountFeeds(host, m[2] || '') : mountShop(host, m[2] || '');
  markActive();
}

// ---------- Bookshelf (owner only; src/books.js) ----------
function showBooks() {
  closeCurrent();
  if (!store.isOwner) { location.hash = '#/tasks'; return; }
  main.innerHTML = '<div class="hb-host"></div>';
  closeTasks = mountBooks($('.hb-host', main));
  document.title = 'Bookshelf · Dogear';
  markActive();
}

// ---------- Alerts (Howl; src/alerts.js proxies to the howl Worker) ----------
// The owner always has Alerts. Someone else has them once Adrian adds them to Howl's People
// (howlKnown turns true when Howl answers for them).
let howlKnown = false;
const howlRequest = (method, path, body) => api(method, `/api/v1/alerts${path}`, body);
function showAlerts(hash) {
  closeCurrent();
  const m = /^\/alerts(?:\/(send|apps|devices|settings))?/.exec(hash) || [];
  // iPhone Alerts tab: just the alerts (Adrian, 18 Dec): no page bar, no Send/Apps/Devices/Settings tabs.
  main.innerHTML = IN_APP ? '<header class="tk-head hw-head"><h1>🔔 Alerts</h1></header><div class="hw-host hw-only"></div>'
    : `<div class="de-pagebar hb-pagebar"><button type="button" class="icon-btn de-menu-btn" data-act="side" aria-label="Show the sidebar">${ICONS.menu}</button><nav class="de-crumbs"><span class="de-crumb">🔔 Alerts</span></nav></div><div class="hw-host"></div>`;
  const view = mountAlerts($('.hw-host', main), {
    request: howlRequest,
    image: (att) => `/api/v1/alerts/i/${att}`,
    logo: (name) => `/api/v1/alerts/logo/${name}`,
    sound: () => null,
    tab: IN_APP ? 'alerts' : m[1] || 'alerts',
    deviceName: IN_APP ? 'iPhone' : 'Dogear',
    confirm: (text) => confirmDialog('Howl', text, { ok: 'OK' }),
    prompt: (text, value) => promptDialog(text, { value }),
    onTab: (t) => history.replaceState(null, '', t === 'alerts' ? '#/alerts' : `#/alerts/${t}`),
    onUnread: (n) => setAlertBadge(n),
  });
  const unswipe = swipeToDelete($('.hw-host', main));
  closeTasks = () => { unswipe(); view.close(); };
  markActive();
}
// Swipe an alert left or right to remove it (Adrian, 18 Dec). Uses the alert's own Delete button, so
// alerts.js (Howl's copy) stays untouched; people without delete rights get no swipe.
function swipeToDelete(host) {
  let card = null; let x0 = 0; let y0 = 0; let dx = 0; let dir = null;
  const reset = (c) => { c.style.transition = 'transform .18s ease, opacity .18s ease'; c.style.transform = ''; c.style.opacity = ''; };
  const start = (e) => {
    const t = e.touches[0];
    const c = e.target.closest('.hw-alert');
    if (!c || !c.querySelector('[data-act="del"]') || e.target.closest('a, button, input, textarea') || t.clientX < 24 || t.clientX > window.innerWidth - 16) { card = null; return; }
    card = c; x0 = t.clientX; y0 = t.clientY; dx = 0; dir = null; card.style.transition = 'none';
  };
  const move = (e) => {
    if (!card) return;
    const t = e.touches[0]; const mx = t.clientX - x0; const my = t.clientY - y0;
    if (!dir) { if (Math.abs(mx) < 8 && Math.abs(my) < 8) return; dir = Math.abs(mx) > Math.abs(my) ? 'x' : 'y'; }
    if (dir !== 'x') { card = null; return; }
    e.preventDefault();
    dx = mx;
    card.style.transform = `translateX(${dx}px)`; card.style.opacity = String(Math.max(0.3, 1 - Math.abs(dx) / (card.offsetWidth || 300)));
  };
  const end = () => {
    if (!card) return;
    const c = card; card = null;
    if (dir === 'x' && Math.abs(dx) > Math.min(120, (c.offsetWidth || 300) * 0.35)) {
      c.style.transition = 'transform .16s ease-out, opacity .16s ease-out'; c.style.transform = `translateX(${dx < 0 ? '-' : ''}110%)`; c.style.opacity = '0';
      setTimeout(() => { const del = c.querySelector('[data-act="del"]'); if (del) del.click(); setTimeout(() => { if (c.isConnected) reset(c); }, 1500); }, 160);
    } else reset(c);
  };
  host.addEventListener('touchstart', start, { passive: true });
  host.addEventListener('touchmove', move, { passive: false });
  host.addEventListener('touchend', end);
  host.addEventListener('touchcancel', end);
  return () => {
    host.removeEventListener('touchstart', start); host.removeEventListener('touchmove', move);
    host.removeEventListener('touchend', end); host.removeEventListener('touchcancel', end);
  };
}
let badgeAt = 0;
function refreshAlertBadge() {
  if (Date.now() - badgeAt < 120000) return;
  badgeAt = Date.now();
  howlRequest('GET', '/pending').then((r) => {
    const n = r.unread || 0;
    if (!store.isOwner && !howlKnown) { howlKnown = true; renderSideSoon(); setTimeout(() => setAlertBadge(n), 250); }
    setAlertBadge(n);
  }).catch(() => {});
}
function setAlertBadge(n) {
  $$('[data-nav="alerts"] .hw-badge', side).forEach((b) => { b.textContent = n > 99 ? '99+' : String(n); b.hidden = !n; });
}

// The Home tab's Alerts card: emergencies waiting for an answer, then the latest few.
function alertsCard(host) {
  host.innerHTML = '<p class="muted small">Loading…</p>';
  howlRequest('GET', '/messages?limit=4').then((r) => {
    const list = r.messages || [];
    if (!list.length) { host.innerHTML = '<p class="muted small">No alerts yet.</p>'; return; }
    host.innerHTML = `<ul class="hb-list hw-home">${list.map((x) => {
      const pending = x.priority === 2 && !x.acked_at && !x.cancelled && x.expire_at > Date.now();
      const text = x.html ? sanitizeHtml(x.message) : esc(x.message);
      return `<li class="${pending ? 'hw-home-pending' : ''}${x.priority === 1 ? ' hw-home-high' : ''}"><a href="#/alerts"><span class="hw-home-t"><b>${esc(x.title || (x.app && x.app.name) || 'Howl')}</b> <small class="muted">${relTime(x.ts)}</small></span><span class="hw-home-m small">${text}</span></a>${pending ? `<button type="button" class="btn small primary" data-howl-ack="${x.id}">Acknowledge</button>` : ''}</li>`;
    }).join('')}</ul>`;
  }).catch((err) => { host.innerHTML = `<p class="muted small">${esc(err && err.code === 'not_set_up' ? 'Howl is not connected yet.' : 'Alerts can\'t be shown right now.')}</p>`; });
  host.onclick = async (e) => {
    const b = e.target.closest('[data-howl-ack]');
    if (!b) return;
    b.disabled = true;
    try { await howlRequest('POST', `/messages/${b.dataset.howlAck}/ack`, { device: IN_APP ? 'iPhone' : 'Dogear' }); toast('Acknowledged'); alertsCard(host); } catch (err) { b.disabled = false; toast(err.message || 'Could not acknowledge'); }
  };
}
function hubNav() {
  if (!store.isOwner) {
    return howlKnown ? `<section class="de-sec"><ul class="de-side-links de-hub-nav">
      <li><a href="#/alerts" data-nav="alerts"><span class="hb-nav-ic">${HUB_ICONS.bell}</span><span>Alerts</span><span class="hw-badge" hidden></span></a></li>
    </ul></section>` : '';
  }
  return `<section class="de-sec"><ul class="de-side-links de-hub-nav">
      <li><a href="#/home" data-nav="home">${ICONS.home}<span>Home</span></a></li>
      <li><a href="#/feeds" data-nav="feeds"><span class="hb-nav-ic">${HUB_ICONS.feeds}</span><span>Feeds</span></a></li>
      <li><a href="#/shop" data-nav="shop"><span class="hb-nav-ic">${HUB_ICONS.cart}</span><span>Shopping</span></a></li>
      <li><a href="#/books" data-nav="books"><span class="hb-nav-ic" aria-hidden="true">📚</span><span>Bookshelf</span></a></li>
      <li><a href="#/alerts" data-nav="alerts"><span class="hb-nav-ic">${HUB_ICONS.bell}</span><span>Alerts</span><span class="hw-badge" hidden></span></a></li>
    </ul></section>`;
}
let sideT = 0;
function renderSideSoon() { clearTimeout(sideT); sideT = setTimeout(renderSide, 100); }

// ---------- Routing ----------
function route() {
  const hash = location.hash.replace(/^#/, '') || '/';
  closeMenus();
  const m = /^\/p\/([A-Za-z0-9_-]+)/.exec(hash);
  if (m) showPage(m[1]);
  else if (hash === '/tasks' || hash.startsWith('/tasks/')) showTasks(hash);
  else if (/^\/(home|feeds|shop)(\/|$)/.test(hash)) showHub(hash);
  else if (/^\/alerts(\/|$)/.test(hash)) showAlerts(hash);
  else if (hash === '/books') showBooks();
  else if (hash === '/trash') showTrash();
  else if (hash === '/settings') showSettings();
  else if (hash === '/new') { history.replaceState(null, '', '#/'); newPage(); return; }
  else if (hash === '/find') { history.replaceState(null, '', '#/'); showHome(); quickFind(); }
  else showHome();
  markActive();
  refreshAlertBadge();
  if (window.matchMedia('(max-width: 800px)').matches) closeSide();
  noteRoute();
  placeHome(hash);
}
window.addEventListener('hashchange', route);

// iPhone app (owner): one Home circle at the top right of My tasks, Alerts and Shopping, the same
// size and spot as the one in Feeds' header (Adrian, 18 Dec: "consistent across the app").
// Only app builds that set data-home-inline drop the floating native button.
function placeHome(hash) {
  if (document.documentElement.dataset.homeInline !== '1') return;
  let b = document.getElementById('de-home');
  if (!b) {
    b = h('<button type="button" id="de-home" class="de-home" aria-label="Home"><svg viewBox="0 0 24 24"><path d="M4 11.5 12 5l8 6.5M6.5 10v9h11v-9"/></svg></button>');
    b.addEventListener('click', () => { try { window.webkit.messageHandlers.dogear.postMessage({ type: 'home' }); } catch { location.hash = '#/home'; } });
    document.body.append(b);
  }
  b.hidden = !/^\/(tasks|alerts|shop)(\/|$)/.test(hash);
}

// Swipe back (swipeback.js). On the website, with nowhere to go back to, it goes up a level:
// a page to its parent page (or Home), a task list to My tasks, an Alerts tab to Alerts.
function parentRoute(hash) {
  const h = hash.replace(/^#/, '');
  const m = /^\/p\/([A-Za-z0-9_-]+)/.exec(h);
  if (m) { const p = store.get(m[1]); return p && p.parent_id && store.get(p.parent_id) ? `#/p/${p.parent_id}` : '#/'; }
  if (h.startsWith('/tasks/')) return '#/tasks';
  if (h.startsWith('/alerts/')) return '#/alerts';
  if (h === '/trash' || h === '/settings') return '#/';
  return null;
}
initSwipeBack({ parent: parentRoute });

function openSide() { app.classList.add('side-open'); $('#scrim').hidden = false; }
function closeSide() { app.classList.remove('side-open'); $('#scrim').hidden = true; }
$('#scrim').addEventListener('click', closeSide);

// ---------- Store events ----------
store.addEventListener('tree', (e) => {
  renderSide();
  if (!current) { if (location.hash === '#/trash') showTrash(); else if (location.hash === '#/settings' && store.totals && !$('.de-meter', main)) showSettings(); return; }
  const p = store.get(current.id);
  if (!p) { if (store.lastSync) main.innerHTML = '<div class="de-empty-state"><h1>This page was deleted</h1><p><a class="btn" href="#/">Go home</a></p></div>'; return; }
  renderCrumbs(p);
  renderHead(p);
  const title = $('.de-title', main);
  if (title && document.activeElement !== title && title.textContent !== (p.title || '')) title.textContent = p.title || '';
  if (isRow(p)) renderRowProps($('.de-props', main), p);
  if (current.editor) { current.editor.refreshLinks(); renderInside(p); }
  if (e.detail && e.detail.changed && e.detail.changed.includes(current.id) && !current.editor && p.kind !== 'db') { /* content arrives on reload */ }
  // Edited on another device while open here: reload if nothing is waiting from this one.
  const c = store.contents.get(current.id);
  if (current.editor && !c && !store.outbox.some((o) => o.id === current.id)) { const id = current.id; closeCurrent(); showPage(id); }
});
store.addEventListener('reload', (e) => { if (current && current.id === e.detail.id) { const id = current.id; closeCurrent(); showPage(id); } });
store.addEventListener('conflict', (e) => {
  if (!current || current.id !== e.detail.id) { toast(`"${titleOf(store.get(e.detail.id))}" was changed on another device. Your edit was kept there as history.`); return; }
  current.conflict = e.detail.page;
  const el = $('#conflict');
  el.hidden = false;
  el.innerHTML = `<span>This page was changed on another device while you were editing.</span><button type="button" class="btn small" data-act="conflict-theirs">Show theirs</button><button type="button" class="btn small primary" data-act="conflict-mine">Keep mine</button>`;
});
store.addEventListener('signin', (e) => showSignin(e.detail));
store.addEventListener('problem', (e) => { if (e.detail && e.detail.error) toast(e.detail.error, { ms: 6000 }); });
store.addEventListener('status', () => {
  const n = store.pendingCount();
  const text = !store.online ? (n ? `Offline · ${n} to sync` : 'Offline') : store.flushing ? 'Saving…' : n ? `${n} to sync` : store.lastError ? 'Not saved yet' : 'Saved';
  status.textContent = text;
  status.dataset.state = !store.online ? 'offline' : n ? 'pending' : 'ok';
  setSaving(text === 'Saved' ? '' : text);
});

function showSignin(detail) {
  const el = $('#signin');
  if (!el) return;
  const code = detail && detail.code;
  el.hidden = false;
  el.querySelector('p').textContent = code === 'not_set_up' ? 'Dogear is not set up yet: the Worker is missing its Access settings (see the README).'
    : code === 'token_rejected' ? `Cloudflare Access signed you in, but Dogear refused the token. ${detail.error || ''}`
      : 'Your sign-in ran out. Sign in again to keep syncing. Edits made meanwhile are kept on this device.';
}
$('#signin')?.querySelector('button')?.addEventListener('click', () => location.reload());

// ---------- Keys ----------
document.addEventListener('keydown', (e) => {
  const mod = e.ctrlKey || e.metaKey;
  if (mod && (e.key.toLowerCase() === 'k' || e.key.toLowerCase() === 'p') && !e.target.closest?.('.blk-text, .blk-cell')) { e.preventDefault(); quickFind(); return; }
  if (mod && e.key.toLowerCase() === 'p') { e.preventDefault(); quickFind(); return; }
  if (e.altKey && !mod && e.code === 'KeyT') { e.preventDefault(); quickAddDialog(); return; }
  if (e.altKey && !mod && e.code === 'KeyN') { e.preventDefault(); newPage({ parent: e.shiftKey && current ? current.id : null }); return; }
  if (mod && e.shiftKey && e.key.toLowerCase() === 'l') { e.preventDefault(); document.querySelector('.mini-theme')?.click(); return; }
  if (mod && e.key === '\\') { e.preventDefault(); app.classList.toggle('side-hidden'); return; }
  if (e.key === 'Escape' && app.classList.contains('side-open')) closeSide();
});

// ---------- Start ----------
configureDb({ openPage });
const firstPaint = (async () => {
  await store.init();
  renderSide();
  route();
  await store.sync();
  store.flush();
  if (!current && location.hash.replace(/^#/, '') === '' && !$('.de-welcome')) route();
  if ($('.de-welcome') && store.children(null).length) route();
})();
firstPaint.catch((err) => { console.error(err); toast('Dogear could not start. Reload the page.'); });

// Share sheet (phones): a shared link or text lands in an Inbox page.
(() => {
  const q = new URLSearchParams(location.search);
  const text = [q.get('share_title'), q.get('share_text'), q.get('share_url')].filter(Boolean).join('\n');
  if (!text) return;
  history.replaceState(null, '', '/');
  firstPaint.then(async () => {
    let inbox = [...store.pages.values()].find((p) => !p.trashed_at && p.title === 'Inbox' && !p.parent_id);
    if (!inbox) inbox = newPage({ title: 'Inbox', icon: '📥', open: false });
    let entry = { content: [] };
    try { entry = await store.content(inbox.id); } catch { /* new or offline */ }
    const url = q.get('share_url') || (text.match(/https?:\/\/\S+/) || [])[0];
    const label = esc(q.get('share_title') || url || text.slice(0, 120));
    const block = { id: newId().slice(0, 10), type: 'todo', checked: false, indent: 0, text: url ? `<a href="${esc(url)}">${label}</a>` : esc(text) };
    store.update(inbox.id, { content: [...entry.content, block] });
    store.contents.delete(inbox.id);
    toast('Added to Inbox');
    openPage(inbox.id);
  });
})();


export { newPage, plain };
