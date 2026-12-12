import test from 'node:test';
import assert from 'node:assert/strict';
import { progressStats } from '../public/assets/taskstats.js';

const at = (day, h = 12) => new Date(`${day}T${String(h).padStart(2, '0')}:00:00`).getTime();
const log = (day, n) => Array.from({ length: n }, (_, i) => ({ at: at(day, 9 + i) }));

test('progress: goals, streaks across days off, week streak', () => {
  const goals = { daily: 2, weekly: 6, daysOff: [0, 6], vacation: false };
  // Fri 11 Dec 2026 is "today". Mon-Thu met the goal; Sat/Sun before were off; Fri before met it.
  const list = [...log('2026-12-04', 2), ...log('2026-12-07', 2), ...log('2026-12-08', 3), ...log('2026-12-09', 2), ...log('2026-12-10', 2), ...log('2026-12-11', 1)];
  const st = progressStats(list, goals, '2026-12-11');
  assert.equal(st.today, 1);
  assert.equal(st.week, 10);
  assert.equal(st.streak, 5); // today isn't met yet but doesn't break it; the weekend was off
  assert.equal(st.longest, 5);
  assert.equal(st.weekStreak, 1);
  assert.equal(st.days.length, 14);
  assert.equal(st.days[13].n, 1);
  assert.equal(progressStats(list, { ...goals, vacation: true }, '2026-12-11').streak, null);
  assert.equal(progressStats([], goals, '2026-12-11').streak, 0);
});
