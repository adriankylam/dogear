import test from 'node:test';
import assert from 'node:assert/strict';
import { freshEnv, client } from './helpers.js';
import { handle } from '../src/worker.js';

const P = (id) => `page${id}abcd`;

test('create, tree and delta sync', async () => {
  const env = freshEnv();
  const api = client(env);
  let r = await api('POST', '/api/v1/pages', { id: P(1), title: 'Home', content: [{ id: 'b1', type: 'p', text: 'Hello <b>world</b>' }] });
  assert.equal(r.status, 201);
  r = await api('POST', '/api/v1/pages', { id: P(2), parent_id: P(1), title: 'Child', pos: 'a1' });
  assert.equal(r.status, 201);
  r = await api('GET', '/api/v1/tree');
  assert.equal(r.data.pages.length, 2);
  assert.equal(r.data.totals.pages, 2);
  assert.ok(!('content' in r.data.pages[0]));
  const since = r.data.now + 5000;
  r = await api('GET', `/api/v1/tree?since=${since}`);
  assert.equal(r.data.pages.length, 0);
  r = await api('GET', `/api/v1/pages/${P(1)}`);
  assert.equal(r.data.page.content[0].text, 'Hello <b>world</b>');
});

test('patch, conflicts, links, history and search', async () => {
  const env = freshEnv();
  const api = client(env);
  await api('POST', '/api/v1/pages', { id: P(1), title: 'Recipes' });
  await api('POST', '/api/v1/pages', { id: P(2), title: 'Pancakes' });
  let r = await api('PATCH', `/api/v1/pages/${P(2)}`, { base_rev: 1, content: [{ id: 'x', type: 'p', text: `See <a data-page="${P(1)}">Recipes</a> and buttermilk` }] });
  assert.equal(r.status, 200);
  assert.equal(r.data.rev, 2);
  r = await api('PATCH', `/api/v1/pages/${P(2)}`, { base_rev: 1, content: [] });
  assert.equal(r.status, 409);
  assert.equal(r.data.page.rev, 2);
  r = await api('GET', `/api/v1/pages/${P(1)}`);
  assert.deepEqual(r.data.backlinks.map((b) => b.id), [P(2)]);
  r = await api('GET', `/api/v1/pages/${P(2)}/history`);
  assert.equal(r.data.versions.length, 1);
  r = await api('GET', '/api/v1/search?q=butter');
  assert.equal(r.data.results[0].id, P(2));
  r = await api('PATCH', `/api/v1/pages/${P(1)}`, { parent_id: P(2) });
  assert.equal(r.status, 200);
  r = await api('PATCH', `/api/v1/pages/${P(2)}`, { parent_id: P(1) });
  assert.equal(r.status, 400, 'no loops');
});

test('trash, restore and delete forever', async () => {
  const env = freshEnv();
  const api = client(env);
  await api('POST', '/api/v1/pages/batch', { pages: [{ id: P(1), title: 'A' }, { id: P(2), parent_id: P(1), title: 'B' }, { id: P(3), parent_id: P(2), title: 'C' }] });
  let r = await api('POST', `/api/v1/pages/${P(1)}/trash`);
  assert.equal(r.data.trashed, 3);
  r = await api('GET', '/api/v1/tree');
  assert.ok(r.data.pages.every((p) => p.trashed_at));
  assert.equal(r.data.pages.filter((p) => p.trash_root).length, 1);
  r = await api('POST', `/api/v1/pages/${P(1)}/restore`);
  r = await api('GET', '/api/v1/tree');
  assert.ok(r.data.pages.every((p) => !p.trashed_at));
  r = await api('DELETE', `/api/v1/pages/${P(1)}`);
  assert.equal(r.status, 409);
  await api('POST', `/api/v1/pages/${P(2)}/trash`);
  const before = Date.now() - 10;
  r = await api('DELETE', `/api/v1/pages/${P(2)}`);
  assert.equal(r.data.deleted, 2);
  r = await api('GET', `/api/v1/tree?since=${before}`);
  assert.deepEqual(r.data.gone.sort(), [P(2), P(3)].sort());
  assert.equal(r.data.totals.pages, 1);
});

