import test from 'node:test';
import assert from 'node:assert/strict';
import { freshEnv, client } from './helpers.js';
import { clearCollarCache } from '../src/lib/collar.js';
import { fakeCollar } from './fake-collar.js';

function setup() {
  clearCollarCache();
  const env = freshEnv({ COLLAR: fakeCollar() });
  const owner = client(env);
  const as = (email) => { const e = { ...env, DEV_EMAIL: undefined, DEV_MEMBER: email }; return (...a) => { clearCollarCache(); return client(e)(...a); }; };
  return { env, owner, as };
}

test('an invited person sees their own private space and the shared space, nothing else', async () => {
  const { env, owner, as } = setup();
  await owner('POST', '/api/v1/pages', { id: 'ownerpage1', title: 'Adrian only' });
  await owner('POST', '/api/v1/spaces', { id: 'sp-family01', name: 'Family' });
  await owner('POST', '/api/v1/pages', { id: 'familypg01', title: 'Holidays', space_id: 'sp-family01' });

  // Not invited yet: no entry.
  let r = await as('sam@example.com')('GET', '/api/v1/tree');
  assert.equal(r.status, 403);
  assert.equal(r.data.code, 'not_invited');

  r = await owner('POST', '/api/v1/spaces/sp-family01/members', { email: 'Sam@Example.com', name: 'Sam', role: 'viewer' });
  assert.equal(r.status, 201, JSON.stringify(r.data));
  const sam = as('sam@example.com');
  r = await sam('GET', '/api/v1/tree');
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.deepEqual(r.data.spaces.map((s) => [s.kind, s.role]).sort(), [['personal', 'owner'], ['shared', 'viewer']]);
  assert.match(r.data.personal, /^personal-u_test1$/);
  assert.deepEqual(r.data.pages.map((p) => p.id), ['familypg01']);

  // The owner's private page is out of reach in every way.
  for (const path of ['/api/v1/pages/ownerpage1', '/api/v1/pages/ownerpage1/history']) {
    r = await sam('GET', path);
    assert.equal(r.status, 404, path);
  }
  r = await sam('GET', '/api/v1/search?q=Adrian');
  assert.equal(JSON.stringify(r.data).includes('ownerpage1'), false);
  r = await sam('GET', '/api/v1/export');
  assert.deepEqual(r.data.pages.map((p) => p.id), ['familypg01']);

  // A viewer can't write in the shared space, but can in their own.
  r = await sam('PATCH', '/api/v1/pages/familypg01', { title: 'Mine now' });
  assert.equal(r.status, 403);
  r = await sam('POST', '/api/v1/pages', { id: 'sampage001', title: 'Sam notes' });
  assert.equal(r.data.page.space_id, 'personal-u_test1');
  // ...and the owner never sees Sam's private page.
  r = await owner('GET', '/api/v1/tree');
  assert.equal(r.data.pages.some((p) => p.id === 'sampage001'), false);
  assert.equal(r.data.spaces.some((s) => s.id === 'personal-u_test1'), false);
  r = await owner('GET', '/api/v1/pages/sampage001');
  assert.equal(r.status, 404);

  // Owner-only parts of Dogear are closed to members.
  for (const [m, path] of [['GET', '/api/v1/keys'], ['GET', '/api/v1/health'], ['POST', '/api/v1/import/vikunja'], ['POST', '/api/v1/park/yap'], ['GET', '/api/v1/push/key']]) {
    r = await sam(m, path, m === 'POST' ? {} : undefined);
    assert.equal(r.status, 403, path);
    assert.equal(r.data.code, 'owner_only');
  }

  // Made an editor: now they can write there, but still can't manage members.
  const uid = env.COLLAR.users.get('sam@example.com').userId;
  r = await owner('PATCH', `/api/v1/spaces/sp-family01/members/${uid}`, { role: 'editor' });
  assert.equal(r.status, 200);
  r = await sam('PATCH', '/api/v1/pages/familypg01', { title: 'Holidays 2027' });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  r = await sam('POST', '/api/v1/spaces/sp-family01/members', { email: 'x@example.com', role: 'owner' });
  assert.equal(r.status, 403);
  r = await sam('GET', '/api/v1/spaces/sp-family01/members');
  assert.deepEqual(r.data.members.map((m) => [m.email, m.role]), [['sam@example.com', 'editor']]);
  assert.equal(r.data.canManage, false);

  // Leaving: Sam removes themself; the space is gone from their tree.
  r = await sam('DELETE', `/api/v1/spaces/sp-family01/members/${uid}`);
  assert.equal(r.status, 200);
  r = await sam('GET', '/api/v1/tree');
  assert.equal(r.status, 403); // no roles left in Dogear at all = not invited
});

