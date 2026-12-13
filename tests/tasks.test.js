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

test('collections inside collections: paths, moves, loops and deletes', async () => {
  const env = freshEnv();
  const api = client(env);
  // A child sent before its parent in the same batch still works.
  let r = await api('POST', '/api/v1/tasks/batch', {
    projects: [
      { id: 'colB00001', name: 'Client A', parent_id: 'colA00001', pos: 'V' },
      { id: 'colA00001', name: 'Work', pos: 'V' },
      { id: 'colC00001', name: 'Home', pos: 'W' },
    ],
    tasks: [task('task00001', { project_id: 'colB00001' }), task('task00002', { project_id: 'colA00001' }), task('task00003')],
  });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  r = await api('GET', '/api/v1/tasks');
  const path = (id) => r.data.tasks.find((t) => t.id === id).path;
  assert.deepEqual(path('task00001'), ['colA00001', 'colB00001']); // the link is saved with the task
  assert.deepEqual(path('task00002'), ['colA00001']);
  assert.deepEqual(path('task00003'), []); // the Inbox
  assert.equal(r.data.projects.find((p) => p.id === 'colB00001').parent_id, 'colA00001');

  // Moving Work inside Home updates the paths of every task below it.
  const since = r.data.now;
  await new Promise((res) => setTimeout(res, 5));
  r = await api('POST', '/api/v1/tasks/batch', { projects: [{ id: 'colA00001', name: 'Work', parent_id: 'colC00001', pos: 'V' }] });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  r = await api('GET', `/api/v1/tasks?since=${since}`);
  assert.deepEqual(path('task00001'), ['colC00001', 'colA00001', 'colB00001']);
  assert.deepEqual(path('task00002'), ['colC00001', 'colA00001']);

  // No loops: Home can't go inside Client A (which is inside Home).
  r = await api('POST', '/api/v1/tasks/batch', { projects: [{ id: 'colC00001', name: 'Home', parent_id: 'colB00001', pos: 'W' }] });
  assert.equal(r.status, 400);
  r = await api('POST', '/api/v1/tasks/batch', { projects: [{ id: 'colD00001', name: 'Lost', parent_id: 'nothere01', pos: 'X' }] });
  assert.equal(r.status, 400);

  // Deleting Home deletes the collections inside it and their tasks; the Inbox task stays.
  r = await api('POST', '/api/v1/tasks/batch', { deleteProjects: ['colC00001'] });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  r = await api('GET', '/api/v1/tasks');
  assert.deepEqual(r.data.tasks.map((t) => t.id), ['task00003']);
  assert.equal(r.data.projects.length, 0);
});

test('sections, board view and favourites', async () => {
  const env = freshEnv();
  const api = client(env);
  let r = await api('POST', '/api/v1/tasks/batch', {
    projects: [{ id: 'colwork001', name: 'Work', pos: 'V', view: 'board', fav: 1 }],
    sections: [{ id: 'secdoin001', project_id: 'colwork001', name: 'Doing', pos: 'V' }, { id: 'secinbx001', name: 'Someday', pos: 'V' }],
    tasks: [task('task00001', { project_id: 'colwork001', section_id: 'secdoin001' }), task('task00002', { section_id: 'secinbx001' })],
  });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  r = await api('GET', '/api/v1/tasks');
  assert.equal(r.data.sections.length, 2);
  assert.equal(r.data.projects[0].view, 'board');
  assert.equal(r.data.projects[0].fav, 1);
  assert.equal(r.data.tasks.find((t) => t.id === 'task00001').section_id, 'secdoin001');
  // A section for a collection that isn't there is refused.
  r = await api('POST', '/api/v1/tasks/batch', { sections: [{ id: 'seclost001', project_id: 'nothere01', name: 'X', pos: 'V' }] });
  assert.equal(r.status, 400);
  // Deleting a section deletes its tasks; deleting a collection deletes its sections.
  const since = (await api('GET', '/api/v1/tasks')).data.now;
  r = await api('POST', '/api/v1/tasks/batch', { deleteSections: ['secinbx001'] });
  assert.equal(r.status, 200);
  r = await api('GET', `/api/v1/tasks?since=${since}`);
  assert.deepEqual(r.data.gone.sort(), ['secinbx001', 'task00002']);
  r = await api('POST', '/api/v1/tasks/batch', { deleteProjects: ['colwork001'] });
  r = await api('GET', '/api/v1/tasks');
  assert.equal(r.data.sections.length, 0);
  assert.equal(r.data.tasks.length, 0);
});

