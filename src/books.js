// Bookshelf (owner only, like Home and Feeds: /api/v1/books is not in worker.js MEMBER_PATHS):
// a private reading log. Books come from Open Library (search, covers; free, no key) or are
// typed in; Goodreads' CSV export can be imported. One `books` row per book (migration 12);
// yearly goals live in meta 'books:goals' ({ "2026": 24 }).
//
//   GET    /api/v1/books               { books, goals }
//   GET    /api/v1/books/search?q=     Open Library search, top 12 (cached a day)
//   POST   /api/v1/books               add one (fields below)
//   PATCH  /api/v1/books/:id           change any field
//   DELETE /api/v1/books/:id
//   POST   /api/v1/books/import        { books: [...] } up to 2000; skips ones already there (title + author)
//   PUT    /api/v1/books/goal          { year, goal }  (0 removes)
import { json, error } from './lib/http.js';

export const BOOK_LIMITS = { books: 5000, import: 2000, title: 300, authors: 300, notes: 20000 };
export const STATUSES = ['want', 'reading', 'read', 'dnf'];
const DAY = /^\d{4}-\d{2}-\d{2}$/;
const COLS = 'id, ol_key, title, authors, cover_id, isbn, year, pages, status, rating, progress, started, finished, notes, created_at, updated_at';

async function body(req) { try { return await req.json(); } catch { return null; } }
const str = (v, max) => String(v == null ? '' : v).replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, '').trim().slice(0, max);
const int = (v, lo, hi) => { const n = Math.round(Number(v)); return Number.isFinite(n) && n >= lo && n <= hi ? n : null; };
const newId = () => `bk_${[...crypto.getRandomValues(new Uint8Array(10))].map((b) => b.toString(36).padStart(2, '0')).join('').slice(0, 16)}`;

// A clean book from what was sent. `base` is the stored book when changing one.
export function cleanBook(b, base = null) {
  const out = base ? { ...base } : { ol_key: null, title: '', authors: '', cover_id: null, isbn: null, year: null, pages: null, status: 'want', rating: null, progress: null, started: null, finished: null, notes: '' };
  const has = (k) => Object.prototype.hasOwnProperty.call(b, k);
  if (has('title')) out.title = str(b.title, BOOK_LIMITS.title);
  if (has('authors')) out.authors = str(Array.isArray(b.authors) ? b.authors.join(', ') : b.authors, BOOK_LIMITS.authors);
  if (has('ol_key')) out.ol_key = /^\/works\/OL\d+W$/.test(String(b.ol_key || '')) ? b.ol_key : null;
  if (has('cover_id')) out.cover_id = int(b.cover_id, 1, 1e10);
  if (has('isbn')) { const i = String(b.isbn || '').replace(/[^0-9X]/gi, '').toUpperCase(); out.isbn = i.length === 10 || i.length === 13 ? i : null; }
  if (has('year')) out.year = int(b.year, -3000, 3000);
  if (has('pages')) out.pages = int(b.pages, 1, 100000);
  if (has('status')) out.status = STATUSES.includes(b.status) ? b.status : out.status;
  if (has('rating')) out.rating = int(b.rating, 1, 5);
  if (has('progress')) out.progress = int(b.progress, 0, 100000);
  if (has('started')) out.started = DAY.test(String(b.started || '')) ? b.started : null;
  if (has('finished')) out.finished = DAY.test(String(b.finished || '')) ? b.finished : null;
  if (has('notes')) out.notes = String(b.notes == null ? '' : b.notes).slice(0, BOOK_LIMITS.notes);
  return out;
}

// Open Library search.json -> the few fields the shelf uses.
export function shapeSearch(j) {
  return ((j && j.docs) || []).slice(0, 12).map((d) => ({
    ol_key: /^\/works\/OL\d+W$/.test(d.key || '') ? d.key : null,
    title: str(d.title, BOOK_LIMITS.title),
    authors: str((d.author_name || []).slice(0, 3).join(', '), BOOK_LIMITS.authors),
    year: int(d.first_publish_year, -3000, 3000),
    cover_id: int(d.cover_i, 1, 1e10),
    pages: int(d.number_of_pages_median, 1, 100000),
    isbn: ((d.isbn || []).find((i) => /^97[89]\d{10}$/.test(i)) || (d.isbn || [])[0] || null),
  })).filter((d) => d.title);
}

const dupKey = (b) => `${String(b.title || '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim()}|${String(b.authors || '').split(',')[0].toLowerCase().replace(/[^a-z]+/g, '')}`;

async function readGoals(db) {
  const row = await db.prepare(`SELECT value FROM meta WHERE key = 'books:goals'`).first();
  try { return row ? JSON.parse(row.value) || {} : {}; } catch { return {}; }
}

