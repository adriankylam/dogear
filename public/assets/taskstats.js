// Progress numbers for finished tasks: today and this week against the goals, day and week
// streaks, and counts for the charts. Pure, so it can be tested.
import { addDays, parseDay, today } from './quickadd.js';

export const dayOf = (ms) => { const d = new Date(ms); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };

export function progressStats(log, goals, now = today()) {
  const perDay = new Map();
  for (const x of log) { const k = dayOf(x.at); perDay.set(k, (perDay.get(k) || 0) + 1); }
  const n = (day) => perDay.get(day) || 0;
  const off = (day) => goals.daysOff.includes(parseDay(day).getDay());
  // Days in a row that met the daily goal (days off, and today until it's met, don't break it).
  const streakFrom = (start) => {
    let k = 0;
    for (let day = start, i = 0; i < 800; i++, day = addDays(day, -1)) {
      if (n(day) >= goals.daily && goals.daily > 0) { k++; continue; }
      if (off(day) || day === now) continue;
      break;
    }
    return k;
  };
  let longest = 0;
  let run = 0;
  const first = log.length ? dayOf(Math.min(...log.map((x) => x.at))) : now;
  for (let day = first; day <= now; day = addDays(day, 1)) {
    if (goals.daily > 0 && n(day) >= goals.daily) { run++; longest = Math.max(longest, run); } else if (!off(day) && day !== now) run = 0;
  }
  const monday = addDays(now, -((parseDay(now).getDay() + 6) % 7));
  const weekCount = (start) => { let c = 0; for (let i = 0; i < 7; i++) c += n(addDays(start, i)); return c; };
  let weekStreak = 0;
  for (let w = 0; w < 120; w++) {
    const c = weekCount(addDays(monday, -7 * w));
    if (goals.weekly > 0 && c >= goals.weekly) weekStreak++;
    else if (w > 0) break;
  }
  return {
    today: n(now), week: weekCount(monday), streak: goals.vacation ? null : streakFrom(now), longest, weekStreak,
    days: Array.from({ length: 14 }, (_, i) => { const day = addDays(now, i - 13); return { day, n: n(day), off: off(day) }; }),
    weeks: Array.from({ length: 8 }, (_, i) => { const start = addDays(monday, -7 * (7 - i)); return { start, n: weekCount(start) }; }),
    total: log.length,
  };
}

