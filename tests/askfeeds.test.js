import { test } from 'node:test';
import assert from 'node:assert/strict';
import { freshEnv, client } from './helpers.js';

test('Ask bar rates and holidays come from adrianlam.com over DEPARTURES', async () => {
  const env = freshEnv({ DEPARTURES: { rates: async () => ({ base: 'EUR', rates: { AUD: 1.6 } }), holidays: async (cc, y) => [{ date: `${y}-01-26`, name: cc, regions: [] }] } });
  assert.equal((await client(env)('GET', '/api/v1/hub/rates')).data.rates.AUD, 1.6);
  assert.deepEqual((await client(env)('GET', '/api/v1/hub/holidays/AU/2026')).data.holidays, [{ date: '2026-01-26', name: 'AU', regions: [] }]);
  assert.equal((await client(env)('GET', '/api/v1/hub/holidays/AU/26')).status, 400);
  assert.equal((await client(freshEnv({ DEPARTURES: { rates: async () => { throw new Error('x'); } } }))('GET', '/api/v1/hub/rates')).status, 502);
});
