// Read-only view of a shared page: /share/#KEY reads /api/public/KEY (one row).
import { renderReadOnly, esc } from '/share/render.js';

const $ = (id) => document.getElementById(id);
const KEY_RE = /^[A-Za-z0-9_-]{16,40}$/;

function say(text) {
  $('msg').textContent = text;
  $('msg').hidden = false;
  $('page').hidden = true;
  $('cover').hidden = true;
}

async function load() {
  const key = location.hash.slice(1);
  if (!KEY_RE.test(key)) return say('This link is missing part of its address. Ask for the link again.');
  let res;
  try {
    res = await fetch(`/api/public/${key}`, { headers: { accept: 'application/json' } });
  } catch {
    return say("You're offline, so this page can't load. Try again once you're connected.");
  }
  if (res.status === 404) return say('This page is no longer shared, or the link is wrong.');
  if (res.status === 429) return say('Too many requests just now. Wait a minute and reload.');
  if (!res.ok) return say('This page could not load. Try again in a minute.');
  const { page } = await res.json();
  const title = page.title || 'Untitled';
  document.title = `${title} · Dogear`;
  $('title').textContent = title;
  $('icon').textContent = page.icon || '';
  $('icon').hidden = !page.icon;
  if (page.cover) { $('cover').dataset.cover = page.cover; $('cover').hidden = false; }
  const when = new Date(page.updated_at);
  $('when').textContent = isNaN(when) ? '' : `Updated ${when.toLocaleDateString(undefined, { day: 'numeric', month: 'long', year: 'numeric' })}`;
  $('body').innerHTML = renderReadOnly(page.content || [], {
    fileUrl: (f) => `/api/public/${key}/files/${encodeURIComponent(f)}`,
  });
  // Links to other private pages can't be followed by visitors: show them as plain text.
  for (const a of $('body').querySelectorAll('a[data-page], a.mention')) {
    const span = document.createElement('span');
    span.className = 'sh-private';
    span.title = 'A private page';
    span.innerHTML = esc(a.textContent);
    a.replaceWith(span);
  }
  $('msg').hidden = true;
  $('page').hidden = false;
}

addEventListener('hashchange', load);
load();
