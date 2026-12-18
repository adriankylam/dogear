// Bookshelf (src/books.js, public/assets/books.js) and rain on outdoor tasks.
import test from 'node:test';
import assert from 'node:assert/strict';
import { freshEnv, client } from './helpers.js';
import { cleanBook, shapeSearch } from '../src/books.js';

test('add, change, finish and remove a book; dates fill themselves', async () => {
  const api = client(freshEnv());
  let r = await api('POST', '/api/v1/books', { title: '  The Hobbit ', authors: ['J. R. R. Tolkien'], ol_key: '/works/OL262758W', cover_id: 12345, pages: 310, status: 'reading', isbn: '978-0-261-10221-7' });
  assert.equal(r.status, 201);
  const b = r.data.book;
  assert.deepEqual([b.title, b.authors, b.isbn, b.status], ['The Hobbit', 'J. R. R. Tolkien', '9780261102217', 'reading']);
  assert.match(b.started, /^\d{4}-\d\d-\d\d$/);
  r = await api('PATCH', `/api/v1/books/${b.id}`, { progress: 120, rating: 9 });
  assert.equal(r.data.book.progress, 120);
  assert.equal(r.data.book.rating, null, 'ratings are 1 to 5');
  r = await api('PATCH', `/api/v1/books/${b.id}`, { status: 'read', rating: 5 });
  assert.equal(r.data.book.progress, 310);
  assert.match(r.data.book.finished, /^\d{4}-\d\d-\d\d$/);
  r = await api('GET', '/api/v1/books');
  assert.equal(r.data.books.length, 1);
  assert.equal(r.data.books[0].rating, 5);
  assert.equal((await api('POST', '/api/v1/books', { title: '' })).status, 400);
  assert.equal((await api('DELETE', `/api/v1/books/${b.id}`)).status, 200);
  assert.equal((await api('DELETE', `/api/v1/books/${b.id}`)).status, 404);
});

test('import skips books already on the shelf; goals per year', async () => {
  const api = client(freshEnv());
  await api('POST', '/api/v1/books', { title: 'Dune', authors: 'Frank Herbert' });
  const r = await api('POST', '/api/v1/books/import', { books: [{ title: 'Dune', authors: 'Frank Herbert, Someone' }, { title: 'Emma', authors: 'Jane Austen', status: 'read', finished: '2026-03-01', rating: 4 }, { title: 'Emma', authors: 'Jane Austen' }, null, { title: '' }] });
  assert.deepEqual(r.data, { added: 1, skipped: 4 });
  let g = await api('PUT', '/api/v1/books/goal', { year: 2026, goal: 24 });
  assert.deepEqual(g.data.goals, { 2026: 24 });
  g = await api('PUT', '/api/v1/books/goal', { year: 2026, goal: 0 });
  assert.deepEqual(g.data.goals, {});
  assert.deepEqual((await api('GET', '/api/v1/books')).data.goals, {});
});

test('cleanBook and Open Library search results', () => {
  const b = cleanBook({ title: 'X', status: 'bogus', started: 'yesterday', year: '1999', ol_key: 'javascript:alert(1)' });
  assert.deepEqual([b.status, b.started, b.year, b.ol_key], ['want', null, 1999, null]);
  const s = shapeSearch({ docs: [{ key: '/works/OL1W', title: 'A', author_name: ['B', 'C', 'D', 'E'], first_publish_year: 2001, cover_i: 77, isbn: ['0123456789', '9780123456786'] }, { title: '' }] });
  assert.deepEqual(s, [{ ol_key: '/works/OL1W', title: 'A', authors: 'B, C, D', year: 2001, cover_id: 77, pages: null, isbn: '9780123456786' }]);
});

test('rain for the next days comes from the Home weather', async () => {
  const realFetch = globalThis.fetch;
  globalThis.fetch = async () => new Response(JSON.stringify({ current: { temperature_2m: 20, weather_code: 61, is_day: 1, time: '2026-12-18T10:00' }, daily: { time: ['2026-12-18', '2026-12-19'], temperature_2m_max: [24, 22], temperature_2m_min: [12, 11], precipitation_probability_max: [70, 10], weather_code: [61, 1] }, hourly: { time: [] } }));
  try {
    const r = await client(freshEnv())('GET', '/api/v1/hub/rain');
    assert.equal(r.status, 200);
    assert.deepEqual(r.data.days.map((d) => [d.date, d.rain]), [['2026-12-18', 70], ['2026-12-19', 10]]);
  } finally { globalThis.fetch = realFetch; }
});
