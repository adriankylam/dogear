import test from 'node:test';
import assert from 'node:assert/strict';
import { freshEnv, client } from './helpers.js';
import { handle } from '../src/worker.js';
import { todayIn, localToMs, addTask, listTasks } from '../src/taskapi.js';
import { DogearTasks } from '../src/entry.js';
import { addDays } from '../public/assets/quickadd.js';

const ext = (env, key) => async (method, path, body) => {
  const init = { method, headers: key ? { authorization: `Bearer ${key}` } : {} };
  if (body !== undefined) { init.body = JSON.stringify(body); init.headers['content-type'] = 'application/json'; }
  const res = await handle(new Request(`https://dogear.test${path}`, init), env, {});
  return { status: res.status, data: await res.json() };
};

test('time zone helpers', () => {
  // 13:30 UTC on 12 Dec is 00:30 on 13 Dec in Melbourne (UTC+11 in summer).
  const at = Date.UTC(2026, 11, 12, 13, 30);
  assert.equal(todayIn('Australia/Melbourne', at), '2026-12-13');
  assert.equal(todayIn('UTC', at), '2026-12-12');
  assert.equal(localToMs('2026-12-13', '17:00', 'Australia/Melbourne'), Date.UTC(2026, 11, 13, 6, 0));
  assert.equal(localToMs('2026-06-13', '17:00', 'Australia/Melbourne'), Date.UTC(2026, 5, 13, 7, 0)); // winter, UTC+10
});

test('API keys reach the tasks API only, and can be removed', async () => {
  const env = freshEnv();
  const api = client(env);
  let r = await api('POST', '/api/v1/keys', { name: 'Shortcuts' });
  assert.equal(r.status, 201);
  assert.match(r.data.secret, /^dgk_[A-Za-z0-9]{40}$/);
  assert.equal(r.data.base, 'http://localhost/api/ext/v1');
  const { secret } = r.data;
  const keyId = r.data.key.id;
  const call = ext(env, secret);

  r = await call('POST', '/api/ext/v1/tasks', { text: 'Buy milk tomorrow 5pm #Home @shops p1' });
  assert.equal(r.status, 201, JSON.stringify(r.data));
  const t = r.data.task;
  assert.equal(t.title, 'Buy milk');
  assert.equal(t.time, '17:00');
  assert.equal(t.priority, 1);
  assert.deepEqual(t.labels, ['shops']);
  assert.equal(t.project.name, 'Home');
  assert.equal(t.due, addDays(todayIn('Australia/Melbourne'), 1));

  // The new project is found by name next time (no second "Home").
  r = await call('POST', '/api/ext/v1/tasks', { title: 'Water plants', due: 'today', project: 'home' });
  assert.equal(r.data.task.project.id, t.project.id);
  r = await call('GET', '/api/ext/v1/projects');
  assert.equal(r.data.projects.length, 1);

  r = await call('GET', '/api/ext/v1/tasks?view=today');
  assert.deepEqual(r.data.tasks.map((x) => x.title), ['Water plants']);
  r = await call('GET', '/api/ext/v1/tasks?view=upcoming');
  assert.deepEqual(r.data.tasks.map((x) => x.title), ['Buy milk']);
  r = await call('GET', '/api/ext/v1/tasks?view=open&project=Home');
  assert.equal(r.data.tasks.length, 2);
  r = await call('GET', '/api/ext/v1/tasks?tz=Not/AZone');
  assert.equal(r.status, 400);

  // The web page sees the same tasks (with a reminder time worked out in Melbourne time).
  r = await api('GET', '/api/v1/tasks');
  const milk = r.data.tasks.find((x) => x.title === 'Buy milk');
  assert.equal(milk.remind_at, localToMs(milk.due, '17:00', 'Australia/Melbourne'));

  // Complete and reopen.
  r = await call('POST', `/api/ext/v1/tasks/${t.id}/complete`);
  assert.equal(r.data.task.done, true);
  r = await call('GET', '/api/ext/v1/tasks?view=upcoming');
  assert.equal(r.data.tasks.length, 0);
  r = await call('POST', `/api/ext/v1/tasks/${t.id}/reopen`);
  assert.equal(r.data.task.done, false);

  // A key can't reach pages, settings, devices or keys.
  for (const path of ['/api/ext/v1/tree', '/api/ext/v1/keys', '/api/ext/v1/devices', '/api/ext/v1/../v1/tree', '/api/ext/v1/tasks/batch']) {
    r = await call('GET', path);
    assert.ok([404, 405].includes(r.status), `${path} gave ${r.status}`);
  }
  // Nor can a device token make keys.
  r = await ext(env, null)('GET', '/api/app/v1/keys');
  assert.equal(r.status, 404);

  // Wrong or missing key.
  r = await ext(env, `dgk_${'x'.repeat(40)}`)('GET', '/api/ext/v1/tasks');
  assert.equal(r.status, 401);
  r = await ext(env, null)('GET', '/api/ext/v1/tasks');
  assert.equal(r.status, 401);

  r = await api('GET', '/api/v1/keys');
  assert.equal(r.data.keys[0].name, 'Shortcuts');
  assert.ok(r.data.keys[0].last_used_at > 0);
  r = await api('DELETE', `/api/v1/keys/${keyId}`);
  assert.equal(r.status, 200);
  r = await call('GET', '/api/ext/v1/tasks');
  assert.equal(r.status, 401);
});

