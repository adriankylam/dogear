// Dogear blocks: the allowlist cleaner for inline text and a read-only renderer.
// Used by the app (public/assets/) and by shared pages (public/share/), which is why it
// lives here: /share/ is the one static folder Cloudflare Access lets anyone load.
//
// A page's content is a flat array of blocks. Nesting is an `indent` level (0-8); a toggle
// hides the blocks after it that are indented deeper.
//   { id, type, text, indent, checked, collapsed, color, emoji, lang, file, name, size,
//     caption, width, rows, page, title }

export const TYPES = {
  p: { label: 'Text', text: true, hint: 'Plain text' },
  h1: { label: 'Heading 1', text: true, hint: 'Big section heading', md: '#' },
  h2: { label: 'Heading 2', text: true, hint: 'Medium heading', md: '##' },
  h3: { label: 'Heading 3', text: true, hint: 'Small heading', md: '###' },
  ul: { label: 'Bulleted list', text: true, list: true, hint: 'A simple list', md: '-' },
  ol: { label: 'Numbered list', text: true, list: true, hint: 'A list with numbers', md: '1.' },
  todo: { label: 'To-do', text: true, list: true, hint: 'Track tasks with a checkbox', md: '[]' },
  toggle: { label: 'Toggle', text: true, list: true, hint: 'Hide what is indented under it', md: '>>' },
  quote: { label: 'Quote', text: true, hint: 'Set a quote apart', md: '>' },
  callout: { label: 'Callout', text: true, hint: 'Make a note stand out', md: '!' },
  code: { label: 'Code', text: true, code: true, hint: 'Code, kept as typed', md: '```' },
  divider: { label: 'Divider', hint: 'A line between parts', md: '---' },
  table: { label: 'Table', hint: 'A simple grid of cells' },
  image: { label: 'Picture', hint: 'Upload a picture' },
  file: { label: 'File', hint: 'Upload any file' },
  page: { label: 'Page', hint: 'A page inside this one' },
  link: { label: 'Link to page', hint: 'Point to another page' },
  db: { label: 'Database', hint: 'A table, board, list or calendar' },
};

export const COLORS = ['gray', 'brown', 'orange', 'yellow', 'green', 'blue', 'purple', 'pink', 'red'];
// A block colour is a text colour ('red') or a background ('red-bg').
export const blockColor = (c) => (COLORS.includes(String(c || '').replace(/-bg$/, '')) ? c : null);

const TAG_MAP = { B: 'b', STRONG: 'b', I: 'i', EM: 'i', U: 'u', S: 's', STRIKE: 's', DEL: 's', CODE: 'code', MARK: 'mark', A: 'a', BR: 'br', SPAN: 'span' };

