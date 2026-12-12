import test from 'node:test';
import assert from 'node:assert/strict';
import { compile, filterLists, FilterError } from '../public/assets/taskfilter.js';

const now = '2026-12-11'; // a Friday
const projects = new Map([['w', { id: 'w', name: 'Work' }], ['c', { id: 'c', name: 'Client A', parent_id: 'w' }]]);
const sections = new Map([['s', { id: 's', name: 'Waiting' }]]);
const ctx = { projects, sections, me: 'u1' };
const T = (x) => ({ title: 'x', notes: '', priority: 4, labels: [], path: [], ...x });
const run = (q, list) => list.filter((t) => compile(q, now)(t, ctx)).map((t) => t.title);

test('filters: dates, priorities, labels, collections and logic', () => {
  const list = [
    T({ title: 'a', due: '2026-12-11', priority: 1, labels: ['home'] }),
    T({ title: 'b', due: '2026-12-10', labels: ['work-call'] }),
    T({ title: 'c', due: '2026-12-15', project_id: 'c', path: ['w', 'c'], section_id: 's' }),
    T({ title: 'd', project_id: 'w', path: ['w'], deadline: '2026-12-09', assignee: 'u1' }),
    T({ title: 'e', repeat: 'every day', due: '2026-12-12', notes: 'about the invoice' }),
  ];
  assert.deepEqual(run('today | overdue', list), ['a', 'b', 'd']);
  assert.deepEqual(run('p1 & @home', list), ['a']);
  assert.deepEqual(run('@work*', list), ['b']);
  assert.deepEqual(run('#Work', list), ['d']);
  assert.deepEqual(run('##Work', list), ['c', 'd']);
  assert.deepEqual(run('#inbox & !no date', list), ['a', 'b', 'e']);
  assert.deepEqual(run('/Waiting', list), ['c']);
  assert.deepEqual(run('next 7 days', list), ['a', 'c', 'e']);
  assert.deepEqual(run('due before: mon & !overdue', list), ['a', 'e']);
  assert.deepEqual(run('recurring | search: INVOICE', list), ['e']);
  assert.deepEqual(run('assigned to: me', list), ['d']);
  assert.deepEqual(run('(today | tomorrow) & !p1', list), ['e']);
  assert.deepEqual(filterLists('today, @home').map((l) => l.title), ['today', '@home']);
  assert.throws(() => compile('today &', now), FilterError);
  assert.throws(() => compile('(today', now), FilterError);
  assert.throws(() => compile('bananas', now), /doesn't know "bananas"/);
});
