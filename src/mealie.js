// A small client for Adrian's self-hosted Mealie (recipes, meal plans, shopping lists).
// Secrets: MEALIE_URL (https://...), MEALIE_TOKEN (Mealie: Profile > API Tokens).
// If Mealie sits behind Cloudflare Access: MEALIE_ACCESS_ID + MEALIE_ACCESS_SECRET (a service token).
// Paths are Mealie 2+ ("households"). Each call is one subrequest; callers keep under the
// Workers limit of 50 per request.

export class MealieError extends Error {
  constructor(message, status = 502) { super(message); this.status = status; }
}

export function mealieReady(env) {
  return !!(env.MEALIE_URL && env.MEALIE_TOKEN);
}

function base(env) {
  let u;
  try { u = new URL(env.MEALIE_URL); } catch { throw new MealieError('MEALIE_URL is not a valid address', 500); }
  if (u.protocol !== 'https:' && !(u.hostname === 'localhost' || u.hostname === '127.0.0.1')) throw new MealieError('MEALIE_URL must start with https://', 500);
  return u.origin + u.pathname.replace(/\/+$/, '');
}

export async function mealie(env, method, path, body, { fetchImpl = globalThis.fetch } = {}) {
  if (!mealieReady(env)) throw new MealieError('Mealie is not set up: add the MEALIE_URL and MEALIE_TOKEN secrets', 400);
  const headers = { authorization: `Bearer ${env.MEALIE_TOKEN}`, accept: 'application/json' };
  if (env.MEALIE_ACCESS_ID && env.MEALIE_ACCESS_SECRET) {
    headers['cf-access-client-id'] = env.MEALIE_ACCESS_ID;
    headers['cf-access-client-secret'] = env.MEALIE_ACCESS_SECRET;
  }
  if (body !== undefined) headers['content-type'] = 'application/json';
  let res;
  try {
    res = await fetchImpl(`${base(env)}${path}`, {
      method, headers, body: body === undefined ? undefined : JSON.stringify(body),
      redirect: 'manual', signal: AbortSignal.timeout(10000),
    });
  } catch (err) {
    throw new MealieError(err && err.name === 'TimeoutError' ? 'Mealie took too long to answer' : "Can't reach Mealie (is it online and reachable from the internet?)");
  }
  if (res.status >= 300 && res.status < 400) throw new MealieError('Mealie redirected the request (a sign-in page in front of it? Add MEALIE_ACCESS_ID and MEALIE_ACCESS_SECRET)');
  if (res.status === 401 || res.status === 403) throw new MealieError('Mealie refused the API token (make a new one under Profile > API Tokens)');
  if (res.status === 404) throw new MealieError('Mealie has no such item (or it is older than version 2)', 404);
  if (!res.ok) throw new MealieError(`Mealie answered ${res.status}`);
  if (res.status === 204) return null;
  return res.json().catch(() => null);
}

const itemsOf = (data) => (Array.isArray(data) ? data : (data && Array.isArray(data.items) ? data.items : []));

export async function shoppingLists(env, opts) {
  const data = await mealie(env, 'GET', '/api/households/shopping/lists?perPage=100&orderBy=name&orderDirection=asc', undefined, opts);
  return itemsOf(data).map((l) => ({ id: l.id, name: l.name || 'Untitled list' }));
}

export async function shoppingList(env, id, opts) {
  const l = await mealie(env, 'GET', `/api/households/shopping/lists/${encodeURIComponent(id)}`, undefined, opts);
  return { id: l.id, name: l.name, items: (l.listItems || []).map((i) => ({ id: i.id, text: itemText(i), checked: !!i.checked, raw: i })) };
}

// What Mealie shows for an item.
export function itemText(i) {
  return String(i.display || i.note || (i.food && i.food.name) || '').replace(/\s+/g, ' ').trim();
}

export async function addItem(env, listId, text, checked, opts) {
  const out = await mealie(env, 'POST', '/api/households/shopping/items', {
    shoppingListId: listId, note: text, quantity: 0, checked: !!checked, display: text,
  }, opts);
  // Mealie may fold it into an item that's already there, so it can come back as "updated".
  const made = (out && (out.createdItems && out.createdItems[0])) || (out && out.updatedItems && out.updatedItems[0]) || (out && out.id ? out : null);
  return made ? made.id : null;
}

export async function updateItem(env, item, change, opts) {
  const body = { ...item.raw, ...change };
  if ('note' in change) Object.assign(body, { quantity: 0, foodId: null, food: null, unitId: null, unit: null, display: change.note });
  await mealie(env, 'PUT', `/api/households/shopping/items/${encodeURIComponent(item.id)}`, body, opts);
}

export async function deleteItem(env, id, opts) {
  await mealie(env, 'DELETE', `/api/households/shopping/items/${encodeURIComponent(id)}`, undefined, opts);
}

export async function searchRecipes(env, q, opts) {
  const qs = new URLSearchParams({ perPage: '20', page: '1', orderBy: 'name', orderDirection: 'asc' });
  if (q) qs.set('search', q);
  const data = await mealie(env, 'GET', `/api/recipes?${qs}`, undefined, opts);
  return itemsOf(data).map((r) => ({ id: r.id, slug: r.slug, name: r.name, servings: r.recipeServings || r.recipeYieldQuantity || null }));
}

export async function recipe(env, slug, opts) {
  const r = await mealie(env, 'GET', `/api/recipes/${encodeURIComponent(slug)}`, undefined, opts);
  return { slug: r.slug, name: r.name, ingredients: r.recipeIngredient || [] };
}

export async function mealPlan(env, start, end, opts) {
  const qs = new URLSearchParams({ start_date: start, end_date: end, perPage: '100' });
  const data = await mealie(env, 'GET', `/api/households/mealplans?${qs}`, undefined, opts);
  return itemsOf(data).map((m) => ({
    date: m.date, type: m.entryType || '', title: m.title || (m.recipe && m.recipe.name) || '',
    recipe: m.recipe ? { slug: m.recipe.slug, name: m.recipe.name } : null,
  }));
}
