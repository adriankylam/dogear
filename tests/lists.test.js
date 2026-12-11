import test from 'node:test';
import assert from 'node:assert/strict';
import { freshEnv, client } from './helpers.js';
import { handle } from '../src/worker.js';
import { applyOps } from '../src/lists.js';

// A visitor's browser: no Access, same-origin page on the site.
function visitor(env) {
  return async (method, path, body, headers = {}) => {
    const init = { method, headers: { 'x-dogear': '1', origin: 'https://dogear.example', ...headers } };
    if (body !== undefined) { init.body = JSON.stringify(body); init.headers['content-type'] = 'application/json'; }
    const res = await handle(new Request(`https://dogear.example${path}`, init), env, {});
    return { status: res.status, data: await res.json().catch(() => null) };
  };
}

const content = [
  { id: 'h1', type: 'h2', text: 'Fruit' },
  { id: 't1', type: 'todo', text: 'Apples', checked: false },
  { id: 'p1', type: 'p', text: 'Note: <b>organic</b>' },
];

test('shopping list shared for editing', async () => {
  const env = freshEnv();
  const owner = client(env);
  await owner('POST', '/api/v1/pages', { id: 'listpage001', title: 'Shopping', content });
  let r = await owner('PATCH', '/api/v1/pages/listpage001', { edit: true });
  const key = r.data.edit_key;
  assert.match(key, /^[A-Za-z0-9]{24}$/);
  const v = visitor(env);
  r = await v('GET', `/api/public/list/${key}`);
  assert.equal(r.status, 200);
  assert.equal(r.data.list.title, 'Shopping');
  assert.equal(r.data.list.blocks.length, 3);

  r = await v('POST', `/api/public/list/${key}/ops`, { ops: [
    { op: 'add', text: 'Milk <script>' },
    { op: 'check', id: 't1', checked: true },
  ] });
  assert.equal(r.status, 200);
  const items = r.data.list.blocks.filter((b) => b.type === 'todo');
  assert.deepEqual(items.map((b) => [b.text, b.checked]), [['Apples', true], ['Milk &lt;script&gt;', false]]);

  // Only to-dos can be changed.
  r = await v('POST', `/api/public/list/${key}/ops`, { ops: [{ op: 'delete', id: 'p1' }] });
  assert.equal(r.status, 400);
  // Cross-site posts are refused.
  r = await v('POST', `/api/public/list/${key}/ops`, { ops: [{ op: 'add', text: 'x' }] }, { origin: 'https://evil.test' });
  assert.equal(r.status, 403);

  // The owner sees the change (search too), and a version was kept in history.
  r = await owner('GET', '/api/v1/pages/listpage001');
  assert.ok(r.data.page.content.some((b) => b.text === 'Milk &lt;script&gt;'));
  r = await owner('GET', '/api/v1/search?q=milk');
  assert.equal(r.data.results.length, 1);
  r = await owner('GET', '/api/v1/pages/listpage001/history');
  assert.ok(r.data.versions.length >= 1);

  // Turning it off locks visitors out at once.
  await owner('PATCH', '/api/v1/pages/listpage001', { edit: false });
  r = await v('GET', `/api/public/list/${key}`);
  assert.equal(r.status, 404);
  // The read-only share key doesn't open the list either.
  r = await owner('PATCH', '/api/v1/pages/listpage001', { share: true });
  r = await v('GET', `/api/public/list/${r.data.share_key}`);
  assert.equal(r.status, 404);
});

test('list edits', () => {
  let { blocks } = applyOps(content, [{ op: 'add', text: 'Pears', after: 'h1' }, { op: 'edit', id: 't1', text: 'Green apples' }]);
  assert.deepEqual(blocks.map((b) => b.id === 't1' ? b.text : b.type), ['h2', 'todo', 'Green apples', 'p']);
  ({ blocks } = applyOps(blocks, [{ op: 'delete', id: 't1' }, { op: 'delete', id: 't1' }]));
  assert.equal(blocks.filter((b) => b.type === 'todo').length, 1);
  assert.ok(applyOps(content, [{ op: 'fly', id: 't1' }]).err);
  // Adding with no to-dos yet goes to the end.
  ({ blocks } = applyOps([{ id: 'a', type: 'p', text: 'x' }], [{ op: 'add', text: 'Bread' }]));
  assert.equal(blocks[1].text, 'Bread');
});
