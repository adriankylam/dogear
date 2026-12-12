import test from 'node:test';
import assert from 'node:assert/strict';
import { freshEnv, client } from './helpers.js';
import { handle } from '../src/worker.js';
import { fakeMealie } from './fake-mealie.js';
import { reconcile } from '../src/shopping.js';
import { parseItem, mergeText, aisleOf, placeFor, storeLink, cleanProductUrl, listAsText, ingredientText } from '../public/list/shopping.js';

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

async function setup(extra = {}) {
  const mealie = fakeMealie();
  const env = freshEnv({ ...mealie.env, ...extra });
  const owner = client(env);
  await owner('POST', '/api/v1/pages', { id: 'shoplist0001', title: 'Shopping', content: starter });
  return { env, owner, mealie };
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
  assert.equal(ingredientText({ quantity: 2, unit: { abbreviation: 'tbsp' }, food: { name: 'olive oil' } }, 1.5), '3 tbsp olive oil');
});

test('reconcile: three-way compare', () => {
  const blocks = [
    { id: 'a', type: 'todo', text: 'Milk', checked: true, mealie: 'm1' }, // ticked here
    { id: 'b', type: 'todo', text: 'Eggs', checked: false, mealie: 'm2' }, // ticked in Mealie
    { id: 'c', type: 'todo', text: 'Bread', checked: false }, // new here
    { id: 'd', type: 'todo', text: 'Jam', checked: false, mealie: 'm4' }, // deleted in Mealie
  ];
  const items = [
    { id: 'm1', text: 'Milk', checked: false }, { id: 'm2', text: 'Eggs', checked: true },
    { id: 'm3', text: 'Rice', checked: false }, // new in Mealie
    { id: 'm5', text: 'Tea', checked: false }, // deleted here
  ];
  const seen = { m1: { t: 'Milk', c: false }, m2: { t: 'Eggs', c: false }, m4: { t: 'Jam', c: false }, m5: { t: 'Tea', c: false } };
  const r = reconcile(blocks, items, seen);
  assert.deepEqual(r.toMealie.update.map((u) => [u.item.id, u.change]), [['m1', { checked: true }]]);
  assert.deepEqual(r.toMealie.remove, ['m5']);
  assert.deepEqual(r.toMealie.add.map((a) => a.text), ['Bread']);
  assert.ok(r.changes.some((c) => c.op === 'set' && c.id === 'b' && c.fields.checked === true));
  assert.ok(r.changes.some((c) => c.op === 'remove' && c.id === 'd'));
  assert.ok(r.changes.some((c) => c.op === 'add' && c.block.text === 'Rice' && c.block.mealie === 'm3'));
});

