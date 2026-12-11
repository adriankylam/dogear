// Small UI pieces shared by the app: menus, toasts, dialogs, the emoji picker.
import { esc } from '/share/render.js';

export const $ = (sel, root = document) => root.querySelector(sel);
export const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];
export function h(html) {
  const t = document.createElement('template');
  t.innerHTML = html.trim();
  return t.content.firstElementChild;
}

export const ICONS = {
  page: '<svg viewBox="0 0 24 24"><path d="M6 3.5h8l4 4v13H6z"/><path d="M14 3.5v4h4"/></svg>',
  db: '<svg viewBox="0 0 24 24"><rect x="3.5" y="4.5" width="17" height="15" rx="2"/><path d="M3.5 9.5h17M9.5 9.5v10"/></svg>',
  plus: '<svg viewBox="0 0 24 24"><path d="M12 5v14M5 12h14"/></svg>',
  dots: '<svg viewBox="0 0 24 24"><circle cx="5.5" cy="12" r="1.3"/><circle cx="12" cy="12" r="1.3"/><circle cx="18.5" cy="12" r="1.3"/></svg>',
  grip: '<svg viewBox="0 0 24 24"><circle cx="9" cy="6" r="1.2"/><circle cx="15" cy="6" r="1.2"/><circle cx="9" cy="12" r="1.2"/><circle cx="15" cy="12" r="1.2"/><circle cx="9" cy="18" r="1.2"/><circle cx="15" cy="18" r="1.2"/></svg>',
  chevron: '<svg viewBox="0 0 24 24"><path d="m9 6 6 6-6 6"/></svg>',
  search: '<svg viewBox="0 0 24 24"><circle cx="11" cy="11" r="6.5"/><path d="m16 16 4.5 4.5"/></svg>',
  star: '<svg viewBox="0 0 24 24"><path d="m12 3.5 2.6 5.4 5.9.8-4.3 4.1 1 5.9-5.2-2.8-5.2 2.8 1-5.9-4.3-4.1 5.9-.8z"/></svg>',
  trash: '<svg viewBox="0 0 24 24"><path d="M4.5 7h15M9.5 7V4.5h5V7M6.5 7l1 13h9l1-13"/></svg>',
  share: '<svg viewBox="0 0 24 24"><circle cx="18" cy="5.5" r="2.5"/><circle cx="6" cy="12" r="2.5"/><circle cx="18" cy="18.5" r="2.5"/><path d="m8.3 10.8 7.4-4M8.3 13.2l7.4 4"/></svg>',
  clock: '<svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="8.5"/><path d="M12 7.5V12l3 2"/></svg>',
  menu: '<svg viewBox="0 0 24 24"><path d="M4 7h16M4 12h16M4 17h16"/></svg>',
  close: '<svg viewBox="0 0 24 24"><path d="m6 6 12 12M18 6 6 18"/></svg>',
  template: '<svg viewBox="0 0 24 24"><rect x="4" y="4" width="16" height="16" rx="2"/><path d="M4 9h16M9 9v11"/></svg>',
  import: '<svg viewBox="0 0 24 24"><path d="M12 4v11M7.5 10.5 12 15l4.5-4.5M5 19.5h14"/></svg>',
  export: '<svg viewBox="0 0 24 24"><path d="M12 15V4M7.5 8.5 12 4l4.5 4.5M5 19.5h14"/></svg>',
  settings: '<svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="3"/><path d="M12 3v2.5M12 18.5V21M3 12h2.5M18.5 12H21M5.6 5.6l1.8 1.8M16.6 16.6l1.8 1.8M5.6 18.4l1.8-1.8M16.6 7.4l1.8-1.8"/></svg>',
  home: '<svg viewBox="0 0 24 24"><path d="M4 11 12 4l8 7M6.5 9.5V20h11V9.5"/></svg>',
  filter: '<svg viewBox="0 0 24 24"><path d="M4 6h16l-6 7v5l-4 2v-7z"/></svg>',
  sort: '<svg viewBox="0 0 24 24"><path d="M8 5v14M4.5 15.5 8 19l3.5-3.5M16 19V5M12.5 8.5 16 5l3.5 3.5"/></svg>',
  open: '<svg viewBox="0 0 24 24"><path d="M14 4.5h5.5V10M19.5 4.5 11 13M17 14v5.5H4.5V7H10"/></svg>',
  back: '<svg viewBox="0 0 24 24"><path d="M15 5 8 12l7 7"/></svg>',
  check: '<svg viewBox="0 0 24 24"><path d="m5 12.5 4.5 4.5L19 7.5"/></svg>',
  copy: '<svg viewBox="0 0 24 24"><rect x="8.5" y="8.5" width="11" height="11" rx="2"/><path d="M15.5 8.5v-3a1 1 0 0 0-1-1h-9a1 1 0 0 0-1 1v9a1 1 0 0 0 1 1h3"/></svg>',
  upload: '<svg viewBox="0 0 24 24"><path d="M12 15V4M7.5 8.5 12 4l4.5 4.5M5 15v4.5h14V15"/></svg>',
  calendar: '<svg viewBox="0 0 24 24"><rect x="4" y="5.5" width="16" height="14" rx="2"/><path d="M4 10h16M8.5 3.5v4M15.5 3.5v4"/></svg>',
  board: '<svg viewBox="0 0 24 24"><rect x="3.5" y="4.5" width="5" height="15" rx="1.5"/><rect x="10" y="4.5" width="5" height="10" rx="1.5"/><rect x="16.5" y="4.5" width="4" height="12" rx="1.5"/></svg>',
  list: '<svg viewBox="0 0 24 24"><path d="M9 6.5h11M9 12h11M9 17.5h11"/><circle cx="4.8" cy="6.5" r="1"/><circle cx="4.8" cy="12" r="1"/><circle cx="4.8" cy="17.5" r="1"/></svg>',
  gallery: '<svg viewBox="0 0 24 24"><rect x="3.5" y="4.5" width="7.5" height="7" rx="1.5"/><rect x="13" y="4.5" width="7.5" height="7" rx="1.5"/><rect x="3.5" y="13.5" width="7.5" height="6" rx="1.5"/><rect x="13" y="13.5" width="7.5" height="6" rx="1.5"/></svg>',
  history: '<svg viewBox="0 0 24 24"><path d="M4.5 12a7.5 7.5 0 1 0 2.2-5.3L4.5 9"/><path d="M4.5 4.5V9H9M12 8v4l3 2"/></svg>',
  link: '<svg viewBox="0 0 24 24"><path d="M10 14a4 4 0 0 0 5.7 0l3-3a4 4 0 0 0-5.7-5.7l-1 1"/><path d="M14 10a4 4 0 0 0-5.7 0l-3 3a4 4 0 0 0 5.7 5.7l1-1"/></svg>',
};

