// Plain text and page links from a page's blocks (the server never renders the HTML; the
// page cleans inline HTML with an allowlist before showing it, see public/assets/inline.js).

const ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', '#39': "'", nbsp: ' ', apos: "'" };

export function stripTags(html) {
  return String(html || '')
    .replace(/<br\s*\/?>/gi, ' ')
    .replace(/<[^>]*>/g, '')
    .replace(/&(#\d+|#x[0-9a-f]+|[a-z0-9]+);/gi, (m, e) => {
      const k = e.toLowerCase();
      if (ENTITIES[k]) return ENTITIES[k];
      if (k.startsWith('#x')) return String.fromCodePoint(parseInt(k.slice(2), 16) || 32);
      if (k.startsWith('#')) return String.fromCodePoint(Number(k.slice(1)) || 32);
      return m;
    });
}

export const ID_RE = /^[A-Za-z0-9_-]{8,32}$/;

// Text worth searching: every block's text, table cells, captions and file names.
export function searchText(blocks, props) {
  const out = [];
  for (const b of Array.isArray(blocks) ? blocks : []) {
    if (!b || typeof b !== 'object') continue;
    if (b.text) out.push(stripTags(b.text));
    if (b.caption) out.push(stripTags(b.caption));
    if (b.name) out.push(String(b.name));
    if (Array.isArray(b.rows)) for (const row of b.rows) if (Array.isArray(row)) for (const c of row) out.push(stripTags(c));
  }
  if (props && typeof props === 'object') {
    for (const v of Object.values(props)) {
      if (typeof v === 'string') out.push(v);
      else if (Array.isArray(v)) out.push(v.filter((x) => typeof x === 'string').join(' '));
    }
  }
  return out.join('\n').replace(/[ \t]+/g, ' ').slice(0, 200000);
}

// Pages this page points at: mentions (data-page="id") and page/link blocks.
export function pageLinks(blocks) {
  const ids = new Set();
  const scan = (html) => {
    for (const m of String(html || '').matchAll(/data-page="([A-Za-z0-9_-]{8,32})"/g)) ids.add(m[1]);
  };
  for (const b of Array.isArray(blocks) ? blocks : []) {
    if (!b || typeof b !== 'object') continue;
    scan(b.text); scan(b.caption);
    if ((b.type === 'link') && typeof b.page === 'string' && ID_RE.test(b.page)) ids.add(b.page);
    if (Array.isArray(b.rows)) for (const row of b.rows) if (Array.isArray(row)) for (const c of row) scan(c);
  }
  return [...ids].slice(0, 500);
}

// File keys a page uses (pictures and files), so deleting a page can delete its files.
export function fileKeys(blocks) {
  const keys = new Set();
  for (const b of Array.isArray(blocks) ? blocks : []) {
    if (b && typeof b.file === 'string' && /^[A-Za-z0-9_-]{8,40}$/.test(b.file)) keys.add(b.file);
  }
  return [...keys];
}
