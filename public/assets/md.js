// Markdown in and out, and CSV parsing (import, export, paste).
import { cleanInline, esc, safeUrl, TYPES } from '/share/render.js';
import { newId } from './store.js';

// ---------- Blocks -> Markdown ----------
export function inlineToMd(html, lookup) {
  const t = document.createElement('template');
  t.innerHTML = cleanInline(html);
  const walk = (node) => {
    let out = '';
    for (const n of node.childNodes) {
      if (n.nodeType === 3) { out += n.nodeValue.replace(/([*_`~[\]\\])/g, '\\$1'); continue; }
      if (n.nodeType !== 1) continue;
      const inner = walk(n);
      switch (n.tagName) {
        case 'B': out += inner.trim() ? `**${inner}**` : inner; break;
        case 'I': out += inner.trim() ? `_${inner}_` : inner; break;
        case 'S': out += inner.trim() ? `~~${inner}~~` : inner; break;
        case 'U': out += inner; break;
        case 'CODE': out += '`' + n.textContent + '`'; break;
        case 'MARK': out += inner.trim() ? `==${inner}==` : inner; break;
        case 'BR': out += '  \n'; break;
        case 'A': {
          if (n.dataset.page) { const p = lookup && lookup(n.dataset.page); out += `[[${p ? p.title || 'Untitled' : n.textContent}]]`; }
          else out += `[${inner}](${n.getAttribute('href')})`;
          break;
        }
        default: out += inner;
      }
    }
    return out;
  };
  return walk(t.content);
}

export function blocksToMd(blocks, { lookup, fileUrl = (k) => k, olNumbers } = {}) {
  const lines = [];
  const counters = [];
  let prevType = null;
  for (const b of blocks) {
    const ind = '  '.repeat(Math.min(8, b.indent || 0));
    const text = inlineToMd(b.text || '', lookup);
    const lvl = b.indent || 0;
    counters.length = lvl + 1;
    const listish = ['ul', 'ol', 'todo', 'toggle'].includes(b.type);
    if (lines.length && !(listish && ['ul', 'ol', 'todo', 'toggle'].includes(prevType))) lines.push('');
    switch (b.type) {
      case 'h1': lines.push(`# ${text}`); break;
      case 'h2': lines.push(`## ${text}`); break;
      case 'h3': lines.push(`### ${text}`); break;
      case 'ul': lines.push(`${ind}- ${text}`); break;
      case 'ol': counters[lvl] = (prevType === 'ol' ? counters[lvl] || 0 : 0) + 1; lines.push(`${ind}${counters[lvl]}. ${text}`); break;
      case 'todo': lines.push(`${ind}- [${b.checked ? 'x' : ' '}] ${text}`); break;
      case 'toggle': lines.push(`${ind}- ${text}`); break;
      case 'quote': lines.push(text.split('\n').map((l) => `> ${l}`).join('\n')); break;
      case 'callout': lines.push(`> ${b.emoji || '💡'} ${text}`); break;
      case 'code': lines.push('```' + (b.lang || ''), b.text || '', '```'); break;
      case 'divider': lines.push('---'); break;
      case 'table': {
        const rows = Array.isArray(b.rows) ? b.rows : [];
        if (!rows.length) break;
        const cell = (c) => inlineToMd(c, lookup).replace(/\|/g, '\\|').replace(/\n/g, ' ');
        lines.push(`| ${rows[0].map(cell).join(' | ')} |`);
        lines.push(`| ${rows[0].map(() => '---').join(' | ')} |`);
        for (const r of rows.slice(1)) lines.push(`| ${r.map(cell).join(' | ')} |`);
        break;
      }
      case 'image': lines.push(`![${inlineToMd(b.caption || '', lookup)}](${fileUrl(b.file, b)})`); break;
      case 'file': lines.push(`[${b.name || 'File'}](${fileUrl(b.file, b)})`); break;
      case 'page': case 'link': case 'db': {
        const p = lookup && lookup(b.page);
        lines.push(`[[${p ? p.title || 'Untitled' : b.title || 'Untitled'}]]`);
        break;
      }
      default: lines.push(ind + text);
    }
    prevType = b.type;
  }
  return lines.join('\n') + '\n';
}

// ---------- Markdown -> blocks ----------
// findPage(title) -> id lets [[Title]] become a mention of an existing page.
export function mdInline(text, findPage) {
  const codes = [];
  let s = String(text).replace(/`([^`]+)`/g, (m, c) => { codes.push(c); return `\u0000${codes.length - 1}\u0000`; });
  s = esc(s);
  s = s.replace(/\\([*_`~[\]\\])/g, (m, c) => `&#${c.charCodeAt(0)};`);
  s = s.replace(/\[\[([^\]]+)\]\]/g, (m, title) => {
    const id = findPage && findPage(title.replace(/&amp;/g, '&'));
    return id ? `<a data-page="${id}">${title}</a>` : title;
  });
  s = s.replace(/!\[([^\]]*)\]\(([^)\s]+)\)/g, (m, alt, url) => { const u = safeUrl(url.replace(/&amp;/g, '&')); return u ? `<a href="${esc(u)}">${alt || 'Picture'}</a>` : alt; });
  s = s.replace(/\[([^\]]+)\]\(([^)\s]+)(?:\s+&quot;[^&]*&quot;)?\)/g, (m, label, url) => { const u = safeUrl(url.replace(/&amp;/g, '&')); return u ? `<a href="${esc(u)}">${label}</a>` : label; });
  s = s.replace(/(^|[\s(])(https?:\/\/[^\s<]+[^\s<.,;:!?)])/g, (m, pre, url) => `${pre}<a href="${url}">${url}</a>`);
  s = s.replace(/\*\*([^*]+)\*\*|__([^_]+)__/g, (m, a, b) => `<b>${a || b}</b>`);
  s = s.replace(/(^|[^*\w])\*([^*\s][^*]*?)\*(?!\*)/g, (m, pre, a) => `${pre}<i>${a}</i>`);
  s = s.replace(/(^|[^_\w])_([^_\s][^_]*?)_(?!\w)/g, (m, pre, a) => `${pre}<i>${a}</i>`);
  s = s.replace(/~~([^~]+)~~/g, '<s>$1</s>');
  s = s.replace(/==([^=]+)==/g, '<mark data-c="yellow">$1</mark>');
  s = s.replace(/\u0000(\d+)\u0000/g, (m, i) => `<code>${esc(codes[Number(i)])}</code>`);
  return cleanInline(s);
}