// ---------- Toasts ----------
let toastEl = null;
let toastT = null;
export function toast(text, { action, onAction, ms = 4000 } = {}) {
  if (!toastEl) { toastEl = h('<div class="de-toast" role="status" aria-live="polite"></div>'); document.body.append(toastEl); }
  toastEl.innerHTML = `<span>${esc(text)}</span>${action ? `<button type="button">${esc(action)}</button>` : ''}`;
  toastEl.hidden = false;
  toastEl.classList.add('show');
  if (action) toastEl.querySelector('button').onclick = () => { hide(); onAction && onAction(); };
  clearTimeout(toastT);
  const hide = () => { toastEl.classList.remove('show'); };
  toastT = setTimeout(hide, ms);
}

// ---------- Popover menus ----------
// items: [{ label, icon, hint, kbd, danger, checked, onClick, submenu: () => items }, '-' (separator), { heading }]
let openPop = null;
export function closeMenus() {
  if (openPop) { const p = openPop; openPop = null; p.close(); }
}

export function popover(anchor, content, { align = 'start', onClose, className = '', focus = true, offset = 4 } = {}) {
  closeMenus();
  const el = h(`<div class="de-pop ${className}" role="dialog"></div>`);
  if (typeof content === 'string') el.innerHTML = content; else el.append(content);
  document.body.append(el);
  place(el, anchor, align, offset);
  const prevFocus = document.activeElement;
  const onDown = (e) => { if (!el.contains(e.target) && !(anchor instanceof Element && anchor.contains(e.target))) closeMenus(); };
  const onKey = (e) => { if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); closeMenus(); if (prevFocus && prevFocus.focus) prevFocus.focus({ preventScroll: true }); } };
  setTimeout(() => document.addEventListener('pointerdown', onDown, true), 0);
  document.addEventListener('keydown', onKey, true);
  const pop = {
    el,
    close() {
      document.removeEventListener('pointerdown', onDown, true);
      document.removeEventListener('keydown', onKey, true);
      el.remove();
      if (onClose) onClose();
    },
  };
  openPop = pop;
  if (focus) {
    const f = el.querySelector('input, select, textarea, button, [tabindex]');
    if (f) setTimeout(() => f.focus({ preventScroll: true }), 0);
  }
  return pop;
}

