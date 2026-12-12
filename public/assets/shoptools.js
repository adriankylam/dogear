// "Shopping tools" for a page (page menu): the shop view link, and pasting many items at once.
// Adding happens on the server, which adds amounts up and puts new items under their aisle;
// the page is then reloaded here.
import { h, toast } from './ui.js';
import { api, store } from './store.js';

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

export async function shoppingDialog(p, { reload, beforeChange }) {
  const d = h(`<dialog class="de-dialog de-shop"><h2>Shopping tools</h2>
    <section data-part="view"></section>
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