export function esc(s) {
  return String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

export function safeUrl(href) {
  const h = String(href || '').trim();
  if (/^(https?:|mailto:)/i.test(h)) return h;
  if (/^[\w.-]+\.[a-z]{2,}(\/|$)/i.test(h)) return 'https://' + h;
  return '';
}

// Inline HTML -> HTML that only has b, i, u, s, code, mark[data-c], a[href | data-page],
// span[data-c] and br. Everything else becomes its text.
export function cleanInline(html) {
  if (!html) return '';
  const t = document.createElement('template');
  t.innerHTML = String(html);
  const out = [];
  const walk = (node) => {
    for (const n of node.childNodes) {
      if (n.nodeType === 3) { out.push(esc(n.nodeValue)); continue; }
      if (n.nodeType !== 1) continue;
      let tag = TAG_MAP[n.tagName];
      // Browsers write bold/italic as styled spans when pasting or after some edits.
      if (!tag && n.tagName === 'DIV') { if (out.length) out.push('<br>'); walk(n); continue; }
      if (tag === 'br') { out.push('<br>'); continue; }
      if (tag === 'span' && !n.dataset.c) {
        const st = n.style || {};
        const fmt = [];
        if (/^(bold|[6-9]00)$/.test(st.fontWeight)) fmt.push('b');
        if (st.fontStyle === 'italic') fmt.push('i');
        if (/underline/.test(st.textDecoration || '')) fmt.push('u');
        if (/line-through/.test(st.textDecoration || '')) fmt.push('s');
        fmt.forEach((f) => out.push(`<${f}>`)); walk(n); fmt.reverse().forEach((f) => out.push(`</${f}>`));
        continue;
      }
      if (!tag) { walk(n); continue; }
      let attrs = '';
      if (tag === 'a') {
        if (n.dataset.page && /^[A-Za-z0-9_-]{8,32}$/.test(n.dataset.page)) attrs = ` data-page="${n.dataset.page}"`;
        else { const href = safeUrl(n.getAttribute('href')); if (!href) { walk(n); continue; } attrs = ` href="${esc(href)}"`; }
      }
      if ((tag === 'mark' || tag === 'span') && COLORS.includes(n.dataset.c)) attrs = ` data-c="${n.dataset.c}"`;
      else if (tag === 'span') { walk(n); continue; }
      out.push(`<${tag}${attrs}>`); walk(n); out.push(`</${tag}>`);
    }
  };
  walk(t.content);
  return out.join('').replace(/(<br>)+$/, '');
}

export function plain(html) {
  const t = document.createElement('template');
  t.innerHTML = String(html || '').replace(/<br\s*\/?>/gi, '\n');
  return t.content.textContent || '';
}

// Page mentions get the page's current title and icon where the caller knows them.
export function linkPages(html, lookup) {
  if (!lookup || !html || !html.includes('data-page')) return html;
  return html.replace(/<a data-page="([A-Za-z0-9_-]+)">([\s\S]*?)<\/a>/g, (m, id, inner) => {
    const p = lookup(id);
    if (!p) return `<a data-page="${id}" class="mention gone">${inner}</a>`;
    return `<a data-page="${id}" class="mention" href="#/p/${id}">${esc(p.icon || '')}${p.icon ? ' ' : ''}${esc(p.title || 'Untitled')}</a>`;
  });
}

// Which number each numbered-list item shows (consecutive items at the same indent).
export function listNumbers(blocks) {
  const nums = new Map();
  const counters = [];
  for (const b of blocks) {
    const lvl = b.indent || 0;
    counters.length = Math.min(counters.length, lvl + 1);
    if (b.type === 'ol') { counters[lvl] = (counters[lvl] || 0) + 1; nums.set(b.id, counters[lvl]); }
    else counters[lvl] = 0;
  }
  return nums;
}

// Blocks hidden by a closed toggle above them.
export function hiddenByToggle(blocks) {
  const hidden = new Set();
  let closedAt = -1;
  for (const b of blocks) {
    const lvl = b.indent || 0;
    if (closedAt >= 0 && lvl > closedAt) { hidden.add(b.id); continue; }
    closedAt = -1;
    if (b.type === 'toggle' && b.collapsed) closedAt = lvl;
  }
  return hidden;
}

export function formatSize(n) {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(0)} KB`;
  return `${(n / 1024 / 1024).toFixed(1)} MB`;
}

// Read-only HTML for a list of blocks (shared pages, history previews).
// fileUrl(key) gives a picture/file address; lookup(id) gives a page's title for mentions.
export function renderReadOnly(blocks, { fileUrl = () => '', lookup = null } = {}) {
  const nums = listNumbers(blocks);
  const hidden = hiddenByToggle(blocks);
  const html = [];
  for (const b of blocks) {
    if (hidden.has(b.id)) continue;
    const ind = Math.min(8, b.indent || 0);
    const color = blockColor(b.color) ? ` data-c="${b.color}"` : '';
    const text = linkPages(cleanInline(b.text || ''), lookup) || '';
    const open = `<div class="rb rb-${esc(b.type)}" style="--indent:${ind}"${color}>`;
    switch (b.type) {
      case 'h1': case 'h2': case 'h3': html.push(`${open}<${b.type}>${text}</${b.type}></div>`); break;
      case 'ul': html.push(`${open}<span class="rb-mark">•</span><div>${text}</div></div>`); break;
      case 'ol': html.push(`${open}<span class="rb-mark">${nums.get(b.id)}.</span><div>${text}</div></div>`); break;
      case 'todo': html.push(`${open}<span class="rb-check${b.checked ? ' on' : ''}" aria-label="${b.checked ? 'Done' : 'Not done'}"></span><div class="${b.checked ? 'done' : ''}">${text}</div></div>`); break;
      case 'toggle': html.push(`${open}<span class="rb-mark">${b.collapsed ? '▸' : '▾'}</span><div>${text}</div></div>`); break;
      case 'quote': html.push(`${open}<blockquote>${text}</blockquote></div>`); break;
      case 'callout': html.push(`${open}<div class="rb-callout"><span>${esc(b.emoji || '💡')}</span><div>${text}</div></div></div>`); break;
      case 'code': html.push(`${open}<pre><code>${esc(b.text || '')}</code></pre></div>`); break; // code text is kept as typed, not HTML
      case 'divider': html.push(`${open}<hr></div>`); break;
      case 'table': {
        const rows = Array.isArray(b.rows) ? b.rows : [];
        html.push(`${open}<div class="rb-table"><table>${rows.map((r, i) => `<tr>${(r || []).map((c) => {
          const tag = i === 0 && b.header ? 'th' : 'td';
          return `<${tag}>${linkPages(cleanInline(c), lookup)}</${tag}>`;
        }).join('')}</tr>`).join('')}</table></div></div>`);
        break;
      }
      case 'image': {
        const src = b.file ? fileUrl(b.file) : '';
        html.push(`${open}<figure>${src ? `<img src="${esc(src)}" alt="${esc(plain(b.caption))}" loading="lazy" style="${b.width ? `width:${Math.min(100, Number(b.width) || 100)}%` : ''}">` : ''}${b.caption ? `<figcaption>${cleanInline(b.caption)}</figcaption>` : ''}</figure></div>`);
        break;
      }
      case 'file': {
        const src = b.file ? fileUrl(b.file) : '';
        html.push(`${open}<a class="rb-file" href="${esc(src)}" download>📎 ${esc(b.name || 'File')} <span>${b.size ? formatSize(b.size) : ''}</span></a></div>`);
        break;
      }
      case 'page': case 'link': case 'db': {
        const p = lookup && lookup(b.page);
        const title = p ? (p.title || 'Untitled') : (b.title || 'Untitled');
        const icon = p ? p.icon : b.icon;
        html.push(`${open}<div class="rb-page">${esc(icon || (b.type === 'db' ? '▦' : '📄'))} ${esc(title)}</div></div>`);
        break;
      }
      default: html.push(`${open}<p>${text || '&nbsp;'}</p></div>`);
    }
  }
  return html.join('');
}
