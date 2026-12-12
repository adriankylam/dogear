// The shopping list screen. The same screen runs inside the app (#/shopping/ID, signed in) and on
// a list link (/list/#KEY, no sign-in); only the transport (which API it calls) differs.
//   mountShopList(host, transport) -> unmount()
//   transport: { id, get(), ops(ops), add(lines), fav(name, on), product(name, store, url), shareUrl? }
// A list that isn't marked as a shopping list (list.shop is null, e.g. a packing list) gets
// the plain screen: no aisles, store buttons, favourites or suggestions.
// Changes show at once and are sent in order; made with no signal, they wait in this browser.
import { cleanInline, esc, plain } from '/share/render.js';
import { AISLES, OTHER, aisleOf, placeFor, mergeText, storeLink, listAsText, STORES, itemKey, searchTerm } from '/list/shopping.js';

const POLL_MS = 8000;
const ICON = {
  check: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="m5 12.5 4.5 4.5L19 7.5"/></svg>',
  more: '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="5" cy="12" r="1.2"/><circle cx="12" cy="12" r="1.2"/><circle cx="19" cy="12" r="1.2"/></svg>',
  star: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="m12 3.5 2.6 5.4 5.9.8-4.3 4.1 1 5.8L12 16.9l-5.2 2.7 1-5.8-4.3-4.1 5.9-.8z"/></svg>',
  plus: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 5v14M5 12h14"/></svg>',
  undo: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M9 14 4 9l5-5"/><path d="M4 9h10.5a5.5 5.5 0 0 1 0 11H11"/></svg>',
};

const local = {
  get: (k, d) => { try { return JSON.parse(localStorage.getItem(k)) ?? d; } catch { return d; } },
  set: (k, v) => { try { localStorage.setItem(k, JSON.stringify(v)); } catch { /* private mode */ } },
};