export function place(el, anchor, align = 'start', offset = 4) {
  const r = anchor instanceof Element ? anchor.getBoundingClientRect() : anchor; // DOMRect-like
  el.style.position = 'fixed';
  el.style.visibility = 'hidden';
  el.style.left = '0px'; el.style.top = '0px';
  const w = el.offsetWidth; const hgt = el.offsetHeight;
  const vw = window.innerWidth; const vh = window.visualViewport ? window.visualViewport.height : window.innerHeight;
  let left = align === 'end' ? r.right - w : align === 'center' ? r.left + r.width / 2 - w / 2 : r.left;
  let top = r.bottom + offset;
  if (top + hgt > vh - 8 && r.top - hgt - offset > 8) top = r.top - hgt - offset;
  if (top + hgt > vh - 8) top = Math.max(8, vh - hgt - 8);
  left = Math.max(8, Math.min(left, vw - w - 8));
  el.style.left = `${Math.round(left)}px`;
  el.style.top = `${Math.round(top)}px`;
  el.style.visibility = '';
}

export function menu(anchor, items, opts = {}) {
  const list = h('<div class="de-menu" role="menu"></div>');
  const buttons = [];
  for (const it of items) {
    if (!it) continue;
    if (it === '-') { list.append(h('<div class="de-sep" role="separator"></div>')); continue; }
    if (it.heading) { list.append(h(`<div class="de-menu-head">${esc(it.heading)}</div>`)); continue; }
    const b = h(`<button type="button" role="menuitem" class="de-mi${it.danger ? ' danger' : ''}${it.checked ? ' checked' : ''}">
      <span class="de-mi-icon">${it.icon || ''}</span><span class="de-mi-label">${esc(it.label)}</span>
      ${it.hint ? `<span class="de-mi-hint">${esc(it.hint)}</span>` : ''}${it.kbd ? `<kbd>${esc(it.kbd)}</kbd>` : ''}
      ${it.submenu ? `<span class="de-mi-more">${ICONS.chevron}</span>` : ''}${it.checked ? `<span class="de-mi-check">${ICONS.check}</span>` : ''}</button>`);
    b.addEventListener('click', (e) => {
      e.preventDefault();
      if (it.submenu) { menu(b.getBoundingClientRect(), it.submenu(), { ...opts, align: 'start' }); return; }
      closeMenus();
      it.onClick && it.onClick();
    });
    list.append(b);
    buttons.push(b);
  }
  list.addEventListener('keydown', (e) => {
    const i = buttons.indexOf(document.activeElement);
    if (e.key === 'ArrowDown') { e.preventDefault(); buttons[(i + 1) % buttons.length].focus(); }
    if (e.key === 'ArrowUp') { e.preventDefault(); buttons[(i - 1 + buttons.length) % buttons.length].focus(); }
  });
  return popover(anchor, list, opts);
}