test('sharing: public page reads one row, unshare closes it', async () => {
  const env = freshEnv();
  const api = client(env);
  await api('POST', '/api/v1/pages', { id: P(1), title: 'Trip', content: [{ id: 'b', type: 'p', text: 'Day 1' }] });
  let r = await api('PATCH', `/api/v1/pages/${P(1)}`, { share: true });
  const key = r.data.share_key;
  assert.match(key, /^[A-Za-z0-9]{24}$/);
  const anon = async (path) => { const res = await handle(new Request('https://x.test' + path), { ...env, DEV_EMAIL: undefined }, {}); return { status: res.status, data: await res.json() }; };
  r = await anon(`/api/public/${key}`);
  assert.equal(r.status, 200);
  assert.equal(r.data.page.title, 'Trip');
  assert.ok(!('id' in r.data.page));
  r = await anon('/api/v1/tree');
  assert.equal(r.status, 401);
  await api('PATCH', `/api/v1/pages/${P(1)}`, { share: false });
  r = await anon(`/api/public/${key}`);
  assert.equal(r.status, 404);
});

test('files: upload, serve, public only through its shared page', async () => {
  const env = freshEnv();
  const api = client(env);
  await api('POST', '/api/v1/pages', { id: P(1), title: 'Pics' });
  const png = new Uint8Array([137, 80, 78, 71, 1, 2, 3]);
  let r = await api('POST', `/api/v1/files?page=${P(1)}&name=a.png`, png, { 'content-type': 'image/png' });
  assert.equal(r.status, 201);
  const key = r.data.file.key;
  r = await api('GET', `/api/v1/files/${key}`);
  assert.equal(r.status, 200);
  assert.equal(r.headers.get('content-type'), 'image/png');
  r = await api('POST', `/api/v1/files?page=${P(1)}&name=x.svg`, new Uint8Array([60, 115]), { 'content-type': 'image/svg+xml' });
  const svg = r.data.file.key;
  r = await api('GET', `/api/v1/files/${svg}`);
  assert.equal(r.headers.get('content-type'), 'application/octet-stream');
  assert.match(r.headers.get('content-disposition'), /^attachment/);
  // delete forever removes the bytes
  await api('POST', `/api/v1/pages/${P(1)}/trash`);
  await api('DELETE', `/api/v1/pages/${P(1)}`);
  assert.equal(env.FILES.store.size, 0);
});

test('write guard and service token', async () => {
  const env = freshEnv();
  const api = client(env);
  let r = await api('POST', '/api/v1/pages', { title: 'x' }, { 'x-dogear': '' });
  assert.equal(r.status, 403);
  r = await api('POST', '/api/v1/pages', { title: 'x' }, { origin: 'https://evil.test' });
  assert.equal(r.status, 403);
  r = await api('GET', '/api/v1/health');
  assert.equal(r.data.ok, true);
});

test('contents in batches for the offline copy', async () => {
  const env = freshEnv();
  const api = client(env);
  await api('POST', '/api/v1/pages', { id: P(1), title: 'A', content: [{ id: 'b', type: 'p', text: 'one' }] });
  await api('POST', '/api/v1/pages', { id: P(2), title: 'B' });
  const r = await api('POST', '/api/v1/contents', { ids: [P(1), P(2), 'not an id!'] });
  assert.equal(r.status, 200);
  assert.equal(r.data.pages.length, 2);
  assert.equal(r.data.pages.find((p) => p.id === P(1)).content[0].text, 'one');
  const many = await api('POST', '/api/v1/contents', { ids: Array.from({ length: 51 }, (_, i) => P(i + 100)) });
  assert.equal(many.status, 400);
});
