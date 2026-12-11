import test from 'node:test';
import assert from 'node:assert/strict';
import { freshEnv, client } from './helpers.js';

const task = (id, extra = {}) => ({ id, title: `Task ${id}`, pos: 'V', ...extra });

test('tasks sync, edits and deletes', async () => {
  const env = freshEnv();
  const api = client(env);
  let r = await api('POST', '/api/v1/tasks/batch', {
    projects: [{ id: 'proj00001', name: 'Home', color: 'green', pos: 'V' }],
    tasks: [
      task('task00001', { due: '2026-12-12', time: '17:00', priority: 1, labels: ['shops', 'shops', ' errands '], project_id: 'proj00001' }),
      task('task00002', { due: '2026-12-15', repeat: 'every week' }),
      task('task00003', { parent_id: 'task00001' }),
    ],
  });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  r = await api('GET', '/api/v1/tasks');
  assert.equal(r.data.full, true);
  assert.equal(r.data.tasks.length, 3);
  assert.equal(r.data.projects[0].name, 'Home');
  const t1 = r.data.tasks.find((t) => t.id === 'task00001');
  assert.deepEqual(t1.labels, ['shops', 'errands']);
  assert.equal(t1.priority, 1);
  const since = r.data.now;

  // An edit (last write wins), then only changes come back.
  await new Promise((res) => setTimeout(res, 5));
  r = await api('POST', '/api/v1/tasks/batch', { tasks: [{ ...t1, title: 'Buy milk', done_at: Date.now() }], delete: ['task00002'] });
  assert.equal(r.status, 200);
  r = await api('GET', `/api/v1/tasks?since=${since}`);
  assert.deepEqual(r.data.gone, ['task00002']);
  r = await api('GET', '/api/v1/tasks');
  assert.equal(r.data.tasks.find((t) => t.id === 'task00001').title, 'Buy milk');
  assert.ok(r.data.tasks.find((t) => t.id === 'task00001').done_at > 0);

  // Deleting a project deletes its tasks; deleting a task deletes its subtasks.
  r = await api('POST', '/api/v1/tasks/batch', { deleteProjects: ['proj00001'] });
  r = await api('GET', '/api/v1/tasks');
  assert.equal(r.data.tasks.length, 1); // task00003 was inside task00001 but has no project of its own
  r = await api('POST', '/api/v1/tasks/batch', { delete: ['task00003'] });
  r = await api('GET', '/api/v1/tasks');
  assert.equal(r.data.tasks.length, 0);
  assert.equal(r.data.projects.length, 0);
});

test('task checks', async () => {
  const env = freshEnv();
  const api = client(env);
  const bad = async (t, why) => {
    const r = await api('POST', '/api/v1/tasks/batch', { tasks: [t] });
    assert.equal(r.status, 400, why);
  };
  await bad(task('task00009', { due: 'tomorrow' }), 'date words');
  await bad(task('task00009', { time: '17:00' }), 'time without a date');
  await bad(task('task00009', { due: '2026-12-12', repeat: 'whenever' }), 'unknown repeat');
  await bad(task('task00009', { priority: 7 }), 'priority');
  await bad(task('x'), 'short id');
  for (const rep of ['every day', 'every 2 weeks', 'every month', 'every weekday', 'every mon,wed,fri', 'every year']) {
    const r = await api('POST', '/api/v1/tasks/batch', { tasks: [task('task00010', { due: '2026-12-12', repeat: rep })] });
    assert.equal(r.status, 200, rep);
  }
});
