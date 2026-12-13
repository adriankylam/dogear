import test from 'node:test';
import assert from 'node:assert/strict';
import { buildRates, buildHolidays } from '../src/askfeeds.js';

test('rates merge ECB with the fallback source', async () => {
  const r = await buildRates(async (u) => (u.includes('frankfurter')
    ? { date: '2026-12-12', rates: { AUD: 1.6, USD: 1.05 } }
    : { result: 'success', time_last_update_unix: 1765497600, rates: { AUD: 1.7, VND: 27000 } }), 1);
  assert.equal(r.base, 'EUR');
  assert.equal(r.rates.AUD, 1.6);
  assert.equal(r.sources.VND, 'era');
});

test('holidays keep one row per date and name', async () => {
  const list = await buildHolidays('AU', 2026, async () => [
    { date: '2026-01-26', name: 'Australia Day', counties: null },
    { date: '2026-03-09', name: 'Labour Day', counties: ['AU-VIC'] },
    { date: '2026-03-09', name: 'Labour Day', counties: ['AU-TAS'] },
  ]);
  assert.equal(list.length, 2);
  assert.deepEqual(list[1].regions, ['AU-VIC', 'AU-TAS']);
});
