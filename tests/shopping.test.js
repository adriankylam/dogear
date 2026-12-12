import test from 'node:test';
import assert from 'node:assert/strict';
import { freshEnv, client } from './helpers.js';
import { handle } from '../src/worker.js';
import { parseItem, mergeText, aisleOf, placeFor, storeLink, cleanProductUrl, listAsText } from '../public/list/shopping.js';

function visitor(env) {
  return async (method, path, body) => {
    const init = { method, headers: { 'x-dogear': '1', origin: 'https://dogear.example' } };
    if (body !== undefined) { init.body = JSON.stringify(body); init.headers['content-type'] = 'application/json'; }
    const res = await handle(new Request(`https://dogear.example${path}`, init), env, {});
    return { status: res.status, data: await res.json().catch(() => null) };
  };
}

const starter = [
  { id: 'hfruit', type: 'h2', text: 'Fruit and veg' }, { id: 'tban', type: 'todo', text: 'Bananas', checked: false },
  { id: 'hfridge', type: 'h2', text: 'Fridge' }, { id: 'tmilk', type: 'todo', text: 'Milk', checked: false },
  { id: 'hpantry', type: 'h2', text: 'Pantry' }, { id: 'tbread', type: 'todo', text: 'Bread', checked: false },
];

async function setup() {
  const env = freshEnv();
  const owner = client(env);
  await owner('POST', '/api/v1/pages', { id: 'shoplist0001', title: 'Shopping', content: starter });
  return { env, owner };
}
const todos = async (owner) => (await owner('GET', '/api/v1/pages/shoplist0001')).data.page.content.filter((b) => b.type === 'todo');

test('items: amounts, adding up, aisles, store links, text', () => {
  assert.deepEqual(parseItem('1.5kg potatoes'), { qty: 1500, unit: 'g', name: 'potatoes' });
  assert.deepEqual(parseItem('Milk x2'), { qty: 2, unit: null, name: 'Milk' });
  assert.deepEqual(parseItem('2 x milk'), { qty: 2, unit: null, name: 'milk' });
  assert.equal(mergeText('2 onions', '1 onion'), '3 onions');
  assert.equal(mergeText('500g mince', '1kg mince'), '1.5kg mince');
  assert.equal(mergeText('Milk', 'milk'), 'Milk');
  assert.equal(mergeText('2 cans tomatoes', '500g tomatoes'), null);
  assert.equal(mergeText('Milk', 'Bread'), null);
  assert.equal(aisleOf('Frozen peas').id, 'frozen');
  assert.equal(aisleOf('2 tbsp olive oil').id, 'pantry');
  assert.equal(aisleOf('Sweet potatoes').id, 'fruitveg');
  assert.equal(aisleOf('Mystery').id, 'other');
  assert.equal(placeFor(starter, 'Yoghurt'), 'tmilk');
  assert.equal(placeFor(starter, 'Rice'), 'tbread');
  assert.equal(placeFor(starter, 'Batteries'), '');
  assert.equal(storeLink('woolworths', '2 tomatoes (ripe)'), 'https://www.woolworths.com.au/shop/search/products?searchTerm=tomatoes');
  assert.equal(storeLink('coles', 'Milk', { milk: { coles: 'https://www.coles.com.au/product/x-1' } }), 'https://www.coles.com.au/product/x-1');
  assert.equal(cleanProductUrl('woolworths', 'https://www.woolworths.com.au/shop/productdetails/888140/milk?utm=1'), 'https://www.woolworths.com.au/shop/productdetails/888140/milk');
  assert.equal(cleanProductUrl('woolworths', 'https://evil.example/shop/productdetails/1'), null);
  assert.equal(cleanProductUrl('coles', 'javascript:alert(1)'), null);
  assert.equal(listAsText([{ type: 'todo', text: 'Milk' }, { type: 'todo', text: 'Apples' }, { type: 'todo', text: 'Rice', checked: true }], { grouped: true }),
    'Fruit and veg\n- Apples\n\nDairy, eggs and fridge\n- Milk');
});

