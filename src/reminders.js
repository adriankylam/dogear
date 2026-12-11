// The reminder clock: one Durable Object with one alarm set for the next reminder due.
// When tasks change, the Worker "kicks" it to look again. When the alarm rings it sends the
// reminders that are due (Web Push, src/push.js) and sets the alarm for the next one.
// Each look is one indexed query; there is no polling and no cron.

import { sendToAll } from './push.js';

const STALE_MS = 6 * 3600e3; // reminders more than 6 hours late (the Worker was down) are skipped

export class Reminders {
  constructor(state, env) {
    this.state = state;
    this.env = env;
  }

  async fetch() {
    await this.schedule();
    return new Response('ok');
  }

  async schedule(now = Date.now()) {
    const sentUntil = (await this.state.storage.get('sentUntil')) || now - 60000;
    const row = await this.env.DB.prepare(`SELECT MIN(remind_at) AS t FROM tasks
      WHERE remind_at IS NOT NULL AND done_at IS NULL AND remind_at > ?`).bind(sentUntil).first();
    if (!row || row.t == null) { await this.state.storage.deleteAlarm(); return null; }
    const at = Math.max(row.t, now + 1000);
    await this.state.storage.setAlarm(at);
    return at;
  }

  async alarm() {
    const now = Date.now();
    const sentUntil = (await this.state.storage.get('sentUntil')) || now - 60000;
    const { results } = await this.env.DB.prepare(`SELECT id, title, due, time, remind_at FROM tasks
      WHERE remind_at IS NOT NULL AND done_at IS NULL AND remind_at > ? AND remind_at <= ?
      ORDER BY remind_at LIMIT 20`).bind(sentUntil, now + 5000).all();
    for (const t of results) {
      if (now - t.remind_at > STALE_MS) continue;
      await sendToAll(this.env, { title: t.title || 'Task', body: t.time ? `Due ${t.time}` : 'Due today', url: '/#/tasks/today', tag: `task-${t.id}`, task: t.id });
    }
    const last = results.length === 20 ? results[results.length - 1].remind_at : now + 5000;
    await this.state.storage.put('sentUntil', last);
    await this.schedule(now);
  }
}