test('deadlines, durations, several reminders and comments', async () => {
  const env = freshEnv();
  const api = client(env);
  const at = Date.now() + 3600e3;
  let r = await api('POST', '/api/v1/tasks/batch', {
    tasks: [task('task00001', { due: '2027-01-04', time: '10:00', deadline: '2027-01-08', duration: 45, reminders: [30, 0, 30], remind_times: [at, at - 1800e3] })],
    comments: [{ id: 'cmnt00001', task_id: 'task00001', body: ' Called them, waiting to hear back ' }],
  });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  r = await api('GET', '/api/v1/tasks');
  const t = r.data.tasks[0];
  assert.equal(t.deadline, '2027-01-08');
  assert.equal(t.duration, 45);
  assert.deepEqual(t.reminders, [0, 30]);
  assert.equal(t.remind_at, at - 1800e3); // the earlier reminder comes first
  assert.equal(t.remind_times, undefined); // kept on the server only
  assert.equal(r.data.comments.length, 1);
  assert.equal(r.data.comments[0].body, 'Called them, waiting to hear back');
  r = await api('POST', '/api/v1/tasks/batch', { tasks: [task('task00002', { duration: 0 })] });
  assert.equal(r.status, 400);
  r = await api('POST', '/api/v1/tasks/batch', { comments: [{ id: 'cmnt00002', task_id: 'nothere01', body: 'x' }] });
  assert.equal(r.status, 400);

  // The reminder clock moves on to the next reminder after sending one.
  const { nextTime, remindLabel } = await import('../src/reminders.js');
  assert.equal(nextTime(JSON.stringify([at - 1800e3, at]), at - 1800e3), at);
  assert.equal(nextTime(JSON.stringify([at - 1800e3, at]), at), null);
  assert.equal(remindLabel({ time: '10:00', remind_at: at - 1800e3, remind_times: JSON.stringify([at - 1800e3, at]), reminders: '[0,30]' }), 'In 30 min, at 10:00');
  assert.equal(remindLabel({ time: '10:00', remind_at: at, remind_times: JSON.stringify([at - 1800e3, at]), reminders: '[0,30]' }), null);

  // Deleting the task deletes its comments.
  const since = r.data.now || Date.now() - 1000;
  r = await api('POST', '/api/v1/tasks/batch', { delete: ['task00001'] });
  r = await api('GET', '/api/v1/tasks');
  assert.equal(r.data.comments.length, 0);
});

test('saved filters, the finished-task log and goals', async () => {
  const env = freshEnv();
  const api = client(env);
  let r = await api('GET', '/api/v1/tasks');
  const since = r.data.now;
  await new Promise((res) => setTimeout(res, 5));
  r = await api('POST', '/api/v1/tasks/batch', {
    tasks: [task('task00001')],
    filters: [{ id: 'filt00001', name: 'Hot', query: 'p1 | overdue', pos: 'V', fav: 1 }],
    // Logged offline two days ago, sent now: still reaches other devices.
    done: [{ id: 'done00001', task_id: 'task00001', title: 'Task task00001', at: Date.now() - 2 * 86400e3 }],
    prefs: { daily: 3, weekly: 15, daysOff: [0, 6, 9], vacation: 0 },
  });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  r = await api('GET', `/api/v1/tasks?since=${since}`);
  assert.equal(r.data.filters[0].query, 'p1 | overdue');
  assert.equal(r.data.done.length, 1);
  assert.deepEqual(r.data.prefs, { daily: 3, weekly: 15, daysOff: [0, 6], vacation: false, undated: 'inbox' });
  r = await api('POST', '/api/v1/tasks/batch', { filters: [{ id: 'filt00002', name: '', query: 'x', pos: 'V' }] });
  assert.equal(r.status, 400);
  // Undo takes the entry out again; deleting a filter removes it.
  r = await api('POST', '/api/v1/tasks/batch', { undone: ['done00001'], deleteFilters: ['filt00001'] });
  r = await api('GET', '/api/v1/tasks');
  assert.equal(r.data.done.length, 0);
  assert.equal(r.data.filters.length, 0);
});

test('tasks can be given to someone only in shared spaces', async () => {
  const env = freshEnv();
  const api = client(env);
  let r = await api('POST', '/api/v1/spaces', { id: 'family0001', name: 'Family' });
  assert.equal(r.status, 201, JSON.stringify(r.data));
  r = await api('POST', '/api/v1/tasks/batch', {
    projects: [{ id: 'colfam0001', name: 'House', pos: 'V', space_id: 'family0001' }],
    tasks: [task('task00001', { project_id: 'colfam0001', assignee: 'u_sam01' }), task('task00002', { assignee: 'u_sam01' }), task('task00003', { assignee: 'bad id!' })],
  });
  assert.equal(r.status, 400); // the bad id
  r = await api('POST', '/api/v1/tasks/batch', {
    projects: [{ id: 'colfam0001', name: 'House', pos: 'V', space_id: 'family0001' }],
    tasks: [task('task00001', { project_id: 'colfam0001', assignee: 'u_sam01' }), task('task00002', { assignee: 'u_sam01' })],
  });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  r = await api('GET', '/api/v1/tasks');
  assert.equal(r.data.tasks.find((t) => t.id === 'task00001').assignee, 'u_sam01');
  assert.equal(r.data.tasks.find((t) => t.id === 'task00002').assignee, null); // a private task
});
