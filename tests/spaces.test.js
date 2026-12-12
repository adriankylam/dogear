import test from 'node:test';
import assert from 'node:assert/strict';
import { freshEnv, client } from './helpers.js';

const P = (id) => `page${id}abcd`;

test('everything starts in the private space; shared spaces hold their own pages', async () => {
  const env = freshEnv();
  const api = client(env);
  let r = await api('GET', '/api/v1/tree');
  assert.equal(r.data.personal, 'personal-owner');
  assert.deepEqual(r.data.spaces.map((s) => [s.id, s.kind, s.role]), [['personal-owner', 'personal', 'owner']]);

  r = await api('POST', '/api/v1/pages', { id: P(1), title: 'Mine' });
  assert.equal(r.data.page.space_id, 'personal-owner');

  r = await api('POST', '/api/v1/spaces', { id: 'sp-family01', name: '  Family  ', icon: '🏠' });
  assert.equal(r.status, 201, JSON.stringify(r.data));
  assert.equal(r.data.space.name, 'Family');
  assert.equal(r.data.space.role, 'owner');

  r = await api('POST', '/api/v1/pages', { id: P(2), title: 'Holidays', space_id: 'sp-family01' });
  assert.equal(r.data.page.space_id, 'sp-family01');
  // A child follows its parent's space, whatever it asks for.
  r = await api('POST', '/api/v1/pages', { id: P(3), parent_id: P(2), title: 'Japan', space_id: 'personal-owner' });
  assert.equal(r.data.page.space_id, 'sp-family01');
  // An unknown space falls back to the private one.
  r = await api('POST', '/api/v1/pages', { id: P(4), title: 'Odd', space_id: 'sp-nowhere1' });
  assert.equal(r.data.page.space_id, 'personal-owner');

  r = await api('GET', '/api/v1/tree');
  const sp = Object.fromEntries(r.data.pages.map((p) => [p.id, p.space_id]));
  assert.deepEqual(sp, { [P(1)]: 'personal-owner', [P(2)]: 'sp-family01', [P(3)]: 'sp-family01', [P(4)]: 'personal-owner' });
  assert.equal(r.data.spaces.length, 2);

  // A page can't be dragged under a page in another space; Move to space does that.
  r = await api('PATCH', `/api/v1/pages/${P(1)}`, { parent_id: P(2) });
  assert.equal(r.status, 400);

  r = await api('PATCH', '/api/v1/spaces/sp-family01', { name: 'Family & friends' });
  assert.equal(r.data.space.name, 'Family & friends');
  r = await api('DELETE', '/api/v1/spaces/personal-owner');
  assert.equal(r.status, 400);
  r = await api('DELETE', '/api/v1/spaces/sp-family01');
  assert.equal(r.status, 409);
});

test('moving a page takes everything inside it, and sync sees the move', async () => {
  const env = freshEnv();
  const api = client(env);
  await api('POST', '/api/v1/spaces', { id: 'sp-family01', name: 'Family' });
  await api('POST', '/api/v1/pages', { id: P(1), title: 'Trips' });
  await api('POST', '/api/v1/pages/batch', { pages: [
    { id: P(2), parent_id: P(1), title: 'Japan' },
    { id: P(3), parent_id: P(2), title: 'Tokyo' },
    { id: P(5), title: 'Other' },
  ] });
  let r = await api('GET', '/api/v1/tree');
  const since = r.data.now + 1;
  await new Promise((ok) => setTimeout(ok, 5));

  r = await api('POST', `/api/v1/pages/${P(2)}/move`, { space_id: 'sp-family01' });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.equal(r.data.moved, 2);

  r = await api('GET', `/api/v1/tree?since=${since}`);
  const moved = Object.fromEntries(r.data.pages.map((p) => [p.id, [p.space_id, p.parent_id]]));
  // (The sync window has a 2 s overlap, so pages made just before can show up again.)
  assert.deepEqual(moved[P(2)], ['sp-family01', null]);
  assert.deepEqual(moved[P(3)], ['sp-family01', P(2)]);
  // Both spaces are visible here, so nothing is reported gone.
  assert.deepEqual(r.data.gone, []);

  r = await api('POST', `/api/v1/pages/${P(2)}/move`, { space_id: 'sp-unknown1' });
  assert.equal(r.status, 404);

  // An empty shared space can be deleted (pages in its trash go with it).
  await api('POST', `/api/v1/pages/${P(2)}/trash`);
  r = await api('DELETE', '/api/v1/spaces/sp-family01');
  assert.equal(r.status, 200, JSON.stringify(r.data));
  r = await api('GET', '/api/v1/tree');
  assert.deepEqual(r.data.pages.map((p) => p.id).sort(), [P(1), P(5)]);
  assert.equal(r.data.spaces.length, 1);
});

test('tasks follow their project into a shared space', async () => {
  const env = freshEnv();
  const api = client(env);
  await api('POST', '/api/v1/spaces', { id: 'sp-family01', name: 'Family' });
  let r = await api('POST', '/api/v1/tasks/batch', {
    projects: [{ id: 'proj00001', name: 'Chores', pos: 'V', space_id: 'sp-family01' }, { id: 'proj00002', name: 'Mine', pos: 'W' }],
    tasks: [
      { id: 'task00001', title: 'Bins', pos: 'V', project_id: 'proj00001' },
      { id: 'task00002', title: 'Read', pos: 'V' },
    ],
  });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  r = await api('GET', '/api/v1/tasks');
  const space = Object.fromEntries([...r.data.tasks, ...r.data.projects].map((x) => [x.id, x.space_id]));
  assert.deepEqual(space, { task00001: 'sp-family01', task00002: 'personal-owner', proj00001: 'sp-family01', proj00002: 'personal-owner' });

  // Editing a project without naming a space keeps it where it is.
  await api('POST', '/api/v1/tasks/batch', { projects: [{ id: 'proj00001', name: 'Chores!', pos: 'V' }] });
  // Moving a task into a project moves it to that project's space.
  await api('POST', '/api/v1/tasks/batch', { tasks: [{ id: 'task00002', title: 'Read', pos: 'V', project_id: 'proj00001' }] });
  // Moving a project moves its tasks.
  await api('POST', '/api/v1/tasks/batch', { projects: [{ id: 'proj00002', name: 'Mine', pos: 'W', space_id: 'sp-family01' }] });
  r = await api('GET', '/api/v1/tasks');
  const after = Object.fromEntries([...r.data.tasks, ...r.data.projects].map((x) => [x.id, x.space_id]));
  assert.deepEqual(after, { task00001: 'sp-family01', task00002: 'sp-family01', proj00001: 'sp-family01', proj00002: 'sp-family01' });
  assert.equal(r.data.projects.find((p) => p.id === 'proj00001').name, 'Chores!');

  // The space can't go while it holds tasks.
  r = await api('DELETE', '/api/v1/spaces/sp-family01');
  assert.equal(r.status, 409);
});
