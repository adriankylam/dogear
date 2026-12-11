import test from 'node:test';
import assert from 'node:assert/strict';
import { freshEnv, client } from './helpers.js';
import { leashToPages, positions } from '../src/park.js';

// Park's ParkDogear entrypoint, as Dogear's binding sees it.
function fakePark(over = {}) {
  const calls = [];
  const park = {
    calls,
    async newYap(a) { calls.push(['newYap', a]); return { ok: true, id: 'Y'.repeat(22), title: a.title, url: 'https://park.adrianlam.com/yap/#Y.K' }; },
    async leashBoards() { return { ok: true, boards: [{ id: 'L'.repeat(22), title: 'Groceries' }] }; },
    async leashBoard({ id }) {
      if (id !== 'L'.repeat(22)) return { ok: false, code: 'missing', error: 'No such board', status: 404 };
      return {
        ok: true, id, title: 'Groceries', labels: 6,
        lists: [{ id: 'list100', o: 1000, title: 'To do' }, { id: 'list300', o: 3000, title: 'Done' }],
        cards: [
          { id: 'c2', list: 'list300', o: 1, text: 'Bread', notes: '', done: true, due: null, label: null, who: '' },
          { id: 'c1', list: 'list100', o: 2, text: 'Milk <2L>\nfull cream', notes: 'Ask Sam', done: false, due: '2026-12-20', label: 2, who: 'Ana' },
        ],
      };
    },
    async shareFile(a) { calls.push(['shareFile', { ...a, bytes: a.bytes.length }]); return { ok: true, id: 'B'.repeat(22), url: 'https://park.adrianlam.com/bone/#B', expires: 1 }; },
    ...over,
  };
  return park;
}

test('without the PARK binding the routes say Park is not set up', async () => {
  const api = client(freshEnv());
  for (const [m, p] of [['POST', '/api/v1/park/yap'], ['GET', '/api/v1/park/leash'], ['POST', `/api/v1/park/leash/${'L'.repeat(22)}/import`], ['POST', '/api/v1/files/abcdefgh/bone']]) {
    const r = await api(m, p, m === 'POST' ? {} : undefined);
    assert.equal(r.status, 503, p);
    assert.equal(r.data.code, 'not_set_up');
  }
});

test('a page goes to a Yap pad', async () => {
  const PARK = fakePark();
  const api = client(freshEnv({ PARK }));
  const r = await api('POST', '/api/v1/park/yap', { title: 'Trip', text: '# Trip' });
  assert.equal(r.status, 201);
  assert.equal(r.data.url, 'https://park.adrianlam.com/yap/#Y.K');
  assert.deepEqual(PARK.calls[0], ['newYap', { title: 'Trip', text: '# Trip' }]);
});

test('Park errors and an unreachable Park come back as clear errors', async () => {
  const api = client(freshEnv({ PARK: fakePark({
    newYap: async () => ({ ok: false, code: 'boards', error: 'You have the most boards allowed', status: 409 }),
    leashBoards: async () => { throw new Error('boom'); },
  }) }));
  const a = await api('POST', '/api/v1/park/yap', { text: 'x' });
  assert.deepEqual([a.status, a.data.code], [409, 'boards']);
  const b = await api('GET', '/api/v1/park/leash');
  assert.deepEqual([b.status, b.data.code], [502, 'park_unreachable']);
});

