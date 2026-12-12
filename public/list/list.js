// A shared list (/list/#KEY): anyone with the link can add, tick, change and remove items, with
// no sign-in. The screen itself is shared with the app (shopui.js); this file only says which
// API to call.
import { mountShopList } from '/list/shopui.js';

const KEY_RE = /^[A-Za-z0-9_-]{20,40}$/;
const key = location.hash.slice(1);

async function call(method, path, body) {
  const res = await fetch(path, {
    method,
    headers: body ? { 'content-type': 'application/json', 'x-dogear': '1' } : { accept: 'application/json' },
    body: body ? JSON.stringify(body) : undefined,
    cache: 'no-store',
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const e = new Error((data.error && (data.error.message || data.error)) || `Error ${res.status}`);
    e.status = res.status;
    if (res.status === 404) e.message = 'This list is no longer shared, or the link is wrong. Ask for the link again.';
    throw e;
  }
  return data;
}

addEventListener('hashchange', () => location.reload());

const host = document.getElementById('list');
if (!KEY_RE.test(key)) host.innerHTML = '<p class="ls-msg muted">This link is missing part of its address. Ask for the link again.</p>';
else {
  const base = `/api/public/list/${key}`;
  const view = mountShopList(host, {
    id: key,
    get: () => call('GET', base),
    ops: (ops) => call('POST', `${base}/ops`, { ops }),
    add: (lines) => call('POST', `${base}/add`, { lines }),
    fav: (name, on) => call('POST', `${base}/fav`, { name, on }),
    product: (name, store, url) => call('POST', `${base}/product`, { name, store, url }),
  });
  // Title in the browser tab once the list has loaded.
  const t = setInterval(() => { if (view.list) { document.title = `${view.list.title || 'List'} · Dogear`; clearInterval(t); } }, 300);
}