test('Mealie: link, two-way sync, recipes, meal plan', async () => {
  const { env, owner, mealie } = await setup();
  const restore = mealie.install();
  try {
    let r = await owner('GET', '/api/v1/mealie');
    assert.equal(r.status, 200);
    assert.deepEqual(r.data.lists.map((l) => l.name), ['Groceries', 'Hardware']);

    mealie.add('list-a', 'Yoghurt');
    r = await owner('PUT', '/api/v1/shopping/shoplist0001', { mealie: 'list-a', name: 'Groceries' });
    assert.equal(r.status, 200, JSON.stringify(r.data));
    let items = await todos(owner);
    assert.deepEqual(items.map((b) => b.text), ['Bananas', 'Milk', 'Yoghurt', 'Bread'], 'Yoghurt came in under Fridge');
    assert.ok(items.every((b) => b.mealie), 'every item is paired');
    assert.deepEqual(mealie.lists.get('list-a').listItems.map((i) => i.display).sort(), ['Bananas', 'Bread', 'Milk', 'Yoghurt']);

    // Ticked in Mealie, deleted in Mealie, added in Mealie.
    mealie.find('Milk').checked = true;
    mealie.remove(mealie.find('Bread').id);
    mealie.add('list-a', 'Frozen peas');
    r = await owner('POST', '/api/v1/shopping/shoplist0001/sync');
    assert.equal(r.status, 200);
    items = await todos(owner);
    assert.deepEqual(items.map((b) => [b.text, b.checked]), [['Bananas', false], ['Milk', true], ['Yoghurt', false], ['Frozen peas', false]]);

    // Ticked and deleted here (by a shopper with the list link), then synced when the list opens.
    r = await owner('PATCH', '/api/v1/pages/shoplist0001', { edit: true });
    const key = r.data.edit_key;
    const shopper = visitor(env);
    r = await shopper('GET', `/api/public/list/${key}`);
    assert.equal(r.data.list.shop.mealie, true);
    const yog = r.data.list.blocks.find((b) => b.text === 'Yoghurt');
    const ban = r.data.list.blocks.find((b) => b.text === 'Bananas');
    r = await shopper('POST', `/api/public/list/${key}/ops`, { ops: [{ op: 'check', id: yog.id, checked: true }, { op: 'delete', id: ban.id }, { op: 'add', text: 'Rice' }] });
    assert.equal(r.status, 200);
    // Too soon after the last sync: skipped.
    r = await shopper('POST', `/api/public/list/${key}/sync`, {});
    assert.equal(r.data.recent, true);
    r = await owner('POST', '/api/v1/shopping/shoplist0001/sync');
    assert.equal(r.status, 200);
    const inMealie = mealie.lists.get('list-a').listItems.map((i) => [i.display, i.checked]).sort();
    assert.deepEqual(inMealie, [['Frozen peas', false], ['Milk', true], ['Rice', false], ['Yoghurt', true]]);

    // Recipes: amounts added up with what's there, new items under their aisle, sent to Mealie.
    r = await owner('POST', '/api/v1/shopping/shoplist0001/add', { recipes: [{ slug: 'spag-bol', scale: 1 }, { slug: 'salad' }] });
    assert.equal(r.status, 200, JSON.stringify(r.data));
    assert.deepEqual(r.data.recipes, ['Spaghetti bolognese', 'Green salad']);
    items = await todos(owner);
    assert.ok(items.some((b) => b.text === '3 onions'), JSON.stringify(items.map((b) => b.text)));
    assert.ok(items.some((b) => b.text === '500 g beef mince'));
    assert.ok(mealie.find('3 onions'), 'merged amount reached Mealie');
    assert.ok(items.every((b) => b.mealie));

    r = await owner('GET', '/api/v1/mealie/recipes?q=salad');
    assert.deepEqual(r.data.recipes.map((x) => x.slug), ['salad']);
    r = await owner('GET', '/api/v1/mealie/mealplan?days=7');
    assert.equal(r.data.meals[0].recipe.slug, 'spag-bol');

    // A product picked for an item is remembered for every list.
    r = await shopper('POST', `/api/public/list/${key}/product`, { name: '2L Milk', store: 'woolworths', url: 'https://www.woolworths.com.au/shop/productdetails/888140/milk?x=1' });
    assert.equal(r.status, 200);
    assert.deepEqual(r.data.products, { milk: { woolworths: 'https://www.woolworths.com.au/shop/productdetails/888140/milk' } });
    r = await shopper('POST', `/api/public/list/${key}/product`, { name: 'Milk', store: 'woolworths', url: 'https://phish.example/x' });
    assert.equal(r.status, 400);

    // Unlinking stops the sync; nothing is deleted on either side.
    r = await owner('PUT', '/api/v1/shopping/shoplist0001', { mealie: null });
    assert.equal(r.status, 200);
    const before = mealie.lists.get('list-a').listItems.length;
    r = await owner('POST', '/api/v1/shopping/shoplist0001/sync');
    assert.equal(r.data.synced, false);
    assert.equal(mealie.lists.get('list-a').listItems.length, before);
  } finally { restore(); }
});

test('Mealie problems come back as readable errors', async () => {
  const { owner, mealie } = await setup({ MEALIE_TOKEN: 'wrong' });
  const restore = mealie.install();
  try {
    const r = await owner('GET', '/api/v1/mealie');
    assert.equal(r.status, 502);
    assert.match(r.data.error, /refused the API token/);
  } finally { restore(); }
  const { owner: o2 } = await setup({ MEALIE_URL: '', MEALIE_TOKEN: '' });
  const r2 = await o2('GET', '/api/v1/mealie');
  assert.deepEqual(r2.data, { ready: false, lists: [] });
});
