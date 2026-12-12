// "Shopping tools" for a page (page menu): the shop view link, two-way sync with a Mealie
// shopping list, adding recipe and meal plan ingredients from Mealie, and pasting many items.
// Everything that changes the list happens on the server, which adds amounts up and puts new
// items under their aisle; the page is then reloaded here.
import { h, toast } from './ui.js';
import { api, store } from './store.js';

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

export async function shoppingDialog(p, { reload, beforeChange }) {
  const d = h(`<dialog class="de-dialog de-shop"><h2>Shopping tools</h2>
    <section data-part="view"></section>
    <section data-part="mealiebox" hidden><h3>Mealie</h3><div data-part="mealie"></div></section>
    <section data-part="recipes" hidden><h3>Add from Mealie</h3>
      <div class="de-shop-row"><input type="search" placeholder="Search recipes" aria-label="Search recipes" data-q><button type="button" class="btn small" data-plan>This week's meal plan</button></div>
      <ul class="de-shop-list" data-results></ul></section>
    <section><h3>Add many items</h3>
      <textarea rows="4" placeholder="One item per line, e.g. 2 onions" aria-label="Items, one per line" data-lines></textarea>
      <div class="de-shop-row"><span class="muted small">Same items are added up; new ones go under their aisle.</span><button type="button" class="btn small" data-addlines>Add</button></div></section>
    <div class="de-dialog-actions"><button type="button" class="btn primary" data-close>Done</button></div></dialog>`);
  document.body.append(d);
  let changed = false;
  d.querySelector('[data-close]').onclick = () => d.close();
  d.addEventListener('close', () => { d.remove(); if (changed) reload(); });
  d.showModal();
  const part = (n) => d.querySelector(`[data-part="${n}"]`);

  const drawView = () => {
    const cur = store.get(p.id) || p;
    part('view').innerHTML = cur.edit_key
      ? `<p><a class="btn small" href="/list/#${esc(cur.edit_key)}" target="_blank" rel="noopener">Open the shop view</a> <span class="muted small">By aisle, with Woolworths and Coles buttons. Works on a phone with no sign-in.</span></p>`
      : `<p><button type="button" class="btn small" data-editlink>Make a list link</button> <span class="muted small">The shop view (by aisle, with Woolworths and Coles buttons) uses the list link. Anyone you give it to can add and tick items.</span></p>`;
  };
  drawView();
  part('view').addEventListener('click', async (e) => {
    if (!e.target.closest('[data-editlink]')) return;
    try {
      await beforeChange();
      const out = await api('PATCH', `/api/v1/pages/${p.id}`, { edit: true });
      const cur = store.get(p.id);
      cur.edit_key = out.edit_key; cur.rev = out.rev;
      const c = store.contents.get(p.id); if (c) c.rev = out.rev;
      store.saveTree();
      drawView();
    } catch (err) { toast(err.status ? err.message : 'That needs a connection'); }
  });

  // Runs a change on the server, then marks the page for reloading when the dialog closes.
  const change = async (fn) => {
    await beforeChange();
    const out = await fn();
    changed = true;
    return out;
  };

  let settings = null;
  let lists = [];
  const drawMealie = () => {
    const box = part('mealie');
    // Mealie parts only show once the dogear Worker has MEALIE_URL and MEALIE_TOKEN
    // (optional MEALIE_ACCESS_ID + MEALIE_ACCESS_SECRET if Mealie is behind Cloudflare Access).
    if (!settings.mealieReady) return;
    part('mealiebox').hidden = false;
    part('recipes').hidden = false;
    box.innerHTML = `<div class="de-shop-row"><label class="small">Sync this list with <select data-list><option value="">Nothing (no sync)</option>${lists.map((l) => `<option value="${esc(l.id)}"${l.id === settings.mealie ? ' selected' : ''}>${esc(l.name)}</option>`).join('')}</select></label>
      ${settings.mealie ? '<button type="button" class="btn small" data-sync>Sync now</button>' : ''}</div>
      <p class="muted small">Two-way: ticks, new items and deletions on either side show up on the other. The shop view syncs every minute while it's open.${settings.syncedAt ? ` Last sync ${esc(new Date(settings.syncedAt).toLocaleString())}.` : ''}</p>`;
  };
  try {
    settings = await api('GET', `/api/v1/shopping/${p.id}`);
    if (settings.mealieReady) lists = (await api('GET', '/api/v1/mealie')).lists;
    drawMealie();
  } catch (err) {
    if (settings && settings.mealieReady) part('mealiebox').hidden = false;
    part('mealie').innerHTML = `<p class="muted small">${esc(err.status ? err.message : 'Mealie needs a connection')}</p>`;
    if (settings && settings.mealieReady) part('recipes').hidden = false;
  }

  part('mealie').addEventListener('change', async (e) => {
    const sel = e.target.closest('[data-list]');
    if (!sel) return;
    sel.disabled = true;
    try {
      const l = lists.find((x) => x.id === sel.value);
      const out = await change(() => api('PUT', `/api/v1/shopping/${p.id}`, { mealie: sel.value || null, name: l ? l.name : '' }));
      settings.mealie = out.mealie;
      settings.syncedAt = out.mealie ? Date.now() : null;
      toast(out.mealie ? `Syncing with ${l.name}` : 'No longer syncing with Mealie');
    } catch (err) { toast(err.message); }
    drawMealie();
  });
  part('mealie').addEventListener('click', async (e) => {
    const btn = e.target.closest('[data-sync]');
    if (!btn) return;
    btn.disabled = true;
    try {
      const out = await change(() => api('POST', `/api/v1/shopping/${p.id}/sync`, {}));
      settings.syncedAt = Date.now();
      toast(out.changed ? 'Synced with Mealie' : 'Already in sync');
    } catch (err) { toast(err.message); }
    drawMealie();
  });

  const results = d.querySelector('[data-results]');
  const scaleSel = '<select data-scale aria-label="How many batches"><option value="0.5">½×</option><option value="1" selected>1×</option><option value="2">2×</option><option value="3">3×</option></select>';
  const showRecipes = (recipes, note = '') => {
    results.innerHTML = (note ? `<li class="muted small">${esc(note)}</li>` : '') + (recipes.map((r) => `<li data-slug="${esc(r.slug)}"><span>${esc(r.name)}${r.when ? ` <span class="muted small">${esc(r.when)}</span>` : ''}</span>${scaleSel}<button type="button" class="btn small" data-add>Add</button></li>`).join('') || '<li class="muted small">No recipes found</li>');
  };
  let timer = 0;
  d.querySelector('[data-q]').addEventListener('input', (e) => {
    clearTimeout(timer);
    timer = setTimeout(async () => {
      try { showRecipes((await api('GET', `/api/v1/mealie/recipes?q=${encodeURIComponent(e.target.value.trim())}`)).recipes); } catch (err) { toast(err.message); }
    }, 300);
  });
  d.querySelector('[data-plan]').onclick = async () => {
    try {
      const { meals } = await api('GET', '/api/v1/mealie/mealplan?days=7');
      const withRecipe = meals.filter((m) => m.recipe).map((m) => ({ ...m.recipe, when: `${new Date(`${m.date}T00:00`).toLocaleDateString(undefined, { weekday: 'short' })} ${m.type}`.trim() }));
      showRecipes(withRecipe, withRecipe.length ? 'Meal plan, next 7 days' : 'Nothing with a recipe on the meal plan for the next 7 days');
    } catch (err) { toast(err.message); }
  };
  results.addEventListener('click', async (e) => {
    const btn = e.target.closest('[data-add]');
    if (!btn) return;
    const li = btn.closest('li');
    btn.disabled = true;
    try {
      const out = await change(() => api('POST', `/api/v1/shopping/${p.id}/add`, { recipes: [{ slug: li.dataset.slug, scale: Number(li.querySelector('[data-scale]').value) }] }));
      btn.textContent = 'Added';
      toast(`${out.recipes[0]}: ${out.added} new, ${out.merged} added up${out.sync && out.sync.error ? ` (Mealie sync: ${out.sync.error})` : ''}`);
    } catch (err) { btn.disabled = false; toast(err.message); }
  });

  d.querySelector('[data-addlines]').onclick = async (e) => {
    const ta = d.querySelector('[data-lines]');
    const lines = ta.value.split('\n').map((s) => s.replace(/^\s*(?:[-*•]|\[ ?\])\s*/, '').trim()).filter(Boolean);
    if (!lines.length) return;
    e.target.disabled = true;
    try {
      const out = await change(() => api('POST', `/api/v1/shopping/${p.id}/add`, { lines }));
      ta.value = '';
      toast(`${out.added} new, ${out.merged} added up`);
    } catch (err) { toast(err.message); }
    e.target.disabled = false;
  };
}