test('repeating tasks move on when completed', async () => {
  const env = freshEnv();
  await client(env)('GET', '/api/v1/health');
  const now = Date.now();
  const today = todayIn('Australia/Melbourne', now);
  const r = await addTask(env, { text: 'Bins every week' }, { now });
  assert.equal(r.task.repeat, 'every week');
  assert.equal(r.task.due, today);
  const api = client(env);
  const c = await api('POST', `/api/v1/quick/tasks/${r.task.id}/complete`);
  assert.equal(c.data.task.done, false);
  assert.equal(c.data.task.due, addDays(today, 7));
  const list = await listTasks(env, { view: 'today' });
  assert.equal(list.tasks.length, 0);
});

test('DogearTasks service entrypoint', async () => {
  const env = freshEnv();
  const svc = new DogearTasks({ waitUntil() {} }, env);
  let r = await svc.addTask({ text: 'Read this article today #Reading' });
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.equal(r.task.project.name, 'Reading');
  assert.match(r.task.url, /^https:\/\/dogear\.adrianlam\.com\/#\/tasks\/p\//);
  r = await svc.listTasks({ view: 'today' });
  assert.equal(r.ok, true);
  assert.equal(r.tasks.length, 1);
  r = await svc.addTask({});
  assert.equal(r.ok, false);
  assert.equal(r.code, 'bad_request');
  r = await svc.completeTask('nope');
  assert.equal(r.ok, false);
  r = await svc.listProjects();
  assert.equal(r.projects[0].name, 'Reading');
});

test('Vikunja import (zip and data.json)', async () => {
  const { fromVikunja, vkRepeat, htmlText } = await import('../src/vikunja.js');
  assert.equal(vkRepeat(86400, 0), 'every day');
  assert.equal(vkRepeat(604800 * 2, 0), 'every 2 weeks');
  assert.equal(vkRepeat(0, 1), 'every month');
  assert.equal(vkRepeat(0, 0), null);
  assert.equal(htmlText('<p>One &amp; two</p><ul><li>a</li></ul>'), 'One & two\n\n• a');

  const data = [
    { id: 1, title: 'Inbox', parent_project_id: 0, position: 1, tasks: [
      { id: 15, title: 'Clean brush', done: true, done_at: '2026-02-03T23:04:42Z', due_date: '0001-01-01T00:00:00Z', created: '2024-07-03T22:36:24Z', position: 2 },
      { id: 16, title: 'Bins', done: false, due_date: '2026-12-13T07:00:00Z', repeat_after: 604800, repeat_mode: 0, priority: 4, labels: [{ title: 'home' }], description: '<p>Green bin</p>', comments: [{ comment: '<p>Tuesday too</p>', created: '2026-01-01T00:00:00Z' }], position: 1 },
    ] },
    { id: 3, title: 'Ideas', parent_project_id: 0, position: 2, tasks: [] },
    { id: 5, title: 'Stuff to Build', parent_project_id: 3, position: 3, tasks: [{ id: 7, title: 'Music box', done: false, position: 1, attachments: [{}] }] },
  ];
  const m = fromVikunja(data, { tz: 'Australia/Melbourne' });
  assert.deepEqual(m.projects.map((p) => p.name), ['Ideas', 'Stuff to Build']);
  assert.deepEqual(m.projects.map((p) => p.parent_id), [null, 'vikunja-p-3']); // kept as a collection inside Ideas
  const bins = m.tasks.find((t) => t.title === 'Bins');
  assert.equal(bins.project_id, null); // Vikunja's Inbox is Dogear's Inbox
  assert.equal(bins.due, '2026-12-13');
  assert.equal(bins.time, '18:00');
  assert.equal(bins.repeat, 'every week');
  assert.equal(bins.priority, 1);
  assert.deepEqual(bins.labels, ['home']);
  assert.equal(bins.notes, 'Green bin\n\nComment (2026-01-01): Tuesday too');
  assert.equal(m.skipped.attachments, 1);

  // Through the API, as a zip built here (deflate, like Vikunja's).
  const { deflateRawSync } = await import('node:zlib');
  const zip = makeZip([['VERSION', Buffer.from('v2.8.0')], ['data.json', Buffer.from(JSON.stringify(data))]], deflateRawSync);
  const env = freshEnv();
  const api = client(env);
  let r = await api('POST', '/api/v1/import/vikunja?tz=Australia/Melbourne', zip, { 'content-type': 'application/zip' });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.equal(r.data.tasks, 3);
  assert.equal(r.data.open, 2);
  assert.equal(r.data.projects, 2);
  // Again, leaving done tasks out: updates in place, no copies.
  r = await api('POST', '/api/v1/import/vikunja?done=0', new TextEncoder().encode(JSON.stringify(data)), { 'content-type': 'application/json' });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  r = await api('GET', '/api/v1/tasks');
  assert.equal(r.data.tasks.length, 3);
  assert.deepEqual(r.data.tasks.find((t) => t.title === 'Music box').path, ['vikunja-p-3', 'vikunja-p-5']);
  assert.equal(r.data.projects.length, 2);
  r = await api('POST', '/api/v1/import/vikunja', new TextEncoder().encode('not json'), { 'content-type': 'application/json' });
  assert.equal(r.status, 400);
  r = await api('POST', '/api/v1/import/vikunja', makeZip([['other.txt', Buffer.from('x')]], deflateRawSync), { 'content-type': 'application/zip' });
  assert.equal(r.status, 400);
  assert.match(r.data.error, /no data\.json/);
});

// A minimal zip writer for the test (deflated entries, no CRC check on read).
function makeZip(files, deflate) {
  const parts = [];
  const central = [];
  let off = 0;
  for (const [name, data] of files) {
    const comp = deflate(data);
    const n = Buffer.from(name);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0); local.writeUInt16LE(20, 4); local.writeUInt16LE(8, 8);
    local.writeUInt32LE(comp.length, 18); local.writeUInt32LE(data.length, 22); local.writeUInt16LE(n.length, 26);
    const c = Buffer.alloc(46);
    c.writeUInt32LE(0x02014b50, 0); c.writeUInt16LE(20, 4); c.writeUInt16LE(20, 6); c.writeUInt16LE(8, 10);
    c.writeUInt32LE(comp.length, 20); c.writeUInt32LE(data.length, 24); c.writeUInt16LE(n.length, 28); c.writeUInt32LE(off, 42);
    parts.push(local, n, comp);
    central.push(c, n);
    off += 30 + n.length + comp.length;
  }
  const cd = Buffer.concat(central);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(files.length, 8); end.writeUInt16LE(files.length, 10);
  end.writeUInt32LE(cd.length, 12); end.writeUInt32LE(off, 16);
  return new Uint8Array(Buffer.concat([...parts, cd, end]));
}
