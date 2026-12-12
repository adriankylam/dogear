// A stand-in Mealie (v2+ API shapes) for tests and the local server: shopping lists, recipes,
// meal plans. install() swaps globalThis.fetch for calls to MEALIE_URL.
export function fakeMealie({ url = 'https://mealie.example' } = {}) {
  let n = 0;
  const id = () => `00000000-0000-4000-8000-${String(++n).padStart(12, '0')}`;
  const lists = new Map([['list-a', { id: 'list-a', name: 'Groceries', listItems: [] }], ['list-b', { id: 'list-b', name: 'Hardware', listItems: [] }]]);
  const recipes = new Map([
    ['spag-bol', { id: 'r1', slug: 'spag-bol', name: 'Spaghetti bolognese', recipeServings: 4, recipeIngredient: [
      { quantity: 500, unit: { name: 'gram', abbreviation: 'g' }, food: { name: 'beef mince' } },
      { quantity: 2, unit: null, food: { name: 'onions' } },
      { quantity: 0, unit: null, food: null, note: '1 tin crushed tomatoes', display: '1 tin crushed tomatoes' },
    ] }],
    ['salad', { id: 'r2', slug: 'salad', name: 'Green salad', recipeIngredient: [{ quantity: 1, food: { name: 'onion' } }, { display: 'Lettuce' }] }],
  ]);
  const calls = [];
  const all = () => [...lists.values()].flatMap((l) => l.listItems);
  const send = (status, body) => new Response(body === undefined ? null : JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

  async function handle(req) {
    const u = new URL(req.url);
    const p = u.pathname;
    calls.push(`${req.method} ${p}`);
    if (req.headers.get('authorization') !== 'Bearer tok') return send(401, { detail: 'no' });
    const body = req.method === 'GET' || req.method === 'DELETE' ? null : await req.json();
    if (req.method === 'GET' && p === '/api/households/shopping/lists') return send(200, { items: [...lists.values()].map(({ id, name }) => ({ id, name })) });
    let m = /^\/api\/households\/shopping\/lists\/([^/]+)$/.exec(p);
    if (req.method === 'GET' && m) return lists.has(m[1]) ? send(200, lists.get(m[1])) : send(404, {});
    if (req.method === 'POST' && p === '/api/households/shopping/items') {
      const l = lists.get(body.shoppingListId);
      if (!l) return send(404, {});
      const item = { id: id(), shoppingListId: l.id, note: body.note, quantity: body.quantity, checked: !!body.checked, display: body.note, food: null, unit: null };
      l.listItems.push(item);
      return send(201, { createdItems: [item], updatedItems: [], deletedItems: [] });
    }
    m = /^\/api\/households\/shopping\/items\/([^/]+)$/.exec(p);
    if (m) {
      const item = all().find((i) => i.id === m[1]);
      if (!item) return send(404, {});
      if (req.method === 'PUT') { Object.assign(item, body, { display: body.food ? item.display : body.note || item.display }); return send(200, { updatedItems: [item] }); }
      if (req.method === 'DELETE') { for (const l of lists.values()) l.listItems = l.listItems.filter((i) => i.id !== m[1]); return send(200, { deletedItems: [item] }); }
    }
    if (req.method === 'GET' && p === '/api/recipes') {
      const q = (u.searchParams.get('search') || '').toLowerCase();
      return send(200, { items: [...recipes.values()].filter((r) => r.name.toLowerCase().includes(q)) });
    }
    m = /^\/api\/recipes\/([^/]+)$/.exec(p);
    if (req.method === 'GET' && m) return recipes.has(m[1]) ? send(200, recipes.get(m[1])) : send(404, {});
    if (req.method === 'GET' && p === '/api/households/mealplans') {
      return send(200, { items: [{ date: u.searchParams.get('start_date'), entryType: 'dinner', title: '', recipe: { slug: 'spag-bol', name: 'Spaghetti bolognese' } }] });
    }
    return send(404, {});
  }

  const fake = {
    url, lists, recipes, calls,
    // Mealie-side edits, as if someone used Mealie.
    add(listId, note, checked = false) { const item = { id: id(), shoppingListId: listId, note, display: note, checked, quantity: 0 }; lists.get(listId).listItems.push(item); return item; },
    find(text) { return all().find((i) => i.display === text); },
    remove(itemId) { for (const l of lists.values()) l.listItems = l.listItems.filter((i) => i.id !== itemId); },
    env: { MEALIE_URL: url, MEALIE_TOKEN: 'tok' },
    install() {
      const real = globalThis.fetch;
      globalThis.fetch = (input, init) => {
        const req = new Request(input, init);
        if (req.url.startsWith(url)) return handle(req);
        return real(input, init);
      };
      return () => { globalThis.fetch = real; };
    },
  };
  return fake;
}