test('shopping lists: mark, list, add many, tick (remembered), favourites, clear', async () => {
  const { env, owner } = await setup();
  let r = await owner('GET', '/api/v1/shopping/shoplist0001');
  assert.equal(r.data.list.shop, null, 'a plain list until marked');
  r = await owner('PUT', '/api/v1/shopping/shoplist0001', { list: true });
  assert.equal(r.status, 200);
  r = await owner('GET', '/api/v1/shopping');
  assert.deepEqual(r.data.lists.map((l) => [l.id, l.left]), [['shoplist0001', 3]]);

  r = await owner('POST', '/api/v1/shopping/shoplist0001/add', { lines: ['2 bananas', '- Yoghurt', '1 banana', 'Batteries', 'milk'] });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.equal(r.data.added, 2);
  assert.equal(r.data.merged, 3);
  assert.deepEqual((await todos(owner)).map((b) => b.text), ['3 bananas', 'Milk', 'Yoghurt', 'Bread', 'Batteries']);

  // Ticking remembers the item as bought (without the amount).
  const items = await todos(owner);
  const ban = items.find((b) => b.text === '3 bananas');
  r = await owner('POST', '/api/v1/shopping/shoplist0001/ops', { ops: [{ op: 'check', id: ban.id, checked: true }] });
  assert.equal(r.status, 200);
  assert.deepEqual(r.data.list.shop.recent.map((x) => [x.name, x.n]), [['bananas', 1]]);

  r = await owner('POST', '/api/v1/shopping/shoplist0001/fav', { name: '2L Milk', on: true });
  assert.deepEqual(r.data.favs, ['Milk']);
  r = await owner('POST', '/api/v1/shopping/shoplist0001/fav', { name: 'milk', on: false });
  assert.deepEqual(r.data.favs, []);

  // Done shopping: ticked items go.
  r = await owner('POST', '/api/v1/shopping/shoplist0001/ops', { ops: [{ op: 'clear' }] });
  assert.ok(!r.data.list.blocks.some((b) => b.type === 'todo' && b.checked));
  assert.equal(r.data.list.blocks.filter((b) => b.type === 'todo').length, 4);

  // The list link gets the same screen data, and can add, star and tick too.
  r = await owner('PATCH', '/api/v1/pages/shoplist0001', { edit: true });
  const key = r.data.edit_key;
  const shopper = visitor(env);
  r = await shopper('GET', `/api/public/list/${key}`);
  assert.deepEqual(r.data.list.shop.recent.map((x) => x.name), ['bananas']);
  r = await shopper('POST', `/api/public/list/${key}/add`, { lines: ['2 milk'] });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.equal(r.data.merged, 1);
  r = await shopper('POST', `/api/public/list/${key}/fav`, { name: 'Bread', on: true });
  assert.deepEqual(r.data.favs, ['Bread']);
  const bread = (await todos(owner)).find((b) => b.text === 'Bread');
  r = await shopper('POST', `/api/public/list/${key}/ops`, { ops: [{ op: 'check', id: bread.id, checked: true }] });
  assert.deepEqual(r.data.list.shop.recent.map((x) => x.name).sort(), ['Bread', 'bananas']);

  // Back to a plain page: off the Shopping list, nothing remembered.
  r = await owner('PUT', '/api/v1/shopping/shoplist0001', { list: false });
  r = await owner('GET', '/api/v1/shopping');
  assert.deepEqual(r.data.lists, []);
  r = await shopper('POST', `/api/public/list/${key}/fav`, { name: 'Bread', on: true });
  assert.equal(r.status, 400);
  r = await owner('POST', '/api/v1/shopping/nosuchpage1/add', { lines: ['x'] });
  assert.equal(r.status, 404);
});

test('store products picked on the list page are remembered for every list', async () => {
  const { env, owner } = await setup();
  let r = await owner('PATCH', '/api/v1/pages/shoplist0001', { edit: true });
  const key = r.data.edit_key;
  await owner('PUT', '/api/v1/shopping/shoplist0001', { list: true });
  const shopper = visitor(env);
  r = await shopper('POST', `/api/public/list/${key}/product`, { name: '2L Milk', store: 'woolworths', url: 'https://www.woolworths.com.au/shop/productdetails/888140/milk?x=1' });
  assert.equal(r.status, 200);
  assert.deepEqual(r.data.products, { milk: { woolworths: 'https://www.woolworths.com.au/shop/productdetails/888140/milk' } });
  r = await shopper('GET', `/api/public/list/${key}`);
  assert.deepEqual(r.data.list.shop.products.milk, { woolworths: 'https://www.woolworths.com.au/shop/productdetails/888140/milk' });
  r = await shopper('POST', `/api/public/list/${key}/product`, { name: 'Milk', store: 'woolworths', url: 'https://phish.example/x' });
  assert.equal(r.status, 400);
  r = await shopper('POST', `/api/public/list/${key}/product`, { name: 'Milk', store: 'aldi', url: null });
  assert.equal(r.status, 400);
  r = await shopper('POST', `/api/public/list/${key}/product`, { name: 'milk', store: 'woolworths', url: null });
  assert.deepEqual(r.data.products, {});
  r = await shopper('POST', '/api/public/list/notarealkeynotarealkey/product', { name: 'Milk', store: 'coles', url: null });
  assert.equal(r.status, 404);
});
