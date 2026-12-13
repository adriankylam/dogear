// Feeds kept on this device for reading offline: every article the Feeds tab has loaded (and
// its full text, once fetched) is saved in IndexedDB for a number of days (7 by default, up
// to 30, set in the Feeds options). Lists that were open are kept too, so they show with no
// signal. Old articles are pruned; "Clear saved articles" empties it all.

const DB = 'dogear-feeds';
const DAY = 86400e3;
let dbp = null;
function db() {
  if (!dbp) {
    dbp = new Promise((resolve, reject) => {
      const req = indexedDB.open(DB, 1);
      req.onupgradeneeded = () => { req.result.createObjectStore('items', { keyPath: 'id' }); req.result.createObjectStore('lists'); };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    }).catch(() => null);
  }
  return dbp;
}
const done = (tx) => new Promise((resolve) => { tx.oncomplete = () => resolve(true); tx.onerror = () => resolve(false); tx.onabort = () => resolve(false); });

export const KEEP_CHOICES = [7, 14, 30];
export function keepDays() {
  const n = Number(localStorage.getItem('dogear:fd:keep') || 7);
  return KEEP_CHOICES.includes(n) ? n : 7;
}
export function setKeepDays(n) { localStorage.setItem('dogear:fd:keep', String(n)); prune(); }

/** Saves a loaded list (ids in order) and its articles. Full text already saved is kept. */
export async function saveList(key, items, more) {
  const d = await db();
  if (!d) return;
  const now = Date.now();
  const tx = d.transaction(['items', 'lists'], 'readwrite');
  const st = tx.objectStore('items');
  for (const it of items) {
    const r = st.get(it.id);
    r.onsuccess = () => {
      const old = r.result;
      const { fullHtml, ...plain } = it;
      st.put({ id: it.id, item: plain, fullHtml: (typeof fullHtml === 'string' && fullHtml) || (old && old.fullHtml) || null, savedAt: now });
    };
  }
  tx.objectStore('lists').put({ ids: items.map((x) => x.id), more: more || null, at: now }, key);
  return done(tx);
}

/** Saves the full text of one article. */
export async function saveFull(id, html) {
  const d = await db();
  if (!d || !html) return;
  const tx = d.transaction('items', 'readwrite');
  const st = tx.objectStore('items');
  const r = st.get(id);
  r.onsuccess = () => { if (r.result) st.put({ ...r.result, fullHtml: html, savedAt: Date.now() }); };
  return done(tx);
}

/** Read and star changes, so the saved copy matches. */
export async function saveState(item) {
  const d = await db();
  if (!d) return;
  const tx = d.transaction('items', 'readwrite');
  const st = tx.objectStore('items');
  const r = st.get(item.id);
  r.onsuccess = () => { if (r.result) st.put({ ...r.result, item: { ...r.result.item, read: item.read, starred: item.starred } }); };
  return done(tx);
}

/** A saved list: { items, more, at } or null. */
export async function loadList(key) {
  const d = await db();
  if (!d) return null;
  const list = await new Promise((resolve) => { const r = d.transaction('lists').objectStore('lists').get(key); r.onsuccess = () => resolve(r.result || null); r.onerror = () => resolve(null); });
  if (!list) return null;
  const all = await Promise.all(list.ids.map((id) => getItem(id)));
  return { items: all.filter(Boolean).map((x) => ({ ...x.item, fullHtml: x.fullHtml || undefined })), more: null, at: list.at };
}

/** One saved article (with fullHtml when it was fetched), or null. */
export async function getItem(id) {
  const d = await db();
  if (!d) return null;
  return new Promise((resolve) => { const r = d.transaction('items').objectStore('items').get(id); r.onsuccess = () => resolve(r.result || null); r.onerror = () => resolve(null); });
}

/** Ids of saved articles that still have no full text (newest first), for fetching ahead. */
export async function missingFull(ids) {
  const out = [];
  for (const id of ids) { const x = await getItem(id); if (x && !x.fullHtml) out.push(id); }
  return out;
}

/** Drops articles saved longer ago than the chosen number of days. */
export async function prune() {
  const d = await db();
  if (!d) return;
  const cut = Date.now() - keepDays() * DAY;
  const tx = d.transaction('items', 'readwrite');
  const req = tx.objectStore('items').openCursor();
  req.onsuccess = () => { const c = req.result; if (!c) return; if ((c.value.savedAt || 0) < cut) c.delete(); c.continue(); };
  return done(tx);
}

/** Empties everything saved. Returns the number of articles removed. */
export async function clearAll() {
  const d = await db();
  if (!d) return 0;
  const n = await count();
  const tx = d.transaction(['items', 'lists'], 'readwrite');
  tx.objectStore('items').clear(); tx.objectStore('lists').clear();
  await done(tx);
  return n;
}

export async function count() {
  const d = await db();
  if (!d) return 0;
  return new Promise((resolve) => { const r = d.transaction('items').objectStore('items').count(); r.onsuccess = () => resolve(r.result || 0); r.onerror = () => resolve(0); });
}