test('a Leash board is imported as a database with a board view', async () => {
  const api = client(freshEnv({ PARK: fakePark() }));
  const list = await api('GET', '/api/v1/park/leash');
  assert.deepEqual(list.data.boards.map((b) => b.title), ['Groceries']);
  const r = await api('POST', `/api/v1/park/leash/${'L'.repeat(22)}/import`, {});
  assert.equal(r.status, 201, JSON.stringify(r.data));
  assert.equal(r.data.rows, 2);
  const tree = await api('GET', '/api/v1/tree');
  const db = tree.data.pages.find((p) => p.id === r.data.page.id);
  assert.equal(db.kind, 'db');
  assert.equal(db.title, 'Groceries');
  assert.equal(db.schema.views[0].type, 'board');
  const status = db.schema.props.find((p) => p.type === 'status');
  assert.deepEqual(status.options.map((o) => o.name), ['To do', 'Done']);
  const rows = tree.data.pages.filter((p) => p.parent_id === db.id).sort((a, b) => (a.pos < b.pos ? -1 : 1));
  assert.deepEqual(rows.map((x) => x.title), ['Milk <2L>', 'Bread'], 'grouped by list, in order');
  const milk = rows[0];
  assert.equal(milk.props.pDue, '2026-12-20');
  assert.equal(milk.props.pWho, 'Ana');
  assert.equal(milk.props.pList, status.options[0].id);
  const page = await api('GET', `/api/v1/pages/${milk.id}`);
  assert.deepEqual(page.data.page.content.map((b) => b.text), ['full cream', '', 'Ask Sam']);
  assert.equal(rows[1].props.pDone, true);
  const missing = await api('POST', `/api/v1/park/leash/${'X'.repeat(22)}/import`, {});
  assert.equal(missing.status, 404);
});

test('card text is escaped in rows and positions sort in order', () => {
  const pages = leashToPages({ title: 'B', lists: [{ id: 'l', o: 1, title: 'A' }], cards: [{ id: 'c', list: 'l', o: 1, text: 'x\n<script>', notes: '' }] }, { newKey: (() => { let n = 0; return () => `k${String(n++).padStart(8, '0')}`; })() });
  assert.equal(pages[1].content[0].text, '&lt;script&gt;');
  const p = positions(300);
  assert.deepEqual([...p].sort(), p);
});

test('a file becomes a Bone link', async () => {
  const PARK = fakePark();
  const env = freshEnv({ PARK });
  const api = client(env);
  const page = await api('POST', '/api/v1/pages', { title: 'P' });
  const up = await api('POST', `/api/v1/files?page=${page.data.page.id}&name=plan.pdf`, new Uint8Array([1, 2, 3]), { 'content-type': 'application/pdf' });
  assert.equal(up.status, 201);
  const r = await api('POST', `/api/v1/files/${up.data.file.key}/bone`, {});
  assert.equal(r.status, 201, JSON.stringify(r.data));
  assert.equal(r.data.url, 'https://park.adrianlam.com/bone/#B');
  assert.deepEqual(PARK.calls[0], ['shareFile', { title: 'plan.pdf', name: 'plan.pdf', type: 'application/pdf', bytes: 3, days: 30 }]);
  const none = await api('POST', '/api/v1/files/nosuchfile1/bone', {});
  assert.equal(none.status, 404);
});

test('Kennel\'s cost guard pauses new uploads only, and Dogear carries on if Kennel is away', async () => {
  const { resetGuardCache } = await import('../src/lib/guard.js');
  resetGuardCache();
  const until = new Date(Date.now() + 3600_000).toISOString();
  const api = client(freshEnv({ GUARD: { flags: async () => ({ 'dogear:uploads': { until, reason: 'R2 writes at 85%', by: 'auto' } }) } }));
  const page = await api('POST', '/api/v1/pages', { title: 'P' });
  assert.equal(page.status, 201, 'writing still works');
  const up = await api('POST', `/api/v1/files?page=${page.data.page.id}&name=a.png`, new Uint8Array([1]), { 'content-type': 'image/png' });
  assert.equal(up.status, 503);
  assert.equal(up.data.code, 'paused');
  assert.ok(Number(up.headers.get('retry-after')) > 0);
  resetGuardCache();
  const away = client(freshEnv({ GUARD: { flags: async () => { throw new Error('no kennel'); } } }));
  const p2 = await away('POST', '/api/v1/pages', { title: 'P' });
  const ok = await away('POST', `/api/v1/files?page=${p2.data.page.id}&name=a.png`, new Uint8Array([1]), { 'content-type': 'image/png' });
  assert.equal(ok.status, 201);
  resetGuardCache();
});