test('a space a member makes is theirs; tasks follow the same rules', async () => {
  const { owner, as } = setup();
  await owner('POST', '/api/v1/spaces', { id: 'sp-family01', name: 'Family' });
  await owner('POST', '/api/v1/spaces/sp-family01/members', { email: 'kim@example.com', role: 'editor' });
  const kim = as('kim@example.com');
  let r = await kim('POST', '/api/v1/spaces', { id: 'sp-kimclub', name: 'Book club' });
  assert.equal(r.status, 201);
  assert.equal(r.data.space.role, 'owner');
  // The Dogear owner sees every shared space (and can manage it).
  r = await owner('GET', '/api/v1/spaces');
  assert.ok(r.data.spaces.some((s) => s.id === 'sp-kimclub' && s.role === 'owner'));

  r = await owner('POST', '/api/v1/tasks/batch', { projects: [{ id: 'projown001', name: 'Mine', pos: 'm', space_id: 'personal-owner' }, { id: 'projfam001', name: 'Family jobs', pos: 'n', space_id: 'sp-family01' }],
    tasks: [{ id: 'taskown001', title: 'secret', pos: 'm', project_id: 'projown001' }, { id: 'taskfam001', title: 'Bins', pos: 'm', project_id: 'projfam001' }] });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  r = await kim('GET', '/api/v1/tasks');
  assert.deepEqual(r.data.tasks.map((t) => t.id), ['taskfam001']);
  assert.deepEqual(r.data.projects.map((p) => p.id), ['projfam001']);
});

test('the tasks API (Kennel Today, Paws, Siri, API keys) shows only the owner\'s tasks', async () => {
  const { env, owner, as } = setup();
  const { listTasks, completeTask, listProjects } = await import('../src/taskapi.js');
  await owner('POST', '/api/v1/spaces', { id: 'sp-family01', name: 'Family' });
  await owner('POST', '/api/v1/spaces/sp-family01/members', { email: 'kim@example.com', role: 'editor' });
  const kim = as('kim@example.com');
  const today = new Date().toLocaleDateString('en-CA', { timeZone: 'Australia/Melbourne' });
  let r = await kim('POST', '/api/v1/tasks/batch', { projects: [{ id: 'projkim001', name: 'Kim private', pos: 'm' }],
    tasks: [{ id: 'taskkim001', title: 'Kim secret', pos: 'm', due: today, project_id: 'projkim001' },
      { id: 'taskfam001', title: 'Family bins', pos: 'n', due: today, project_id: null }] });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  r = await kim('POST', '/api/v1/tasks/batch', { projects: [{ id: 'projfam001', name: 'Family jobs', pos: 'm', space_id: 'sp-family01' }],
    tasks: [{ id: 'taskfam002', title: 'Shared, for nobody', pos: 'm', due: today, project_id: 'projfam001' },
      { id: 'taskfam003', title: 'Shared, for Kim', pos: 'n', due: today, project_id: 'projfam001' }] });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  await env.DB.prepare(`UPDATE tasks SET assignee = 'u_test1' WHERE id = 'taskfam003'`).run();
  await owner('POST', '/api/v1/tasks/batch', { tasks: [{ id: 'taskown001', title: 'Adrian task', pos: 'm', due: today }] });

  const list = await listTasks(env, { view: 'today' });
  assert.deepEqual(list.tasks.map((t) => t.id).sort(), ['taskfam002', 'taskown001']);
  const projects = await listProjects(env);
  assert.deepEqual(projects.projects.map((p) => p.id), ['projfam001']);
  const done = await completeTask(env, 'taskkim001');
  assert.equal(done.err[0], 404);
  r = await owner('GET', '/api/v1/quick/tasks?view=today');
  assert.deepEqual(r.data.tasks.map((t) => t.id).sort(), ['taskfam002', 'taskown001']);
});