function insert(db, b, now) {
  return db.prepare(`INSERT INTO books (${COLS}) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
    .bind(b.id, b.ol_key, b.title, b.authors, b.cover_id, b.isbn, b.year, b.pages, b.status, b.rating, b.progress, b.started, b.finished, b.notes, now, now);
}

// A finished book gets today's date if none was given; starting one sets started.
function datesFor(b, before, today) {
  if (b.status === 'read' && !b.finished && (!before || before.status !== 'read')) b.finished = today;
  if (b.status === 'reading' && !b.started) b.started = today;
  if (b.status === 'read' && b.pages && (b.progress == null || b.progress < b.pages)) b.progress = b.pages;
  return b;
}
const todayIn = (t = Date.now()) => new Intl.DateTimeFormat('en-CA', { timeZone: 'Australia/Melbourne' }).format(new Date(t));

export const bookRoutes = {
  'GET /api/v1/books': async (req, env) => {
    const { results } = await env.DB.prepare(`SELECT ${COLS} FROM books ORDER BY updated_at DESC LIMIT ${BOOK_LIMITS.books}`).all();
    return json({ books: results, goals: await readGoals(env.DB) });
  },
  'GET /api/v1/books/search': async (req, env, ctx, p, url) => {
    const q = str(url.searchParams.get('q'), 200);
    if (q.length < 2) return json({ results: [] });
    const isbn = q.replace(/[-\s]/g, '');
    const qs = /^(97[89])?\d{9}[\dX]$/i.test(isbn) ? `isbn=${isbn}` : `q=${encodeURIComponent(q)}`;
    let res;
    try {
      res = await fetch(`https://openlibrary.org/search.json?${qs}&limit=12&fields=key,title,author_name,first_publish_year,cover_i,number_of_pages_median,isbn`, {
        headers: { accept: 'application/json', 'user-agent': 'Dogear bookshelf (personal, low volume)' }, cf: { cacheTtl: 86400, cacheEverything: true },
      });
    } catch { return error(502, 'unreachable', 'Open Library is not answering'); }
    if (!res.ok) return error(502, 'unavailable', `Open Library said ${res.status}`);
    return json({ results: shapeSearch(await res.json()) });
  },
  'POST /api/v1/books': async (req, env) => {
    const b = await body(req);
    if (!b) return error(400, 'bad_request', 'Send the book as JSON');
    const book = datesFor({ ...cleanBook(b), id: newId() }, null, todayIn());
    if (!book.title) return error(400, 'bad_request', 'A book needs a title');
    const now = Date.now();
    await insert(env.DB, book, now).run();
    return json({ book: { ...book, created_at: now, updated_at: now } }, { status: 201 });
  },
  'PATCH /api/v1/books/:id': async (req, env, ctx, { id }) => {
    const b = await body(req);
    if (!b) return error(400, 'bad_request', 'Send the changes as JSON');
    const before = await env.DB.prepare(`SELECT ${COLS} FROM books WHERE id = ?`).bind(id).first();
    if (!before) return error(404, 'not_found', 'No such book');
    const book = datesFor(cleanBook(b, before), before, todayIn());
    if (!book.title) return error(400, 'bad_request', 'A book needs a title');
    const now = Date.now();
    await env.DB.prepare(`UPDATE books SET ol_key = ?, title = ?, authors = ?, cover_id = ?, isbn = ?, year = ?, pages = ?, status = ?, rating = ?, progress = ?, started = ?, finished = ?, notes = ?, updated_at = ? WHERE id = ?`)
      .bind(book.ol_key, book.title, book.authors, book.cover_id, book.isbn, book.year, book.pages, book.status, book.rating, book.progress, book.started, book.finished, book.notes, now, id).run();
    return json({ book: { ...book, updated_at: now } });
  },
  'DELETE /api/v1/books/:id': async (req, env, ctx, { id }) => {
    const r = await env.DB.prepare(`DELETE FROM books WHERE id = ?`).bind(id).run();
    if (!r.meta || !r.meta.changes) return error(404, 'not_found', 'No such book');
    return json({ ok: true });
  },
  'POST /api/v1/books/import': async (req, env) => {
    const b = await body(req);
    const list = b && Array.isArray(b.books) ? b.books.slice(0, BOOK_LIMITS.import) : null;
    if (!list) return error(400, 'bad_request', 'Send { books: [...] }');
    const { results } = await env.DB.prepare(`SELECT title, authors FROM books LIMIT ${BOOK_LIMITS.books}`).all();
    const seen = new Set(results.map(dupKey));
    const now = Date.now();
    const add = [];
    let skipped = 0;
    for (const raw of list) {
      if (!raw || typeof raw !== 'object') { skipped++; continue; }
      const book = { ...cleanBook(raw), id: newId() };
      const k = dupKey(book);
      if (!book.title || seen.has(k) || seen.size >= BOOK_LIMITS.books) { skipped++; continue; }
      seen.add(k);
      add.push(book);
    }
    for (let i = 0; i < add.length; i += 50) await env.DB.batch(add.slice(i, i + 50).map((x) => insert(env.DB, x, now)));
    return json({ added: add.length, skipped });
  },
  'PUT /api/v1/books/goal': async (req, env) => {
    const b = await body(req);
    const year = int(b && b.year, 1900, 2200);
    const goal = int(b && b.goal, 0, 10000);
    if (year == null || goal == null) return error(400, 'bad_request', 'Send { year, goal }');
    const goals = await readGoals(env.DB);
    if (goal) goals[year] = goal; else delete goals[year];
    await env.DB.prepare(`INSERT INTO meta (key, value) VALUES ('books:goals', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value`).bind(JSON.stringify(goals)).run();
    return json({ goals });
  },
};
