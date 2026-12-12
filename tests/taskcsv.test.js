import test from 'node:test';
import assert from 'node:assert/strict';
import { toCsv, fromCsv, parseCsvRows } from '../public/assets/taskcsv.js';

test('collections as CSV: round trip, quotes and subtasks', () => {
  const rows = [
    { type: 'task', title: 'Pack, then "check"', notes: 'line 1\nline 2', priority: 1, indent: 1, due: '2026-12-20', time: '09:00', labels: ['trip', 'home'] },
    { type: 'task', title: 'Passport', priority: 4, indent: 2 },
    { type: 'section', title: 'On the day' },
    { type: 'task', title: 'Lock up', priority: 2, indent: 1, deadline: '2026-12-21', duration: 15, repeat: null },
  ];
  const csv = toCsv(rows);
  assert.equal(parseCsvRows(csv).length, 5);
  const back = fromCsv(csv);
  assert.equal(back.length, 4);
  assert.equal(back[0].title, 'Pack, then "check"');
  assert.equal(back[0].notes, 'line 1\nline 2');
  assert.deepEqual(back[0].labels, ['trip', 'home']);
  assert.equal(back[0].time, '09:00');
  assert.equal(back[1].indent, 2);
  assert.deepEqual(back[2], { type: 'section', title: 'On the day' });
  assert.equal(back[3].deadline, '2026-12-21');
  assert.equal(back[3].duration, 15);
  // Made by hand with other headings, odd values dropped.
  const hand = fromCsv('Content,Priority,Date\nBuy bread,9,someday\n,1,\nCall Mum,2,2027-01-02\n');
  assert.deepEqual(hand.map((x) => [x.title, x.priority, x.due]), [['Buy bread', 4, null], ['Call Mum', 2, '2027-01-02']]);
  assert.throws(() => fromCsv('a,b\n1,2'), /title/);
});