test('an invited person links a phone with a Collar device token and sees only their things', async () => {
  const { env, owner, as } = setup();
  const { handle } = await import('../src/worker.js');
  await owner('POST', '/api/v1/pages', { id: 'ownerpage1', title: 'Adrian only' });
  await owner('POST', '/api/v1/spaces', { id: 'sp-family01', name: 'Family' });
  await owner('POST', '/api/v1/spaces/sp-family01/members', { email: 'kim@example.com', role: 'viewer' });
  const kim = as('kim@example.com');
  let r = await kim('POST', '/api/v1/devices', { name: 'Kim iPhone' });
  assert.equal(r.status, 201, JSON.stringify(r.data));
  assert.match(r.data.token, /^cl1_/);
  assert.match(r.data.pair, /^dogear:\/\/pair\?server=/);
  const token = r.data.token;
  r = await kim('GET', '/api/v1/devices');
  assert.deepEqual(r.data.devices.map((d) => d.name), ['Kim iPhone']);
  // The owner's device list doesn't show it (theirs are dg1_ tokens kept by Dogear).
  r = await owner('GET', '/api/v1/devices');
  assert.deepEqual(r.data.devices, []);

  const phone = async (method, path, body) => {
    const init = { method, headers: { authorization: `Bearer ${token}`, ...(body ? { 'content-type': 'application/json' } : {}) }, body: body ? JSON.stringify(body) : undefined };
    const res = await handle(new Request('https://dogear.test' + path, init), { ...env, DEV_EMAIL: undefined }, {});
    return { status: res.status, data: await res.json() };
  };
  r = await phone('GET', '/api/app/v1/tree');
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.deepEqual(r.data.spaces.map((s) => s.kind).sort(), ['personal', 'shared']);
  assert.equal(r.data.pages.some((p) => p.id === 'ownerpage1'), false);
  r = await phone('GET', '/api/app/v1/keys');
  assert.equal(r.status, 404);
  r = await phone('GET', '/api/app/v1/health');
  assert.equal(r.status, 403);
  // Quick tasks act as Kim: the task lands in Kim's private space.
  r = await phone('POST', '/api/app/v1/quick/tasks', { text: 'Call mum tomorrow' });
  assert.equal(r.status, 201, JSON.stringify(r.data));
  const row = await env.DB.prepare('SELECT space_id FROM tasks WHERE id = ?').bind(r.data.task.id).first();
  assert.equal(row.space_id, 'personal-u_test1');
  r = await owner('GET', '/api/v1/quick/tasks?view=open');
  assert.equal(r.data.tasks.length, 0);
  // Removed from Collar = the token stops working.
  const id = (await kim('GET', '/api/v1/devices')).data.devices[0].id;
  r = await kim('DELETE', `/api/v1/devices/${id}`);
  assert.equal(r.status, 200);
  r = await phone('GET', '/api/app/v1/tree');
  assert.equal(r.status, 401);
});

test('the Dogear owner makes an iPhone link code for someone in a space (e.g. an App Review demo)', async () => {
  const { env, owner, as } = setup();
  const { handle } = await import('../src/worker.js');
  await owner('POST', '/api/v1/spaces', { id: 'sp-demo0001', name: 'Demo' });
  await owner('POST', '/api/v1/pages', { id: 'demopage01', title: 'Welcome', space_id: 'sp-demo0001' });
  await owner('POST', '/api/v1/spaces/sp-demo0001/members', { email: 'review@example.com', name: 'App Review', role: 'editor' });
  const { userId } = (await owner('GET', '/api/v1/spaces/sp-demo0001/members')).data.members[0];
  let r = await owner('POST', `/api/v1/spaces/sp-demo0001/members/${userId}/device`, {});
  assert.equal(r.status, 201, JSON.stringify(r.data));
  assert.match(r.data.pair, /^dogear:\/\/pair\?server=.+&token=cl1_/);
  assert.equal(r.data.device.name, "App Review's iPhone");
  const token = new URL(r.data.pair.replace('dogear://', 'https://x/')).searchParams.get('token');
  const res = await handle(new Request('https://dogear.test/api/app/v1/tree', { headers: { authorization: `Bearer ${token}` } }), { ...env, DEV_EMAIL: undefined }, {});
  const tree = await res.json();
  assert.equal(res.status, 200);
  assert.deepEqual(tree.pages.map((p) => p.id), ['demopage01']);

  // Someone not in the space: no code. A member who owns the space can't make codes for others.
  r = await owner('POST', '/api/v1/spaces/sp-demo0001/members/u_nobody/device', {});
  assert.equal(r.status, 404);
  await owner('POST', '/api/v1/spaces/sp-demo0001/members', { email: 'pat@example.com', role: 'owner' });
  r = await as('pat@example.com')('POST', `/api/v1/spaces/sp-demo0001/members/${userId}/device`, {});
  assert.equal(r.status, 403);
});