// ---------- Dialogs ----------
export function confirmDialog(title, text, { ok = 'OK', danger = false } = {}) {
  return new Promise((resolve) => {
    const d = h(`<dialog class="de-dialog"><form method="dialog"><h2>${esc(title)}</h2><p>${esc(text)}</p>
      <div class="de-dialog-actions"><button type="button" class="btn" data-cancel>Cancel</button><button class="btn primary${danger ? ' danger-fill' : ''}" value="yes">${esc(ok)}</button></div></form></dialog>`);
    document.body.append(d);
    d.querySelector('[data-cancel]').onclick = () => d.close('no');
    d.addEventListener('close', () => { resolve(d.returnValue === 'yes'); d.remove(); });
    d.showModal();
    d.querySelector('button[value="yes"]').focus();
  });
}

export function promptDialog(title, { value = '', placeholder = '', ok = 'Save', label = '' } = {}) {
  return new Promise((resolve) => {
    const d = h(`<dialog class="de-dialog"><form method="dialog"><h2>${esc(title)}</h2>
      <label class="field">${esc(label)}<input name="v" autocomplete="off" placeholder="${esc(placeholder)}"></label>
      <div class="de-dialog-actions"><button type="button" class="btn" data-cancel>Cancel</button><button class="btn primary" value="yes">${esc(ok)}</button></div></form></dialog>`);
    const input = d.querySelector('input');
    input.value = value;
    document.body.append(d);
    d.querySelector('[data-cancel]').onclick = () => d.close('no');
    d.addEventListener('close', () => { resolve(d.returnValue === 'yes' ? input.value : null); d.remove(); });
    d.showModal();
    input.select();
  });
}

// ---------- Emoji picker ----------
const EMOJI = {
  Smileys: '😀 😃 😄 😁 😆 😅 🤣 😂 🙂 😉 😊 😇 🥰 😍 🤩 😘 😋 😛 🤔 🤨 😐 😑 😶 🙄 😏 😴 😌 🤓 😎 🥳 😤 😭 😱 🤯 🥶 🥵 🤗 🫡 🤫 👻 💀 🤖 👽 💩',
  People: '👋 👍 👎 👏 🙌 🙏 💪 ✌️ 🤞 👀 🧠 👶 🧑 👩 👨 🧓 👪 🧑‍💻 🧑‍🍳 🧑‍🎓 🧑‍🏫 🧑‍🔬 🧑‍🎨 🏃 🚴 🧘',
  Animals: '🐶 🐕 🦮 🐩 🐾 🐱 🐭 🐹 🐰 🦊 🐻 🐼 🐨 🐯 🦁 🐮 🐷 🐸 🐵 🐔 🐧 🐦 🦉 🦋 🐢 🐍 🐙 🐠 🐳 🌲 🌳 🌴 🌵 🌷 🌻 🌹 🍀 🍁 🍄 🌍 🌙 ⭐ ☀️ ⛅ 🌧️ ❄️ 🔥 🌈 🌊',
  Food: '🍎 🍐 🍊 🍋 🍌 🍉 🍇 🍓 🫐 🍒 🥑 🥕 🌽 🥦 🍞 🥐 🧀 🥚 🍳 🥞 🍔 🍕 🌮 🍣 🍜 🍰 🍪 🍫 ☕ 🍵 🍺 🍷 🥤',
  Activity: '⚽ 🏀 🏈 🎾 🏐 🏓 🎯 🎳 🎮 🎲 🧩 🎨 🎬 🎤 🎧 🎸 🎹 🥁 🏆 🥇 🎟️ 🎪 🏕️ 🏖️ ⛰️ 🗺️',
  Travel: '🚗 🚕 🚌 🚎 🚑 🚒 🚲 🛴 🏍️ 🚂 🚆 🚇 🚊 ✈️ 🛫 🚀 🛸 🚢 ⛵ 🏠 🏡 🏢 🏫 🏥 🏦 🏨 🏰 🗼 🗽 ⛪ 🌉',
  Objects: '📄 📃 📑 📝 📒 📓 📔 📕 📗 📘 📙 📚 📖 🔖 🏷️ 📎 📌 📍 ✂️ 🗂️ 📁 📂 🗃️ 🗄️ 🗑️ 📅 📆 🗓️ 📊 📈 📉 💼 💡 🔦 🕯️ 💻 🖥️ ⌨️ 🖱️ 📱 ☎️ 📷 🎥 📺 📻 ⏰ ⌛ 💰 💳 🧾 ✉️ 📧 📦 🔑 🔒 🔓 🔧 🔨 🛠️ ⚙️ 🧪 🔬 🔭 💊 🩺 🧹 🧺 🛒 🎁 🎈 🎉',
  Symbols: '❤️ 🧡 💛 💚 💙 💜 🖤 🤍 💯 ✅ ☑️ ✔️ ❌ ❎ ➕ ➖ ❓ ❗ ⚠️ 🚫 ⛔ 🔴 🟠 🟡 🟢 🔵 🟣 ⚫ ⚪ 🟥 🟧 🟨 🟩 🟦 🟪 ⬛ ⬜ ▶️ ⏸️ ⏹️ 🔁 🔔 💬 💭 🗨️ ♻️ ⚡ ✨ 🎯 🏁 🚩',
};
export const ALL_EMOJI = Object.values(EMOJI).join(' ').split(' ').filter(Boolean);