export function mountShopList(host, t) {
  const pendKey = `dogear-shop-pending-${t.id}`;
  let list = null;
  let pending = local.get(pendKey, []);
  let sending = false;
  let editing = null;
  let sheetFor = null;
  let timer = 0;
  let alive = true;
  let status = '';
  let mode = local.get('dogear-shop-mode', 'aisle');
  let shopAt = local.get('dogear-shop-at', 'both');

  host.innerHTML = `<div class="sh">
    <p class="sh-msg" data-msg>Loading…</p>
    <div data-body hidden>
      <header class="sh-head"><h1 class="sh-title"><span data-icon></span> <span data-title></span></h1><span class="sh-count" data-count></span></header>
      <form class="sh-add" data-add autocomplete="off">
        <input data-new maxlength="500" placeholder="Add an item" aria-label="Add an item" enterkeyhint="done" autocomplete="off" autocapitalize="sentences">
        <button class="sh-addbtn" type="submit" aria-label="Add">${ICON.plus}</button>
        <div class="sh-suggest" data-suggest role="listbox" hidden></div>
      </form>
      <div class="sh-quick" data-quick></div>
      <div class="sh-tools" data-tools></div>
      <ul class="sh-items" data-items></ul>
      <section class="sh-trolley" data-trolley hidden></section>
      <p class="sh-status" data-status role="status"></p>
      <div class="sh-foot"><button type="button" class="sh-btn sh-btn--small" data-paste-open>Paste a list</button><button type="button" class="sh-btn sh-btn--small" data-copy>Copy list</button></div>
    </div>
    <dialog class="sh-sheet" data-sheet></dialog>
    <dialog class="sh-sheet" data-paste>
      <form method="dialog"><h2>Paste a list</h2>
        <p class="sh-muted">One item per line. Same items are added up ("2 onions" and "1 onion" make 3), and new ones go in their aisle.</p>
        <textarea rows="8" data-lines placeholder="2 onions&#10;Milk&#10;500g mince" aria-label="Items, one per line"></textarea>
        <div class="sh-actions"><button value="cancel" class="sh-btn" formnovalidate>Cancel</button><button value="add" class="sh-btn sh-btn--primary">Add to list</button></div>
      </form>
    </dialog>
  </div>`;
  const $ = (sel) => host.querySelector(sel);

  const shop = () => list && list.shop;
  const todos = (blocks) => blocks.filter((b) => b.type === 'todo');
  const keyOf = (text) => itemKey(searchTerm(text));
  const isFav = (text) => !!shop() && shop().favs.some((f) => itemKey(f) === keyOf(text));
  const say = (text) => { $('[data-msg]').textContent = text; $('[data-msg]').hidden = false; $('[data-body]').hidden = true; };
  const setStatus = (text) => { status = text; const el = $('[data-status]'); if (el) el.textContent = text; };

  async function call(fn) {
    try { return await fn(); } catch (err) { if (!err.status) err.offline = true; throw err; }
  }

  // ---------- Showing changes at once ----------
  function applyLocal(blocks, op) {
    const out = blocks.map((b) => ({ ...b }));
    const i = out.findIndex((b) => b.id === op.id);
    if (op.op === 'add') {
      const item = { id: `tmp${Math.random().toString(36).slice(2)}`, type: 'todo', text: esc(op.text), checked: false, pending: true };
      let at = op.after ? out.findIndex((b) => b.id === op.after) : -1;
      if (at < 0) { for (let j = out.length - 1; j >= 0; j--) if (out[j].type === 'todo') { at = j; break; } }
      if (at < 0) at = out.length - 1;
      out.splice(at + 1, 0, item);
    } else if (op.op === 'clear') {
      return out.filter((b) => !(b.type === 'todo' && b.checked));
    } else if (i >= 0) {
      if (op.op === 'check') out[i].checked = op.checked;
      if (op.op === 'edit') out[i].text = esc(op.text);
      if (op.op === 'delete') out.splice(i, 1);
    }
    return out;
  }
  const shown = () => pending.reduce((blocks, op) => applyLocal(blocks, op), list ? list.blocks : []);

  // ---------- Drawing ----------
  function row(b) {
    const text = plain(b.text);
    const stores = shop() && !b.checked ? (shopAt === 'both' ? ['woolworths', 'coles'] : shopAt === 'none' ? [] : [shopAt]) : [];
    const picked = (shop() && shop().products[keyOf(text)]) || {};
    return `<li class="sh-item${b.checked ? ' done' : ''}${b.pending ? ' pending' : ''}" data-id="${esc(b.id)}">
      <button type="button" class="sh-check" data-act="check" aria-label="${b.checked ? 'Put back on the list' : 'Got it'}: ${esc(text)}" aria-pressed="${!!b.checked}">${ICON.check}</button>
      ${editing === b.id
        ? `<input class="sh-edit" value="${esc(text)}" maxlength="500" aria-label="Item">`
        : `<span class="sh-text" data-act="edit" tabindex="0" role="button" aria-label="Change ${esc(text)}">${cleanInline(b.text) || '&nbsp;'}${isFav(text) ? `<span class="sh-fav" title="Favourite">${ICON.star}</span>` : ''}</span>`}
      ${stores.map((st) => `<a class="sh-store sh-store--${st}${picked[st] ? ' picked' : ''}" href="${esc(storeLink(st, text, shop().products))}" target="_blank" rel="noopener noreferrer" title="${picked[st] ? 'Your usual at' : 'Find at'} ${STORES[st].name}" aria-label="${STORES[st].name}: ${esc(text)}">${STORES[st].short}</a>`).join('')}
      <button type="button" class="sh-more" data-act="more" aria-label="More for ${esc(text)}">${ICON.more}</button></li>`;
  }

  function drawQuick(blocks) {
    const box = $('[data-quick]');
    const s = shop();
    if (!s || $('[data-new]').value.trim()) { box.innerHTML = ''; return; }
    const onList = new Set(todos(blocks).filter((b) => !b.checked).map((b) => keyOf(plain(b.text))));
    const favs = s.favs.filter((f) => !onList.has(itemKey(f)));
    const favKeys = new Set(s.favs.map((f) => itemKey(f)));
    const again = s.recent.filter((r) => !onList.has(itemKey(r.name)) && !favKeys.has(itemKey(r.name))).slice(0, 12);
    const chips = (names, cls = '') => names.map((n) => `<button type="button" class="sh-chip${cls}" data-quickadd="${esc(n)}">${ICON.plus}<span>${esc(n)}</span></button>`).join('');
    box.innerHTML = (favs.length ? `<div class="sh-row"><span class="sh-label">${ICON.star} Favourites</span><div class="sh-chips">${chips(favs, ' sh-chip--fav')}</div></div>` : '')
      + (again.length ? `<div class="sh-row"><span class="sh-label">Bought before</span><div class="sh-chips">${chips(again.map((r) => r.name))}</div></div>` : '')
      + (!favs.length && !again.length && !s.favs.length && !s.recent.length ? '<p class="sh-muted sh-hint">Things you tick off show up here next time, so you can add them back with one tap. Star an item (⋯) to keep it as a favourite.</p>' : '');
  }

  function drawSuggest() {
    const box = $('[data-suggest]');
    const q = $('[data-new]').value.trim().toLowerCase();
    const s = shop();
    if (!s || q.length < 1) { box.hidden = true; return; }
    const onList = new Set(todos(shown()).filter((b) => !b.checked).map((b) => keyOf(plain(b.text))));
    const seen = new Set();
    const names = [...s.favs, ...s.recent.slice().sort((a, b) => b.n - a.n).map((r) => r.name)]
      .filter((n) => { const k = itemKey(n); if (seen.has(k) || onList.has(k)) return false; seen.add(k); return n.toLowerCase().includes(q); })
      .sort((a, b) => Number(!a.toLowerCase().startsWith(q)) - Number(!b.toLowerCase().startsWith(q)))
      .slice(0, 6);
    box.hidden = !names.length;
    box.innerHTML = names.map((n) => `<button type="button" class="sh-sug" role="option" data-quickadd="${esc(n)}">${isFav(n) ? ICON.star : ICON.plus}<span>${esc(n)}</span></button>`).join('');
  }

  function drawTools() {
    const s = shop();
    $('[data-tools]').innerHTML = `${s ? `<div class="sh-seg" role="group" aria-label="Order">
        <button type="button" data-mode="aisle" aria-pressed="${mode === 'aisle'}">Aisles</button>
        <button type="button" data-mode="order" aria-pressed="${mode === 'order'}">My order</button></div>
      <span class="sh-spacer"></span><label class="sh-shopat"><span class="sh-shopat-label">Shop at</span> <select data-shopat aria-label="Store buttons">
        <option value="both"${shopAt === 'both' ? ' selected' : ''}>Woolies + Coles</option>
        <option value="woolworths"${shopAt === 'woolworths' ? ' selected' : ''}>Woolworths</option>
        <option value="coles"${shopAt === 'coles' ? ' selected' : ''}>Coles</option>
        <option value="none"${shopAt === 'none' ? ' selected' : ''}>No store buttons</option></select></label>` : ''}
`;
  }

  function render() {
    if (!list || !alive) return;
    $('[data-msg]').hidden = true;
    $('[data-body]').hidden = false;
    $('[data-title]').textContent = list.title || 'Shopping';
    $('[data-icon]').textContent = list.icon || '🛒';
    const blocks = shown();
    const items = todos(blocks);
    const left = items.filter((b) => !b.checked);
    const done = items.filter((b) => b.checked);
    $('[data-count]').textContent = items.length ? `${left.length} to get` : '';
    const html = [];
    if (shop() && mode === 'aisle') {
      const groups = new Map();
      for (const b of left) {
        const a = aisleOf(plain(b.text));
        if (!groups.has(a)) groups.set(a, []);
        groups.get(a).push(b);
      }
      for (const a of [...AISLES, OTHER]) if (groups.has(a)) html.push(`<li class="sh-aisle">${esc(a.name)}</li>`, ...groups.get(a).map(row));
    } else {
      for (const b of blocks) {
        if (b.type === 'todo') { if (!b.checked) html.push(row(b)); }
        else if (/^h[123]$/.test(b.type)) html.push(`<li class="sh-aisle">${cleanInline(b.text)}</li>`);
        else if (b.text && plain(b.text).trim() && b.type !== 'divider') html.push(`<li class="sh-note">${b.type === 'code' ? b.text : cleanInline(b.text)}</li>`);
      }
    }
    if (!left.length) html.push(`<li class="sh-empty">${items.length ? 'All done. Nothing left to get.' : 'Nothing on the list yet.'}</li>`);
    $('[data-items]').innerHTML = html.join('');
    const tro = $('[data-trolley]');
    tro.hidden = !done.length;
    tro.innerHTML = done.length ? `<div class="sh-trolley-head"><span>${shop() ? 'In the trolley' : 'Done'} <span class="sh-muted">${done.length}</span></span><button type="button" class="sh-btn sh-btn--small" data-clear>Clear</button></div><ul class="sh-items">${done.map(row).join('')}</ul>` : '';
    drawQuick(blocks);
    $('[data-status]').textContent = status;
    const input = host.querySelector('.sh-edit');
    if (input) { input.focus(); input.setSelectionRange(input.value.length, input.value.length); }
  }

  // ---------- Sending ----------
  function queue(op) {
    pending.push(op);
    local.set(pendKey, pending);
    render();
    send();
  }

  async function send() {
    if (sending || !pending.length || !alive) return;
    if (!navigator.onLine) { setStatus(`Offline: ${pending.length} change(s) will be sent when you're back online.`); return; }
    sending = true;
    const batch = pending.slice(0, 50);
    try {
      const out = await call(() => t.ops(batch.map(({ op, id, text, checked, after }) => ({ op, id, text, checked, after }))));
      pending = pending.slice(batch.length);
      local.set(pendKey, pending);
      list = { ...list, ...out.list };
      setStatus('');
    } catch (err) {
      if (err.status === 404) { pending = []; local.set(pendKey, []); say(err.message || 'This list is gone.'); sending = false; return; }
      if (err.status === 400) { pending = pending.slice(batch.length); local.set(pendKey, pending); }
      setStatus(err.offline ? `Offline: ${pending.length} change(s) will be sent when you're back online.` : `Not saved: ${err.message}`);
    } finally {
      sending = false;
      if (editing == null) render();
    }
    if (pending.length && navigator.onLine) setTimeout(send, 1500);
  }

  async function refresh() {
    if (!alive || sending || pending.length || editing != null || document.hidden || (sheetFor && $('[data-sheet]').open)) return;
    try {
      const out = await call(() => t.get());
      const changed = !list || out.list.rev !== list.rev || JSON.stringify(out.list.shop) !== JSON.stringify(list.shop);
      list = out.list;
      if (changed) render();
    } catch (err) {
      if (err.status === 404) return say(err.message || 'This list is no longer shared, or the link is wrong.');
      if (!list) say("You're offline, so this list can't load. Try again once you're connected.");
    }
  }

  function poll() { clearTimeout(timer); timer = setTimeout(async () => { await refresh(); poll(); }, POLL_MS); }

  // ---------- Adding ----------
  function addItem(text) {
    text = text.replace(/\s+/g, ' ').trim();
    if (!text) return;
    const blocks = shown();
    const same = todos(blocks).find((b) => !b.checked && !b.pending && mergeText(plain(b.text), text) != null);
    if (same) {
      const next = mergeText(plain(same.text), text);
      if (next !== plain(same.text)) queue({ op: 'edit', id: same.id, text: next });
      setStatus(`Already on the list: ${next}`);
      render();
      return;
    }
    // Ticked earlier (in the trolley): put it back instead of adding a second one.
    const back = todos(blocks).find((b) => b.checked && !b.pending && keyOf(plain(b.text)) === keyOf(text));
    if (back) { queue({ op: 'check', id: back.id, checked: false }); if (plain(back.text) !== text) queue({ op: 'edit', id: back.id, text }); return; }
    queue({ op: 'add', text, after: placeFor(blocks, text) || undefined });
  }

  // ---------- Item sheet (⋯) ----------
  function openSheet(b) {
    sheetFor = b;
    const text = plain(b.text);
    const s = shop();
    const picked = (s && s.products[keyOf(text)]) || {};
    const d = $('[data-sheet]');
    d.innerHTML = `<form method="dialog" data-sheetform>
      <h2>${esc(text)}</h2>
      ${s ? `<button type="button" class="sh-row-btn" data-sheet-fav>${ICON.star}<span>${isFav(text) ? 'Remove from favourites' : 'Add to favourites'}</span></button>
      <div class="sh-sheet-stores">${Object.entries(STORES).map(([st, info]) => `<a class="sh-btn sh-store-link sh-store-link--${st}" target="_blank" rel="noopener noreferrer" href="${esc(storeLink(st, text, s.products))}">${picked[st] ? 'Open your usual at' : 'Find at'} ${info.name}</a>`).join('')}</div>
      <details class="sh-usual"${picked.woolworths || picked.coles ? ' open' : ''}><summary>Your usual product</summary>
        <p class="sh-muted">Open the product on the store's site, copy its address and paste it here. The button then opens that product for this item on every list.</p>
        ${Object.entries(STORES).map(([st, info]) => `<label class="sh-field">${info.name}<input type="url" inputmode="url" data-usual="${st}" value="${esc(picked[st] || '')}" placeholder="${st === 'woolworths' ? 'https://www.woolworths.com.au/shop/productdetails/…' : 'https://www.coles.com.au/product/…'}"></label>`).join('')}
        <p class="sh-err" data-sheet-err role="alert"></p>
      </details>` : ''}
      <div class="sh-actions sh-actions--split"><button type="button" class="sh-btn sh-btn--danger" data-sheet-del>Remove from list</button><span>
        <button value="cancel" class="sh-btn" formnovalidate>Close</button>${s ? '<button value="save" class="sh-btn sh-btn--primary">Save</button>' : ''}</span></div>
    </form>`;
    d.showModal();
  }

  async function saveSheet() {
    const b = sheetFor;
    const s = shop();
    if (!b || !s) return true;
    const text = plain(b.text);
    const picked = s.products[keyOf(text)] || {};
    try {
      for (const input of host.querySelectorAll('[data-usual]')) {
        const st = input.dataset.usual;
        const url = input.value.trim();
        if ((picked[st] || '') === url) continue;
        const out = await t.product(text, st, url || null);
        list.shop = { ...list.shop, products: out.products };
      }
      return true;
    } catch (err) {
      const el = host.querySelector('[data-sheet-err]');
      if (el) el.textContent = err.status ? err.message : 'Saving needs a connection.';
      return false;
    }
  }

  // ---------- Events ----------
  host.addEventListener('submit', async (e) => {
    if (e.target.matches('[data-add]')) {
      e.preventDefault();
      addItem($('[data-new]').value);
      $('[data-new]').value = '';
      $('[data-suggest]').hidden = true;
      $('[data-new]').focus();
      drawQuick(shown());
      return;
    }
    if (e.target.matches('[data-sheetform]')) {
      if (e.submitter && e.submitter.value === 'cancel') return;
      e.preventDefault();
      if (await saveSheet()) { $('[data-sheet]').close(); render(); }
      return;
    }
    if (e.target.closest('[data-paste]')) {
      if (!e.submitter || e.submitter.value !== 'add') return;
      e.preventDefault();
      const ta = $('[data-lines]');
      const lines = ta.value.split('\n').map((x) => x.trim()).filter(Boolean);
      if (!lines.length) return;
      try {
        await send();
        const out = await t.add(lines);
        list = { ...list, ...out.list };
        ta.value = '';
        $('[data-paste]').close();
        setStatus(`${out.added} added${out.merged ? `, ${out.merged} added up with what was there` : ''}.`);
        render();
      } catch (err) { setStatus(err.status ? err.message : 'Pasting a list needs a connection.'); $('[data-paste]').close(); render(); }
    }
  });

  host.addEventListener('input', (e) => { if (e.target.matches('[data-new]')) { drawSuggest(); drawQuick(shown()); } });
  host.addEventListener('keydown', (e) => {
    if (e.target.matches('[data-new]') && e.key === 'Escape') { e.target.value = ''; drawSuggest(); drawQuick(shown()); }
    if (e.target.classList.contains('sh-text') && (e.key === 'Enter' || e.key === ' ')) { e.preventDefault(); e.target.click(); }
    if (!e.target.classList.contains('sh-edit')) return;
    if (e.key === 'Enter') { e.preventDefault(); e.target.blur(); }
    if (e.key === 'Escape') { editing = null; render(); }
  });
  host.addEventListener('focusout', (e) => {
    if (!e.target.classList.contains('sh-edit')) return;
    const id = editing;
    const text = e.target.value.replace(/\s+/g, ' ').trim();
    editing = null;
    const b = shown().find((x) => x.id === id);
    if (b && text && text !== plain(b.text)) queue({ op: 'edit', id, text });
    else render();
  });
  host.addEventListener('change', (e) => {
    if (e.target.matches('[data-shopat]')) { shopAt = e.target.value; local.set('dogear-shop-at', shopAt); render(); }
  });

  host.addEventListener('click', async (e) => {
    const quick = e.target.closest('[data-quickadd]');
    if (quick) {
      e.preventDefault();
      addItem(quick.dataset.quickadd);
      $('[data-new]').value = '';
      $('[data-suggest]').hidden = true;
      if (e.target.closest('[data-suggest]')) $('[data-new]').focus();
      return;
    }
    const seg = e.target.closest('[data-mode]');
    if (seg) { mode = seg.dataset.mode; local.set('dogear-shop-mode', mode); drawTools(); render(); return; }
    if (e.target.closest('[data-paste-open]')) { $('[data-paste]').showModal(); $('[data-lines]').focus(); return; }
    if (e.target.closest('[data-copy]')) {
      const text = listAsText(shown(), { grouped: !!shop() && mode === 'aisle' });
      if (!text) { setStatus('Nothing left to get.'); return; }
      try { await navigator.clipboard.writeText(text); setStatus('Copied. Paste it into Olive in the Woolworths app, a Coles list, or a message.'); } catch { setStatus("Couldn't copy here."); }
      return;
    }
    if (e.target.closest('[data-clear]')) { queue({ op: 'clear' }); setStatus('Cleared the trolley.'); return; }
    if (e.target.closest('[data-sheet-fav]')) {
      const text = plain(sheetFor.text);
      try {
        const out = await t.fav(text, !isFav(text));
        list.shop = { ...list.shop, favs: out.favs };
        $('[data-sheet]').close();
        render();
      } catch (err) { const el = host.querySelector('[data-sheet-err]'); if (el) el.textContent = err.status ? err.message : 'That needs a connection.'; }
      return;
    }
    if (e.target.closest('[data-sheet-del]')) { queue({ op: 'delete', id: sheetFor.id }); $('[data-sheet]').close(); return; }
    const btn = e.target.closest('[data-act]');
    const li = e.target.closest('.sh-item');
    if (!btn || !li) return;
    const id = li.dataset.id;
    if (id.startsWith('tmp')) return; // still being added
    const b = shown().find((x) => x.id === id);
    if (!b) return;
    if (btn.dataset.act === 'check') { if (navigator.vibrate) navigator.vibrate(8); queue({ op: 'check', id, checked: !b.checked }); }
    if (btn.dataset.act === 'edit') { editing = id; render(); }
    if (btn.dataset.act === 'more') openSheet(b);
  });

  // Suggestions close when focus leaves the add box.
  host.addEventListener('focusout', (e) => {
    if (!e.target.matches('[data-new]')) return;
    setTimeout(() => { if (!host.querySelector('[data-add]')?.contains(document.activeElement)) { const s = $('[data-suggest]'); if (s) s.hidden = true; } }, 150);
  });

  const onOnline = () => { send(); refresh(); };
  const onOffline = () => setStatus("Offline: changes will be sent when you're back online.");
  const onVisible = () => { if (!document.hidden) { send(); refresh(); } };
  addEventListener('online', onOnline);
  addEventListener('offline', onOffline);
  document.addEventListener('visibilitychange', onVisible);

  refresh().then(() => { drawTools(); render(); send(); poll(); });

  return {
    unmount() {
      alive = false;
      clearTimeout(timer);
      removeEventListener('online', onOnline);
      removeEventListener('offline', onOffline);
      document.removeEventListener('visibilitychange', onVisible);
    },
    get list() { return list; },
    redraw() { drawTools(); render(); },
  };
}
