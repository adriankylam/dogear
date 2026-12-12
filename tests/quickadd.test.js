import test from 'node:test';
import assert from 'node:assert/strict';
import { parseQuick, nextDue, firstDue, dueLabel } from '../public/assets/quickadd.js';

const now = '2026-12-11'; // a Friday
const projects = [{ id: 'proj00001', name: 'Home' }, { id: 'proj00002', name: 'Side project' }];
const q = (s) => parseQuick(s, { projects, now });

test('quick add reads dates, times, projects, labels, priority, repeats', () => {
  let r = q('Buy milk tomorrow 5pm #Home @shops p1');
  assert.deepEqual([r.title, r.due, r.time, r.project, r.labels, r.priority], ['Buy milk', '2026-12-12', '17:00', 'proj00001', ['shops'], 1]);
  r = q('Pay rent every month');
  assert.deepEqual([r.title, r.repeat, r.due], ['Pay rent', 'every month', now]);
  r = q('Gym every mon, wed and fri at 7:30am');
  assert.deepEqual([r.title, r.repeat, r.due, r.time], ['Gym', 'every mon,wed,fri', '2026-12-11', '07:30']);
  r = q('Standup every weekday 9:15');
  assert.deepEqual([r.repeat, r.due, r.time], ['every weekday', '2026-12-11', '09:15']);
  r = q('Bins every other week');
  assert.equal(r.repeat, 'every 2 weeks');
  r = q('Call Mum on sunday');
  assert.deepEqual([r.title, r.due], ['Call Mum', '2026-12-13']);
  r = q('Review next friday');
  assert.equal(r.due, '2026-12-18');
  r = q('Party 24/12');
  assert.equal(r.due, '2026-12-24');
  r = q('Tax 31 oct');
  assert.equal(r.due, '2027-10-31');
  r = q('Book flights in 2 weeks #side_project');
  assert.deepEqual([r.due, r.project], ['2026-12-25', 'proj00002']);
  r = q('Plan #Garden');
  assert.deepEqual(r.project, { name: 'Garden' });
  r = q('Read the today show notes');
  assert.equal(r.due, now); // words in the title are read as dates too, like other apps
  r = q('Email @work @urgent');
  assert.deepEqual(r.labels, ['work', 'urgent']);
  r = q('Version 2.5 release');
  assert.equal(r.due, null);
  assert.equal(r.title, 'Version 2.5 release');
});

test('repeats move on', () => {
  assert.equal(nextDue('2026-12-11', 'every day', now), '2026-12-12');
  assert.equal(nextDue('2026-12-01', 'every day', now), '2026-12-12'); // overdue: next one after today
  assert.equal(nextDue('2026-12-11', 'every 2 weeks', now), '2026-12-25');
  assert.equal(nextDue('2026-01-31', 'every month', '2026-01-31'), '2026-02-28');
  assert.equal(nextDue('2026-12-11', 'every weekday', now), '2026-12-14');
  assert.equal(nextDue('2026-12-14', 'every mon,thu', now), '2026-12-17');
  assert.equal(nextDue('2026-12-20', 'every week', now), '2026-12-27'); // done early: the next one
  assert.equal(firstDue('every sat,sun', now), '2026-12-12');
  assert.equal(dueLabel('2026-12-12', now), 'Tomorrow');
});

test('quick add: deadline, duration, reminders and section', async () => {
  const { parseQuick } = await import('../public/assets/quickadd.js');
  const q = parseQuick('Send report tomorrow 3pm for 45 min {fri} !30m !0 /Next #Work p2', { now: '2026-12-12' });
  assert.equal(q.title, 'Send report');
  assert.equal(q.deadline, '2026-12-18');
  assert.equal(q.duration, 45);
  assert.deepEqual(q.reminders, [0, 30]);
  assert.equal(q.section, 'Next');
  assert.equal(parseQuick('Run for 2h', { now: '2026-12-12' }).duration, 120);
  assert.equal(parseQuick('Read {nonsense words}', { now: '2026-12-12' }).title, 'Read {nonsense words}');
});