export function emojiPicker(anchor, onPick, { remove = true } = {}) {
  const el = h(`<div class="de-emoji">
    <div class="de-emoji-top"><input type="text" placeholder="Type or paste any emoji" aria-label="Emoji" maxlength="16">
    <button type="button" class="btn small" data-act="random">Random</button>${remove ? '<button type="button" class="btn small" data-act="remove">Remove</button>' : ''}</div>
    <div class="de-emoji-grid">${Object.entries(EMOJI).map(([k, v]) => `<h3>${k}</h3><div>${v.split(' ').map((e) => `<button type="button" data-e="${e}">${e}</button>`).join('')}</div>`).join('')}</div></div>`);
  const pop = popover(anchor, el, { className: 'de-pop-emoji' });
  el.addEventListener('click', (e) => {
    const b = e.target.closest('button');
    if (!b) return;
    if (b.dataset.e) { closeMenus(); onPick(b.dataset.e); }
    else if (b.dataset.act === 'random') { closeMenus(); onPick(ALL_EMOJI[Math.floor(Math.random() * ALL_EMOJI.length)]); }
    else if (b.dataset.act === 'remove') { closeMenus(); onPick(null); }
  });
  const input = el.querySelector('input');
  input.addEventListener('keydown', (e) => { if (e.key === 'Enter' && input.value.trim()) { e.preventDefault(); closeMenus(); onPick(input.value.trim()); } });
  return pop;
}

export function relTime(t) {
  const s = Math.round((Date.now() - t) / 1000);
  if (s < 45) return 'just now';
  if (s < 3600) return `${Math.round(s / 60)} min ago`;
  if (s < 86400) return `${Math.round(s / 3600)} h ago`;
  const d = new Date(t);
  return d.toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: d.getFullYear() === new Date().getFullYear() ? undefined : 'numeric' });
}

export function dateTime(t) {
  return new Date(t).toLocaleString(undefined, { day: 'numeric', month: 'short', year: 'numeric', hour: 'numeric', minute: '2-digit' });
}

export function debounce(fn, ms) {
  let t = null;
  const d = (...args) => { clearTimeout(t); t = setTimeout(() => fn(...args), ms); };
  d.flush = (...args) => { clearTimeout(t); fn(...args); };
  d.cancel = () => clearTimeout(t);
  return d;
}
