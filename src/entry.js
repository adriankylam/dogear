// DogearTasks: the tasks API for Adrian's other Workers over a service binding (RPC), so
// Paws ("Make a task") and Kennel (Today tab) need no key and nothing goes over the internet.
//   services: [{ binding: "DOGEAR", service: "dogear", entrypoint: "DogearTasks" }]
// Every method returns { ok: true, ... } or { ok: false, code, error, status }.

import { WorkerEntrypoint } from 'cloudflare:workers';
import { ensureSchema } from './db.js';
import { listTasks, addTask, completeTask, listProjects, HOME_TZ } from './taskapi.js';

const ORIGIN = 'https://dogear.adrianlam.com';

async function run(env, fn) {
  try {
    await ensureSchema(env.DB);
    const r = await fn();
    if (r.err) return { ok: false, status: r.err[0], code: r.err[1], error: r.err[2] };
    return { ok: true, ...r };
  } catch (err) {
    console.error('DogearTasks', err && err.stack || err);
    return { ok: false, status: 503, code: 'unavailable', error: 'Dogear could not read its database right now' };
  }
}

export class DogearTasks extends WorkerEntrypoint {
  // { view: 'today'|'overdue'|'upcoming'|'inbox'|'open', tz, project }
  listTasks(opts = {}) { return run(this.env, () => listTasks(this.env, { ...opts, origin: ORIGIN })); }
  // { text } or { title, notes, due, time, project, labels, priority }
  addTask(input = {}) { return run(this.env, () => addTask(this.env, input, { tz: input.tz || HOME_TZ, origin: ORIGIN, ctx: this.ctx })); }
  completeTask(id, opts = {}) { return run(this.env, () => completeTask(this.env, id, { tz: opts.tz || HOME_TZ, origin: ORIGIN, ctx: this.ctx })); }
  listProjects() { return run(this.env, () => listProjects(this.env)); }
}
