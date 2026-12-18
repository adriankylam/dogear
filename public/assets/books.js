// Bookshelf (owner only; server: src/books.js): a private reading log. Find books on Open Library
// (or type one in), mark them Want to read / Reading / Read / Didn't finish, rate them, keep
// notes and page progress, set a books-a-year goal, import Goodreads' CSV export and export CSV.
// Covers come from covers.openlibrary.org through /api/v1/feeds/img, so the CSP stays img-src 'self'.

import { esc } from '/share/render.js';
import { api } from './store.js';
import { $, $$, h, ICONS, toast, confirmDialog, promptDialog } from './ui.js';

const TABS = [['reading', 'Reading'], ['want', 'Want to read'], ['read', 'Read'], ['dnf', "Didn't finish"]];
const STATUS_NAME = Object.fromEntries(TABS);
const todayIso = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'Australia/Melbourne' }).format(new Date());
const cover = (id, size = 'M') => (id ? `/api/v1/feeds/img?u=${encodeURIComponent(`https://covers.openlibrary.org/b/id/${id}-${size}.jpg`)}` : '');
const stars = (n) => (n ? '★'.repeat(n) + '☆'.repeat(5 - n) : '');

// ---------- Goodreads CSV ----------
export function parseCsv(text) {
  const rows = [];
  let row = [], cell = '', q = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (q) {
      if (c === '"' && text[i + 1] === '"') { cell += '"'; i++; } else if (c === '"') q = false; else cell += c;
    } else if (c === '"') q = true;
    else if (c === ',') { row.push(cell); cell = ''; }
    else if (c === '\n' || c === '\r') { if (c === '\r' && text[i + 1] === '\n') i++; row.push(cell); rows.push(row); row = []; cell = ''; }
    else cell += c;
  }
  if (cell || row.length) { row.push(cell); rows.push(row); }
  return rows.filter((r) => r.some((x) => x.trim()));
}
const gDate = (s) => { const m = /^(\d{4})\/(\d{2})\/(\d{2})$/.exec(String(s || '').trim()); return m ? `${m[1]}-${m[2]}-${m[3]}` : null; };
export function fromGoodreads(text) {
  const rows = parseCsv(text.replace(/^\uFEFF/, ''));
  if (!rows.length) return [];
  const head = rows[0].map((x) => x.trim().toLowerCase());
  const col = (name) => head.indexOf(name);
  const I = { title: col('title'), author: col('author'), add: col('additional authors'), isbn13: col('isbn13'), isbn: col('isbn'), rating: col('my rating'), pages: col('number of pages'), year: col('original publication year'), year2: col('year published'), read: col('date read'), shelf: col('exclusive shelf'), review: col('my review'), notes: col('private notes') };
  if (I.title < 0) throw new Error("That isn't a Goodreads export (no Title column)");
  const val = (r, i) => (i >= 0 ? String(r[i] || '').replace(/^="?|"$/g, '').trim() : '');
  return rows.slice(1).map((r) => {
    const shelf = val(r, I.shelf).toLowerCase();
    const status = shelf === 'read' ? 'read' : shelf === 'currently-reading' ? 'reading' : shelf === 'did-not-finish' || shelf === 'dnf' ? 'dnf' : 'want';
    const rating = Number(val(r, I.rating)) || null;
    return {
      title: val(r, I.title), authors: [val(r, I.author), val(r, I.add)].filter(Boolean).join(', '),
      isbn: val(r, I.isbn13) || val(r, I.isbn) || null, pages: Number(val(r, I.pages)) || null,
      year: Number(val(r, I.year)) || Number(val(r, I.year2)) || null, status, rating,
      finished: status === 'read' ? gDate(val(r, I.read)) : null,
      notes: [val(r, I.review), val(r, I.notes)].filter(Boolean).join('\n\n').replace(/<br\s*\/?>/gi, '\n'),
    };
  }).filter((b) => b.title);
}
export function toCsv(books) {
  const q = (v) => (v == null ? '' : /[",\n]/.test(String(v)) ? `"${String(v).replace(/"/g, '""')}"` : String(v));
  const cols = ['title', 'authors', 'status', 'rating', 'pages', 'progress', 'year', 'isbn', 'started', 'finished', 'notes'];
  return [cols.join(','), ...books.map((b) => cols.map((c) => q(b[c])).join(','))].join('\n');
}

// ---------- page ----------
export function mountBooks(el) {
  let alive = true;
  let data = null;
  let tab = sessionStorage.getItem('dogear:books:tab') || 'reading';
  let filter = '';
  const year = todayIso().slice(0, 4);
  try { data = JSON.parse(localStorage.getItem('dogear:books') || 'null'); } catch { /* none */ }
  el.innerHTML = `<div class="de-pagebar hb-pagebar"><button type="button" class="icon-btn de-menu-btn" data-act="side" aria-label="Show the sidebar">${ICONS.menu}</button><nav class="de-crumbs"><span class="de-crumb">📚 Bookshelf</span></nav></div><div class="bk-page"></div>`;
  const page = $('.bk-page', el);

  const save = () => { try { localStorage.setItem('dogear:books', JSON.stringify(data)); } catch { /* full */ } };
  async function load() {
    try { data = await api('GET', '/api/v1/books'); save(); } catch (err) { if (!data) { page.innerHTML = `<p class="muted">The bookshelf can't be shown right now: ${esc(err.message || '')}</p>`; return; } }
    if (alive) draw();
  }

  function draw() {
    const books = data.books || [];
    const counts = Object.fromEntries(TABS.map(([k]) => [k, books.filter((b) => b.status === k).length]));
    const readThisYear = books.filter((b) => b.status === 'read' && (b.finished || '').startsWith(year)).length;
    const goal = (data.goals || {})[year] || 0;
    const f = filter.toLowerCase();
    const list = books.filter((b) => b.status === tab && (!f || `${b.title} ${b.authors}`.toLowerCase().includes(f)))
      .sort((a, b) => (tab === 'read' ? String(b.finished || '').localeCompare(String(a.finished || '')) : 0) || b.updated_at - a.updated_at);
    page.innerHTML = `
      <div class="bk-head">
        <button type="button" class="btn primary" data-act="bk-add">＋ Add a book</button>
        <input class="bk-filter" type="search" placeholder="Filter" aria-label="Filter books" value="${esc(filter)}">
        <button type="button" class="icon-btn" data-act="bk-more" aria-label="More" title="Import and export">${ICONS.dots}</button>
      </div>
      <div class="bk-goal">${goal ? `<div class="bk-goal-line"><b>${readThisYear}</b> of ${goal} books read in ${year}<button type="button" class="linkish small" data-act="bk-goal">Change</button></div><div class="bk-bar"><i style="width:${Math.min(100, Math.round((readThisYear / goal) * 100))}%"></i></div>` : `<div class="bk-goal-line muted">${readThisYear} read in ${year} · <button type="button" class="linkish" data-act="bk-goal">Set a goal</button></div>`}</div>
      <nav class="bk-tabs" role="tablist">${TABS.map(([k, n]) => `<button type="button" role="tab" class="bk-tab${k === tab ? ' on' : ''}" aria-selected="${k === tab}" data-tab="${k}">${esc(n)}${counts[k] ? ` <small>${counts[k]}</small>` : ''}</button>`).join('')}</nav>
      <ul class="bk-list">${list.map(row).join('') || `<li class="muted bk-empty">${f ? 'No books match.' : tab === 'reading' ? 'Nothing on the go. Add a book or start one from Want to read.' : 'Nothing here yet.'}</li>`}</ul>`;
    const fi = $('.bk-filter', page);
    fi.addEventListener('input', () => { filter = fi.value; const pos = fi.selectionStart; draw(); const n = $('.bk-filter', page); n.focus(); n.setSelectionRange(pos, pos); });
  }
  function row(b) {
    const pct = b.status === 'reading' && b.pages && b.progress ? Math.min(100, Math.round((b.progress / b.pages) * 100)) : null;
    const sub = [b.authors, b.year, b.status === 'read' && b.finished ? `finished ${b.finished}` : null].filter(Boolean).join(' · ');
    return `<li class="bk-row" data-id="${esc(b.id)}"><button type="button" class="bk-open" data-act="bk-open">
      ${b.cover_id ? `<img class="bk-cover" src="${esc(cover(b.cover_id, 'S'))}" alt="" loading="lazy">` : `<span class="bk-cover none" aria-hidden="true">📖</span>`}
      <span class="bk-text"><b>${esc(b.title)}</b><small class="muted">${esc(sub)}</small>
      ${pct != null ? `<span class="bk-bar small"><i style="width:${pct}%"></i></span><small class="muted">page ${b.progress} of ${b.pages}</small>` : ''}
      ${b.rating ? `<span class="bk-stars" aria-label="${b.rating} stars">${stars(b.rating)}</span>` : ''}</span></button></li>`;
  }

  // Add: search Open Library, or type it in.
  function addDialog() {
    const d = h(`<dialog class="de-dialog bk-dialog"><form method="dialog"><h2>Add a book</h2>
      <input class="bk-q" type="search" placeholder="Title, author or ISBN" aria-label="Search Open Library" autocomplete="off">
      <ul class="bk-results"><li class="muted small">Search Open Library, or <button type="button" class="linkish" data-manual>type it in</button>.</li></ul>
      <div class="de-dialog-actions"><button type="button" class="btn" data-cancel>Close</button></div></form></dialog>`);
    document.body.append(d);
    const q = $('.bk-q', d), out = $('.bk-results', d);
    let t = 0, results = [];
    const search = async () => {
      const text = q.value.trim();
      if (text.length < 2) return;
      out.innerHTML = '<li class="muted small">Searching…</li>';
      try { results = (await api('GET', `/api/v1/books/search?q=${encodeURIComponent(text)}`)).results || []; } catch (err) { out.innerHTML = `<li class="muted small">${esc(err.message || 'Search failed')}</li>`; return; }
      out.innerHTML = results.map((r, i) => `<li><button type="button" class="bk-pick" data-i="${i}">${r.cover_id ? `<img class="bk-cover" src="${esc(cover(r.cover_id, 'S'))}" alt="" loading="lazy">` : '<span class="bk-cover none">📖</span>'}<span class="bk-text"><b>${esc(r.title)}</b><small class="muted">${esc([r.authors, r.year].filter(Boolean).join(' · '))}</small></span></button></li>`).join('')
        + `<li class="muted small">Not here? <button type="button" class="linkish" data-manual>Type it in</button>.</li>`;
    };
    q.addEventListener('input', () => { clearTimeout(t); t = setTimeout(search, 400); });
    q.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); clearTimeout(t); search(); } });
    d.addEventListener('click', async (e) => {
      if (e.target.closest('[data-cancel]')) { d.close(); return; }
      if (e.target.closest('[data-manual]')) {
        const title = await promptDialog('Book title', { value: q.value.trim(), ok: 'Next' });
        if (!title) return;
        const authors = await promptDialog('Author', { ok: 'Add' });
        d.close();
        add({ title, authors: authors || '', status: tab === 'read' || tab === 'dnf' ? 'want' : tab });
        return;
      }
      const pick = e.target.closest('.bk-pick');
      if (pick) { d.close(); add({ ...results[+pick.dataset.i], status: tab === 'read' || tab === 'dnf' ? 'want' : tab }); }
    });
    d.addEventListener('close', () => d.remove());
    d.showModal();
    q.focus();
  }
  async function add(b) {
    try {
      const r = await api('POST', '/api/v1/books', b);
      data.books = [r.book, ...(data.books || [])];
      tab = r.book.status; save(); draw();
      toast(`Added to ${STATUS_NAME[r.book.status]}`, { action: 'Open', onAction: () => detail(r.book.id) });
    } catch (err) { toast(err.message || 'Could not add the book'); }
  }

  // One book: status, rating, progress, dates, notes.
  function detail(id) {
    const b = (data.books || []).find((x) => x.id === id);
    if (!b) return;
    const d = h(`<dialog class="de-dialog bk-dialog bk-detail"><form method="dialog">
      <div class="bk-d-head">${b.cover_id ? `<img class="bk-cover big" src="${esc(cover(b.cover_id, 'M'))}" alt="">` : ''}<div>
        <h2>${esc(b.title)}</h2><p class="muted">${esc([b.authors, b.year, b.pages ? `${b.pages} pages` : null].filter(Boolean).join(' · '))}</p>
        ${b.ol_key ? `<p class="small"><a href="https://openlibrary.org${esc(b.ol_key)}" target="_blank" rel="noopener">Open Library ↗</a></p>` : ''}</div></div>
      <div class="bk-status">${TABS.map(([k, n]) => `<label><input type="radio" name="status" value="${k}"${b.status === k ? ' checked' : ''}> ${esc(n)}</label>`).join('')}</div>
      <div class="bk-rate" role="radiogroup" aria-label="Rating">${[1, 2, 3, 4, 5].map((n) => `<button type="button" class="bk-star${b.rating >= n ? ' on' : ''}" data-rate="${n}" aria-label="${n} star${n > 1 ? 's' : ''}">★</button>`).join('')}</div>
      <div class="bk-fields">
        <label class="field">Page<input name="progress" type="number" min="0" inputmode="numeric" value="${b.progress ?? ''}"></label>
        <label class="field">of<input name="pages" type="number" min="1" inputmode="numeric" value="${b.pages ?? ''}"></label>
        <label class="field">Started<input name="started" type="date" value="${esc(b.started || '')}"></label>
        <label class="field">Finished<input name="finished" type="date" value="${esc(b.finished || '')}"></label>
      </div>
      <label class="field">Notes and highlights<textarea name="notes" rows="6">${esc(b.notes || '')}</textarea></label>
      <div class="de-dialog-actions"><button type="button" class="btn danger" data-del>Remove</button><span class="spacer"></span><button type="button" class="btn" data-cancel>Cancel</button><button class="btn primary" value="save">Save</button></div>
      </form></dialog>`);
    document.body.append(d);
    let rating = b.rating || null;
    d.addEventListener('click', async (e) => {
      const s = e.target.closest('[data-rate]');
      if (s) { const n = +s.dataset.rate; rating = rating === n ? null : n; $$('.bk-star', d).forEach((x) => x.classList.toggle('on', rating >= +x.dataset.rate)); return; }
      if (e.target.closest('[data-cancel]')) d.close();
      if (e.target.closest('[data-del]')) {
        if (!(await confirmDialog('Remove this book?', `"${b.title}" and its notes will be gone.`, { ok: 'Remove', danger: true }))) return;
        d.close();
        try { await api('DELETE', `/api/v1/books/${b.id}`); data.books = data.books.filter((x) => x.id !== b.id); save(); draw(); toast('Removed'); } catch (err) { toast(err.message || 'Could not remove it'); }
      }
    });
    d.addEventListener('close', async () => {
      const ok = d.returnValue === 'save';
      const f = d.querySelector('form');
      const v = (n) => f.elements[n].value;
      d.remove();
      if (!ok) return;
      const change = { status: f.querySelector('input[name=status]:checked').value, rating, progress: v('progress') === '' ? null : +v('progress'), pages: v('pages') === '' ? null : +v('pages'), started: v('started') || null, finished: v('finished') || null, notes: v('notes') };
      try {
        const r = await api('PATCH', `/api/v1/books/${b.id}`, change);
        data.books = data.books.map((x) => (x.id === b.id ? { ...x, ...r.book } : x));
        if (r.book.status !== tab) tab = r.book.status;
        save(); draw();
        if (r.book.status === 'read' && b.status !== 'read') toast(`Finished: ${r.book.title} 🎉`);
      } catch (err) { toast(err.message || 'Could not save'); }
    });
    d.showModal();
  }

  async function setGoal() {
    const cur = (data.goals || {})[year] || '';
    const v = await promptDialog(`Books to read in ${year}`, { value: String(cur), placeholder: 'e.g. 24 (0 to remove)', ok: 'Save' });
    if (v == null) return;
    try { const r = await api('PUT', '/api/v1/books/goal', { year: +year, goal: Math.max(0, Math.round(Number(v) || 0)) }); data.goals = r.goals; save(); draw(); } catch (err) { toast(err.message || 'Could not save the goal'); }
  }
  function moreMenu() {
    const d = h(`<dialog class="de-dialog"><form method="dialog"><h2>Import and export</h2>
      <p class="small">Goodreads: My Books › Import and export › Export library, then choose the CSV here. Books already on the shelf are skipped.</p>
      <p><label class="btn">Import Goodreads CSV<input type="file" accept=".csv,text/csv" hidden data-file></label></p>
      <p><button type="button" class="btn" data-export>Export CSV</button></p>
      <div class="de-dialog-actions"><button type="button" class="btn" data-cancel>Close</button></div></form></dialog>`);
    document.body.append(d);
    d.addEventListener('click', (e) => {
      if (e.target.closest('[data-cancel]')) d.close();
      if (e.target.closest('[data-export]')) {
        const a = document.createElement('a');
        a.href = URL.createObjectURL(new Blob([toCsv(data.books || [])], { type: 'text/csv' }));
        a.download = `bookshelf-${todayIso()}.csv`; a.click();
        setTimeout(() => URL.revokeObjectURL(a.href), 5000);
      }
    });
    $('[data-file]', d).addEventListener('change', async (e) => {
      const file = e.target.files[0];
      if (!file) return;
      try {
        const list = fromGoodreads(await file.text());
        d.close();
        toast(`Importing ${list.length} books…`);
        const r = await api('POST', '/api/v1/books/import', { books: list });
        toast(`Added ${r.added} books${r.skipped ? `, skipped ${r.skipped} already here` : ''}`);
        load();
      } catch (err) { toast(err.message || 'Import failed'); }
    });
    d.addEventListener('close', () => d.remove());
    d.showModal();
  }

  const onClick = (e) => {
    const t = e.target.closest('[data-tab]');
    if (t) { tab = t.dataset.tab; sessionStorage.setItem('dogear:books:tab', tab); draw(); return; }
    const a = e.target.closest('[data-act]');
    if (!a) return;
    if (a.dataset.act === 'bk-add') addDialog();
    else if (a.dataset.act === 'bk-goal') setGoal();
    else if (a.dataset.act === 'bk-more') moreMenu();
    else if (a.dataset.act === 'bk-open') detail(a.closest('[data-id]').dataset.id);
  };
  page.addEventListener('click', onClick);
  if (data) draw(); else page.innerHTML = '<p class="muted">Loading…</p>';
  load();
  return () => { alive = false; page.removeEventListener('click', onClick); };
}