const block = (type, extra = {}) => ({ id: newId().slice(0, 10), type, text: '', indent: 0, ...extra });

export function mdToBlocks(md, { findPage } = {}) {
  const lines = String(md).replace(/\r\n?/g, '\n').split('\n');
  const out = [];
  let i = 0;
  // A leading YAML front matter block is dropped.
  if (lines[0] === '---') { const end = lines.indexOf('---', 1); if (end > 0 && end < 40) i = end + 1; }
  while (i < lines.length) {
    const line = lines[i];
    if (!line.trim()) { i++; continue; }
    const fence = /^\s*(```|~~~)\s*([\w+-]*)/.exec(line);
    if (fence) {
      const code = [];
      i++;
      while (i < lines.length && !lines[i].trim().startsWith(fence[1])) code.push(lines[i++]);
      i++;
      out.push(block('code', { text: code.join('\n'), lang: fence[2] || '' }));
      continue;
    }
    if (/^\s*([-*_])(\s*\1){2,}\s*$/.test(line)) { out.push(block('divider')); i++; continue; }
    const head = /^(#{1,6})\s+(.*)$/.exec(line);
    if (head) { out.push(block(`h${Math.min(3, head[1].length)}`, { text: mdInline(head[2].replace(/\s+#+\s*$/, ''), findPage) })); i++; continue; }
    if (/^\s*\|.*\|\s*$/.test(line) && i + 1 < lines.length && /^\s*\|?\s*:?-{2,}/.test(lines[i + 1])) {
      const rows = [];
      const split = (l) => l.trim().replace(/^\||\|$/g, '').split(/(?<!\\)\|/).map((c) => mdInline(c.trim().replace(/\\\|/g, '|'), findPage));
      rows.push(split(line));
      i += 2;
      while (i < lines.length && /^\s*\|.*\|\s*$/.test(lines[i])) rows.push(split(lines[i++]));
      const w = Math.max(...rows.map((r) => r.length));
      out.push(block('table', { rows: rows.map((r) => [...r, ...Array(w - r.length).fill('')]), header: true }));
      continue;
    }
    const indent = Math.min(8, Math.floor((/^\s*/.exec(line)[0].replace(/\t/g, '    ').length) / 2));
    const todo = /^\s*[-*+]\s+\[([ xX])\]\s?(.*)$/.exec(line);
    if (todo) { out.push(block('todo', { checked: todo[1] !== ' ', text: mdInline(todo[2], findPage), indent })); i++; continue; }
    const ul = /^\s*[-*+]\s+(.*)$/.exec(line);
    if (ul) { out.push(block('ul', { text: mdInline(ul[1], findPage), indent })); i++; continue; }
    const ol = /^\s*\d+[.)]\s+(.*)$/.exec(line);
    if (ol) { out.push(block('ol', { text: mdInline(ol[1], findPage), indent })); i++; continue; }
    const q = /^\s*>\s?(.*)$/.exec(line);
    if (q) {
      const parts = [q[1]];
      i++;
      while (i < lines.length && /^\s*>/.test(lines[i])) parts.push(lines[i++].replace(/^\s*>\s?/, ''));
      const first = parts[0];
      const emoji = /^(\p{Extended_Pictographic}️?)\s+/u.exec(first);
      if (emoji) out.push(block('callout', { emoji: emoji[1], text: parts.map((p, n) => mdInline(n ? p : p.slice(emoji[0].length), findPage)).join('<br>') }));
      else out.push(block('quote', { text: parts.map((p) => mdInline(p, findPage)).join('<br>') }));
      continue;
    }
    out.push(block('p', { text: mdInline(line.trim(), findPage), indent }));
    i++;
  }
  return out;
}

// Pasted plain text: one block per line, with Markdown shortcuts understood.
export function textToBlocks(text, opts) {
  return mdToBlocks(text, opts);
}

export function looksLikeMarkdown(text) {
  return /(^|\n)\s*(#{1,6}\s|[-*+]\s|\d+[.)]\s|>\s|```|\|.*\|)/.test(text);
}

// ---------- CSV ----------
export function parseCsv(text) {
  const rows = [];
  let row = []; let cell = ''; let q = false;
  const s = String(text).replace(/^﻿/, '');
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (q) {
      if (c === '"') { if (s[i + 1] === '"') { cell += '"'; i++; } else q = false; }
      else cell += c;
    } else if (c === '"') q = true;
    else if (c === ',') { row.push(cell); cell = ''; }
    else if (c === '\n' || c === '\r') { if (c === '\r' && s[i + 1] === '\n') i++; row.push(cell); rows.push(row); row = []; cell = ''; }
    else cell += c;
  }
  if (cell || row.length) { row.push(cell); rows.push(row); }
  return rows.filter((r) => r.some((c) => c.trim()));
}

export function toCsv(rows) {
  return rows.map((r) => r.map((c) => {
    const s = String(c ?? '');
    return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  }).join(',')).join('\r\n') + '\r\n';
}

export { TYPES };
