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
    const { results } = await this.env.DB.prepare(`SELECT id, title, due, time, remind_at, remind_times, reminders FROM tasks
      WHERE remind_at IS NOT NULL AND done_at IS NULL AND remind_at > ? AND remind_at <= ?
      ORDER BY remind_at LIMIT 20`).bind(sentUntil, now + 5000).all();
    for (const t of results) {
      if (now - t.remind_at <= STALE_MS) {
        const before = remindLabel(t);
        await sendToAll(this.env, { title: t.title || 'Task', body: before || (t.time ? `Due ${t.time}` : 'Due today'), url: '/#/tasks', tag: `task-${t.id}`, task: t.id });
      }
      // Several reminders: move on to the next one (the clock picks it up when it gets there).
      const next = nextTime(t.remind_times, t.remind_at);
      if (next) await this.env.DB.prepare('UPDATE tasks SET remind_at = ? WHERE id = ? AND remind_at = ?').bind(next, t.id, t.remind_at).run();
    }
    const last = results.length === 20 ? results[results.length - 1].remind_at : now + 5000;
    await this.state.storage.put('sentUntil', last);
    await this.schedule(now);
  }
}

// The next of a task's reminder moments after `after` (remind_times is a JSON list of ms).
export function nextTime(json, after) {
  let list = [];
  try { list = JSON.parse(json || '[]'); } catch { return null; }
  const next = (Array.isArray(list) ? list : []).filter((x) => Number(x) > after).sort((a, b) => a - b)[0];
  return next == null ? null : Number(next);
}

// "In 30 min, at 17:00" for an early reminder; null at the time itself. The moments in
// remind_times line up with the minutes-before in reminders (latest moment = fewest minutes).
export function remindLabel(t) {
  if (!t.time || !t.remind_times || !t.reminders) return null;
  let times; let mins;
  try { times = JSON.parse(t.remind_times).map(Number).sort((a, b) => b - a); mins = JSON.parse(t.reminders).map(Number).sort((a, b) => a - b); } catch { return null; }
  const m = mins[times.indexOf(Number(t.remind_at))];
  if (!m) return null;
  const span = m >= 1440 && m % 1440 === 0 ? `${m / 1440} day${m === 1440 ? '' : 's'}` : m >= 60 && m % 60 === 0 ? `${m / 60} h` : `${m} min`;
  return `In ${span}, at ${t.time}`;
}
