// Dogear's block editor. Each block is its own contenteditable element; the model is a flat
// array of blocks (see /share/render.js). Text edits update the model as you type; changes
// that move blocks around re-render. Undo/redo work on whole-page snapshots.
import { TYPES, COLORS, blockColor, esc, cleanInline, plain, linkPages, listNumbers, hiddenByToggle, formatSize, safeUrl } from '/share/render.js';
import { h, menu, popover, closeMenus, place, ICONS, emojiPicker, toast, debounce } from './ui.js';
import { newId, api } from './store.js';
import { textToBlocks, blocksToMd, looksLikeMarkdown, mdInline } from './md.js';

const TEXT_TYPES = Object.keys(TYPES).filter((k) => TYPES[k].text);
const MAX_INDENT = 8;
const bid = () => newId().slice(0, 10);
const PLACEHOLDER = { p: "Write, or press '/' for blocks", h1: 'Heading 1', h2: 'Heading 2', h3: 'Heading 3', ul: 'List', ol: 'List', todo: 'To-do', toggle: 'Toggle', quote: 'Quote', callout: 'Callout', code: '' };
const SLASH_EXTRA = [
  { key: 'mention', label: 'Mention a page', hint: 'Link to a page inline', icon: '↗' },
  { key: 'date', label: "Today's date", hint: 'Insert the date', icon: '📅' },
];
const LANGS = ['', 'bash', 'c', 'cpp', 'csharp', 'css', 'go', 'html', 'java', 'javascript', 'json', 'kotlin', 'markdown', 'php', 'python', 'ruby', 'rust', 'sql', 'swift', 'typescript', 'yaml'];
const TYPE_ICON = { p: 'T', h1: 'H1', h2: 'H2', h3: 'H3', ul: '•', ol: '1.', todo: '☑', toggle: '▸', quote: '❝', callout: '💡', code: '{}', divider: '—', table: '▦', image: '🖼', file: '📎', page: '📄', link: '↗', db: '▤' };

// ---------- Caret helpers (text offsets, <br> counts as one character) ----------
function textLength(node) {
  if (node.nodeType === 3) return node.nodeValue.length;
  if (node.nodeName === 'BR') return 1;
  let n = 0;
  for (const c of node.childNodes) n += textLength(c);
  return n;
}
function caretOffset(el) {
  const sel = getSelection();
  if (!sel.rangeCount) return 0;
  const r = sel.getRangeAt(0);
  if (!el.contains(r.startContainer)) return 0;
  const pre = document.createRange();
  pre.selectNodeContents(el);
  pre.setEnd(r.startContainer, r.startOffset);
  const frag = pre.cloneContents();
  const d = document.createElement('div');
  d.append(frag);
  return textLength(d);
}
function setCaret(el, offset) {
  el.focus({ preventScroll: true });
  const sel = getSelection();
  const r = document.createRange();
  if (offset === 'end') offset = textLength(el);
  let left = Math.max(0, offset);
  const walk = (node) => {
    for (const c of node.childNodes) {
      if (c.nodeType === 3) {
        if (left <= c.nodeValue.length) { r.setStart(c, left); return true; }
        left -= c.nodeValue.length;
      } else if (c.nodeName === 'BR') {
        if (left === 0) { r.setStartBefore(c); return true; }
        left -= 1;
      } else if (walk(c)) return true;
    }
    return false;
  };
  if (!walk(el)) { r.selectNodeContents(el); r.collapse(false); }
  r.collapse(true);
  sel.removeAllRanges();
  sel.addRange(r);
}
function selectionIn(el) {
  const sel = getSelection();
  return sel.rangeCount && el.contains(sel.anchorNode) ? sel.getRangeAt(0) : null;
}
function htmlOfRange(r) {
  const d = document.createElement('div');
  d.append(r.cloneContents());
  return cleanInline(d.innerHTML);
}
function splitAtCaret(el) {
  const sel = getSelection();
  const r = sel.getRangeAt(0);
  const before = document.createRange();
  before.selectNodeContents(el);
  before.setEnd(r.startContainer, r.startOffset);
  const after = document.createRange();
  after.selectNodeContents(el);
  after.setStart(r.endContainer, r.endOffset);
  return [htmlOfRange(before), htmlOfRange(after)];
}
function caretLine(el, which) {
  // Is the caret on the first (or last) visual line of el?
  const sel = getSelection();
  if (!sel.rangeCount) return true;
  const r = sel.getRangeAt(0).cloneRange();
  r.collapse(true);
  let rect = r.getClientRects()[0];
  if (!rect) return true;
  const box = el.getBoundingClientRect();
  const lh = parseFloat(getComputedStyle(el).lineHeight) || 24;
  return which === 'first' ? rect.top - box.top < lh * 0.8 : box.bottom - rect.bottom < lh * 0.8;
}

export function createEditor(root, opts) {
  const {
    lookup = () => null, onChange = () => {}, openPage = () => {}, createChild = () => null, createDb = () => null,
    pickPage = () => {}, upload = null, fileUrl = (k) => k, mountDb = null, findPage = () => null,
  } = opts;
  let blocks = [];
  const els = new Map();
  let undo = [];
  let redo = [];
  let typing = false;
  const selected = new Set();
  let anchorSel = null;
  let slash = null; // { el, block, start, pop, items, index }
  let destroyed = false;

  root.classList.add('ed');
  root.setAttribute('role', 'document');

  const emit = debounce(() => { if (!destroyed) onChange(blocks.map((b) => ({ ...b }))); }, 500);
  const endTyping = debounce(() => { typing = false; }, 800);

  function snapshot() {
    const a = document.activeElement;
    const blk = a && a.closest && a.closest('.blk');
    const text = a && a.classList && (a.classList.contains('blk-text') || a.classList.contains('blk-cell')) ? a : null;
    return { blocks: JSON.parse(JSON.stringify(blocks)), focus: blk ? { id: blk.dataset.id, offset: text ? caretOffset(text) : 0 } : null };
  }
  function pushUndo() {
    undo.push(snapshot());
    if (undo.length > 200) undo.shift();
    redo = [];
  }
  function restore(s) {
    blocks = s.blocks;
    render();
    if (s.focus) focus(s.focus.id, s.focus.offset);
    changed(false);
  }
  function doUndo() { if (!undo.length) return; redo.push(snapshot()); restore(undo.pop()); typing = false; }
  function doRedo() { if (!redo.length) return; undo.push(snapshot()); restore(redo.pop()); typing = false; }

  function changed(structural = true) {
    if (structural) emit(); else emit();
  }

  const index = (id) => blocks.findIndex((b) => b.id === id);
  const blockOf = (el) => { const b = el.closest('.blk'); return b ? blocks[index(b.dataset.id)] : null; };

  // ---------- Rendering ----------
  function render() {
    const hidden = hiddenByToggle(blocks);
    const nums = listNumbers(blocks);
    const frag = document.createDocumentFragment();
    els.clear();
    for (const b of blocks) {
      const el = renderBlock(b, nums);
      if (hidden.has(b.id)) el.hidden = true;
      if (selected.has(b.id)) el.classList.add('sel');
      els.set(b.id, el);
      frag.append(el);
    }
    root.replaceChildren(frag);
    if (!blocks.length) addTrailing();
  }

  function addTrailing() {
    blocks.push({ id: bid(), type: 'p', text: '', indent: 0 });
    render();
  }

  function renderBlock(b, nums) {
    const type = TYPES[b.type] ? b.type : 'p';
    const el = h(`<div class="blk blk-${type}" data-id="${b.id}" style="--indent:${Math.min(MAX_INDENT, b.indent || 0)}"></div>`);
    if (blockColor(b.color)) el.dataset.c = b.color;
    const gutter = h(`<div class="blk-gutter" contenteditable="false"><button type="button" class="blk-add" tabindex="-1" aria-label="Add a block below" title="Add a block below">${ICONS.plus}</button><button type="button" class="blk-handle" tabindex="-1" aria-label="Drag to move, click for options" title="Drag to move · Click for options">${ICONS.grip}</button></div>`);
    el.append(gutter);
    const main = h('<div class="blk-main"></div>');
    el.append(main);
    const textEl = () => {
      const t = h(`<div class="blk-text" contenteditable="true" spellcheck="true" data-ph="${esc(PLACEHOLDER[type] || '')}"></div>`);
      t.innerHTML = linkPages(cleanInline(b.text || ''), lookup);
      if (type.startsWith('h')) t.setAttribute('role', 'heading'), t.setAttribute('aria-level', type[1]);
      return t;
    };
    switch (type) {
      case 'ul': main.append(h('<span class="blk-mark" contenteditable="false">•</span>'), textEl()); break;
      case 'ol': main.append(h(`<span class="blk-mark" contenteditable="false">${nums.get(b.id) || 1}.</span>`), textEl()); break;
      case 'todo': {
        const cb = h(`<button type="button" class="blk-check${b.checked ? ' on' : ''}" contenteditable="false" role="checkbox" aria-checked="${!!b.checked}" aria-label="Done">${ICONS.check}</button>`);
        main.append(cb, textEl());
        if (b.checked) el.classList.add('done');
        break;
      }
      case 'toggle': {
        const hasKids = (() => { const i = index(b.id); const n = blocks[i + 1]; return n && (n.indent || 0) > (b.indent || 0); })();
        main.append(h(`<button type="button" class="blk-arrow${b.collapsed ? '' : ' open'}${hasKids ? '' : ' empty'}" contenteditable="false" aria-label="${b.collapsed ? 'Open' : 'Close'}" aria-expanded="${!b.collapsed}">${ICONS.chevron}</button>`), textEl());
        break;
      }
      case 'callout': main.append(h(`<button type="button" class="blk-emoji" contenteditable="false" aria-label="Change the icon">${esc(b.emoji || '💡')}</button>`), textEl()); break;
      case 'code': {
        const pre = h('<pre class="blk-text blk-code" contenteditable="plaintext-only" spellcheck="false"></pre>');
        pre.textContent = b.text || '';
        const bar = h(`<div class="blk-codebar" contenteditable="false"><select aria-label="Language">${LANGS.map((l) => `<option value="${l}"${l === (b.lang || '') ? ' selected' : ''}>${l || 'Plain text'}</option>`).join('')}</select><button type="button" class="btn small blk-copy">Copy</button></div>`);
        main.append(bar, pre);
        break;
      }
      case 'divider': main.append(h('<div class="blk-hr" tabindex="0" role="separator"><hr></div>')); break;
      case 'table': main.append(renderTable(b)); break;
      case 'image': {
        if (b.file) {
          const fig = h(`<figure class="blk-figure" contenteditable="false"><div class="blk-imgwrap" style="width:${Math.min(100, Number(b.width) || 100)}%"><img alt="" loading="lazy"><span class="blk-resize" aria-hidden="true"></span></div></figure>`);
          fig.querySelector('img').src = fileUrl(b.file);
          const cap = h(`<div class="blk-caption" contenteditable="true" data-ph="Add a caption"></div>`);
          cap.innerHTML = cleanInline(b.caption || '');
          main.append(fig, cap);
        } else {
          main.append(h(`<button type="button" class="blk-upload" contenteditable="false">${b.uploading ? 'Uploading…' : `${ICONS.upload} Add a picture`}</button>`));
        }
        break;
      }
      case 'file': {
        if (b.file) main.append(h(`<a class="blk-file" href="${esc(fileUrl(b.file))}" download="${esc(b.name || 'file')}" contenteditable="false">📎 <span>${esc(b.name || 'File')}</span> <small>${b.size ? formatSize(b.size) : ''}</small></a>`));
        else main.append(h(`<button type="button" class="blk-upload" contenteditable="false">${b.uploading ? 'Uploading…' : `${ICONS.upload} Add a file`}</button>`));
        break;
      }
      case 'page': case 'link': {
        const p = lookup(b.page);
        const gone = !p || p.trashed_at;
        main.append(h(`<a class="blk-pagelink${gone ? ' gone' : ''}" href="#/p/${esc(b.page || '')}" contenteditable="false"><span class="blk-pageicon">${esc((p && p.icon) || (p && p.kind === 'db' ? '▤' : '📄'))}</span><span>${esc(p ? p.title || 'Untitled' : b.title || 'Deleted page')}</span>${type === 'link' ? '<small>↗</small>' : ''}${gone && p ? '<small>in the trash</small>' : ''}</a>`));
        break;
      }
      case 'db': {
        const holder = h(`<div class="blk-db" contenteditable="false" data-page="${esc(b.page || '')}"></div>`);
        main.append(holder);
        if (mountDb) queueMicrotask(() => { if (holder.isConnected) mountDb(holder, b.page); });
        break;
      }
      default: main.append(textEl());
    }
    return el;
  }

  function renderTable(b) {
    const rows = Array.isArray(b.rows) && b.rows.length ? b.rows : [['', ''], ['', '']];
    const wrap = h(`<div class="blk-tablewrap" contenteditable="false"><table class="blk-table${b.header ? ' header' : ''}"></table>
      <button type="button" class="blk-tadd row" aria-label="Add a row" title="Add a row">${ICONS.plus}</button>
      <button type="button" class="blk-tadd col" aria-label="Add a column" title="Add a column">${ICONS.plus}</button></div>`);
    const table = wrap.querySelector('table');
    rows.forEach((r, ri) => {
      const tr = document.createElement('tr');
      r.forEach((c, ci) => {
        const td = h(`<td><div class="blk-cell" contenteditable="true" data-r="${ri}" data-c="${ci}"></div></td>`);
        td.firstChild.innerHTML = linkPages(cleanInline(c), lookup);
        tr.append(td);
      });
      table.append(tr);
    });
    return wrap;
  }

  function rerenderBlock(id) {
    const i = index(id);
    const old = els.get(id);
    if (i < 0 || !old) return render();
    const el = renderBlock(blocks[i], listNumbers(blocks));
    el.hidden = old.hidden;
    if (selected.has(id)) el.classList.add('sel');
    old.replaceWith(el);
    els.set(id, el);
  }

  function refreshNumbers() {
    const nums = listNumbers(blocks);
    for (const b of blocks) if (b.type === 'ol') { const m = els.get(b.id); const mark = m && m.querySelector('.blk-mark'); if (mark) mark.textContent = `${nums.get(b.id)}.`; }
  }

  function focus(id, offset = 'end') {
    const el = els.get(id);
    if (!el) return;
    if (el.hidden) { // open the toggle that hides it
      for (let i = index(id) - 1; i >= 0; i--) if (blocks[i].type === 'toggle' && blocks[i].collapsed && (blocks[i].indent || 0) < (blocks[index(id)].indent || 0)) { blocks[i].collapsed = false; }
      render();
      return focus(id, offset);
    }
    const t = el.querySelector('.blk-text, .blk-cell, .blk-caption, .blk-hr');
    if (t && t.isContentEditable) setCaret(t, offset);
    else if (t) t.focus({ preventScroll: true });
    else { el.tabIndex = -1; el.focus({ preventScroll: true }); }
    const r = el.getBoundingClientRect();
    if (r.top < 60 || r.bottom > window.innerHeight - 40) el.scrollIntoView({ block: 'nearest' });
  }

  // ---------- Model changes ----------
  function insertAfter(id, list, { focusId, offset = 0 } = {}) {
    const i = id == null ? -1 : index(id);
    blocks.splice(i + 1, 0, ...list);
    render();
    if (focusId !== null) focus(focusId || list[list.length - 1].id, offset);
    changed();
  }
  function setType(b, type, extra = {}) {
    pushUndo();
    const text = b.type === 'code' ? esc(b.text || '').replace(/\n/g, '<br>') : b.text;
    Object.assign(b, { type, ...extra });
    if (type === 'code') b.text = plain(text || '');
    else b.text = text;
    if (type !== 'todo') delete b.checked;
    if (type === 'callout' && !b.emoji) b.emoji = '💡';
    rerenderBlock(b.id);
    refreshNumbers();
    focus(b.id, 'end');
    changed();
  }
  function removeBlocks(ids) {
    pushUndo();
    const first = index([...ids][0]);
    blocks = blocks.filter((b) => !ids.has(b.id));
    selected.clear();
    if (!blocks.length) blocks.push({ id: bid(), type: 'p', text: '', indent: 0 });
    render();
    const near = blocks[Math.max(0, Math.min(first, blocks.length) - 1)];
    if (near) focus(near.id, 'end');
    changed();
  }
  function moveBlocks(ids, toIndex, indent = null) {
    pushUndo();
    const moving = blocks.filter((b) => ids.has(b.id));
    const rest = blocks.filter((b) => !ids.has(b.id));
    const before = blocks.slice(0, toIndex).filter((b) => !ids.has(b.id)).length;
    if (indent != null && moving.length) {
      const base = moving[0].indent || 0;
      for (const b of moving) b.indent = Math.max(0, Math.min(MAX_INDENT, (b.indent || 0) - base + indent));
    }
    rest.splice(before, 0, ...moving);
    blocks = rest;
    render();
    changed();
  }
  // A block plus the blocks indented under it (moving or deleting a toggle takes them along).
  function withChildren(id) {
    const i = index(id);
    const out = [blocks[i].id];
    const lvl = blocks[i].indent || 0;
    for (let j = i + 1; j < blocks.length && (blocks[j].indent || 0) > lvl; j++) out.push(blocks[j].id);
    return out;
  }

  // ---------- Text input ----------
  root.addEventListener('beforeinput', (e) => {
    const t = e.target.closest && e.target.closest('.blk-text, .blk-cell, .blk-caption');
    if (!t) return;
    if (!typing) { pushUndo(); typing = true; }
    endTyping();
    // Formatting from the browser's own shortcuts goes through our toggles instead.
    if (e.inputType === 'formatBold') { e.preventDefault(); format('b'); }
    if (e.inputType === 'formatItalic') { e.preventDefault(); format('i'); }
    if (e.inputType === 'formatUnderline') { e.preventDefault(); format('u'); }
  });

  root.addEventListener('input', (e) => {
    const t = e.target;
    const b = blockOf(t);
    if (!b) return;
    if (t.classList.contains('blk-cell')) {
      const r = Number(t.dataset.r); const c = Number(t.dataset.c);
      b.rows = Array.isArray(b.rows) ? b.rows : [['', ''], ['', '']];
      b.rows[r][c] = cleanInline(t.innerHTML);
      changed(false);
      return;
    }
    if (t.classList.contains('blk-caption')) { b.caption = cleanInline(t.innerHTML); changed(false); return; }
    if (!t.classList.contains('blk-text')) return;
    if (b.type === 'code') { b.text = t.textContent; changed(false); return; }
    if (e.inputType === 'insertText' || e.inputType === 'insertCompositionText') {
      if (markdownBlock(t, b, e.data)) return;
      markdownInline(t);
      slashCheck(t, b, e.data);
    } else if (slash) slashUpdate();
    if (t.innerHTML === '<br>') t.innerHTML = '';
    b.text = cleanInline(t.innerHTML);
    changed(false);
  });

  // "# " -> heading, "- " -> list, etc., typed at the start of a block.
  function markdownBlock(t, b, data) {
    const text = t.textContent;
    const off = caretOffset(t);
    if (b.type === 'p' || b.type === 'ul' || b.type === 'ol') {
      if (text === '```') { t.textContent = ''; b.text = ''; setType(b, 'code'); return true; }
      if (/^(---|—-|___|\*\*\*)$/.test(text) && b.type === 'p') {
        pushUndo();
        b.type = 'divider'; b.text = '';
        const next = { id: bid(), type: 'p', text: '', indent: b.indent || 0 };
        blocks.splice(index(b.id) + 1, 0, next);
        render(); focus(next.id, 0); changed();
        return true;
      }
    }
    if (data !== ' ' || b.type !== 'p') return false;
    const pre = text.slice(0, off).replace(/ /g, ' ');
    const map = { '# ': ['h1'], '## ': ['h2'], '### ': ['h3'], '- ': ['ul'], '* ': ['ul'], '+ ': ['ul'], '[] ': ['todo'], '[ ] ': ['todo'], '[x] ': ['todo', { checked: true }], '> ': ['toggle'], '" ': ['quote'], '! ': ['callout'] };
    let hit = map[pre];
    if (!hit && /^\d+[.)] $/.test(pre)) hit = ['ol'];
    if (!hit) return false;
    // Drop the shortcut characters, keep the rest of the text.
    const r = document.createRange();
    const walker = document.createTreeWalker(t, NodeFilter.SHOW_TEXT);
    let left = pre.length; let node;
    r.setStart(t, 0);
    while ((node = walker.nextNode())) { if (left <= node.nodeValue.length) { r.setEnd(node, left); break; } left -= node.nodeValue.length; }
    r.deleteContents();
    b.text = cleanInline(t.innerHTML);
    setType(b, hit[0], hit[1] || {});
    focus(b.id, 0);
    return true;
  }

  // **bold**, *italic*, `code`, ~~strike~~ typed inline become formatting.
  function markdownInline(t) {
    const sel = getSelection();
    if (!sel.rangeCount) return;
    const node = sel.anchorNode;
    if (!node || node.nodeType !== 3 || !t.contains(node)) return;
    if (node.parentElement.closest('code')) return;
    const before = node.nodeValue.slice(0, sel.anchorOffset);
    const rules = [[/\*\*([^*]+)\*\*$/, 'b'], [/__([^_]+)__$/, 'b'], [/~~([^~]+)~~$/, 's'], [/`([^`]+)`$/, 'code'], [/(?:^|[^*\w])\*([^*\s][^*]*)\*$/, 'i'], [/(?:^|[^_\w])_([^_\s][^_]*)_$/, 'i']];
    for (const [re, tag] of rules) {
      const m = re.exec(before);
      if (!m) continue;
      const full = m[0].slice(m[0].indexOf(tag === 'i' ? (m[0].includes('*') ? '*' : '_') : m[0][0] === m[0].trim()[0] ? m[0][0] : m[0][1]));
      const start = sel.anchorOffset - (m[0].length - (m[0].length - full.length) - 0) + (m[0].length - full.length);
      const s = sel.anchorOffset - full.length;
      const r = document.createRange();
      r.setStart(node, Math.max(0, s));
      r.setEnd(node, sel.anchorOffset);
      r.deleteContents();
      const el = document.createElement(tag);
      el.textContent = m[1];
      r.insertNode(el);
      const after = document.createTextNode('​');
      el.after(after);
      const c = document.createRange();
      c.setStart(after, 1); c.collapse(true);
      sel.removeAllRanges(); sel.addRange(c);
      void start;
      return;
    }
  }

  // ---------- Slash menu and [[ page mentions ----------
  function slashCheck(t, b, data) {
    if (slash) { slashUpdate(); return; }
    const off = caretOffset(t);
    const text = t.textContent;
    if (data === '/' && (off === 1 || /\s/.test(text[off - 2] || ''))) openSlash(t, b, off - 1, 'blocks');
    else if (data === '[' && text.slice(off - 2, off) === '[[') openSlash(t, b, off - 2, 'pages');
  }

  function slashItems(mode, q) {
    q = q.toLowerCase();
    if (mode === 'pages') {
      const found = findPage(q, 8).map((p) => ({ key: `page:${p.id}`, label: p.title || 'Untitled', icon: esc(p.icon || '📄'), hint: p.path || '', page: p }));
      if (q) found.push({ key: `newpage:${q}`, label: `New page "${q}"`, icon: '+', hint: 'Inside this page' });
      return found;
    }
    const list = Object.entries(TYPES).map(([k, v]) => ({ key: k, label: v.label, hint: v.hint, icon: TYPE_ICON[k] }))
      .concat(SLASH_EXTRA)
      .concat(COLORS.map((c) => ({ key: `color:${c}`, label: `${c[0].toUpperCase()}${c.slice(1)} text`, hint: 'Colour', icon: `<span class="swatch" data-c="${c}">A</span>` })))
      .concat([{ key: 'color:', label: 'Default colour', hint: 'Colour', icon: 'A' }]);
    if (!q) return list.filter((i) => !i.key.startsWith('color:'));
    const aliases = { h1: 'title heading big', h2: 'subheading', ul: 'bullet', ol: 'number ordered', todo: 'check task checkbox', image: 'image photo picture', file: 'upload attachment', db: 'table board calendar list kanban', divider: 'line hr rule separator', callout: 'note tip warning info', code: 'snippet', toggle: 'collapse details' };
    return list.filter((i) => `${i.label} ${i.key} ${aliases[i.key] || ''}`.toLowerCase().includes(q));
  }

  function openSlash(t, b, start, mode) {
    const r = getSelection().getRangeAt(0).getBoundingClientRect();
    const rect = r.width || r.height ? r : t.getBoundingClientRect();
    const list = h('<div class="de-menu de-slash" role="listbox"></div>');
    const pop = popover(rect, list, { focus: false, className: 'de-pop-slash', onClose: () => { if (slash && slash.pop === pop) slash = null; } });
    slash = { t, b, start, mode, pop, list, index: 0, items: [] };
    slashUpdate();
  }

  function slashUpdate() {
    if (!slash) return;
    const { t, start } = slash;
    const off = caretOffset(t);
    const text = t.textContent;
    const lead = slash.mode === 'pages' ? 2 : 1;
    if (off < start + lead || !document.body.contains(t) || text.slice(start, start + lead) !== (slash.mode === 'pages' ? '[[' : '/')) return closeSlash();
    const q = text.slice(start + lead, off);
    if (q.length > 40 || (slash.mode === 'blocks' && /\s\s/.test(q))) return closeSlash();
    if (slash.mode === 'pages' && q.includes(']]')) return closeSlash();
    slash.items = slashItems(slash.mode, q);
    slash.q = q;
    if (!slash.items.length && slash.mode === 'blocks' && q.length > 3) return closeSlash();
    slash.index = Math.min(slash.index, Math.max(0, slash.items.length - 1));
    slash.list.innerHTML = slash.items.length ? slash.items.map((it, i) => `<button type="button" role="option" class="de-mi${i === slash.index ? ' active' : ''}" data-i="${i}" aria-selected="${i === slash.index}">
      <span class="de-mi-icon">${it.icon || ''}</span><span class="de-mi-label">${esc(it.label)}</span>${it.hint ? `<span class="de-mi-hint">${esc(it.hint)}</span>` : ''}</button>`).join('')
      : `<div class="de-menu-empty">${slash.mode === 'pages' ? 'Type a page name' : 'No matching blocks'}</div>`;
    slash.list.querySelectorAll('button').forEach((btn) => {
      btn.addEventListener('pointerdown', (e) => e.preventDefault());
      btn.addEventListener('click', () => pickSlash(Number(btn.dataset.i)));
    });
    const active = slash.list.querySelector('.active');
    if (active) active.scrollIntoView({ block: 'nearest' });
  }

  function closeSlash() {
    if (!slash) return;
    const s = slash;
    slash = null;
    s.pop.close();
  }

  function removeSlashText(s) {
    const { t, start } = s;
    const off = caretOffset(t);
    const r = document.createRange();
    const pos = (target) => {
      const w = document.createTreeWalker(t, NodeFilter.SHOW_TEXT);
      let left = target; let n;
      while ((n = w.nextNode())) { if (left <= n.nodeValue.length) return [n, left]; left -= n.nodeValue.length; }
      return [t, t.childNodes.length];
    };
    r.setStart(...pos(start));
    r.setEnd(...pos(off));
    r.deleteContents();
    const c = document.createRange();
    c.setStart(...pos(start)); c.collapse(true);
    const sel = getSelection(); sel.removeAllRanges(); sel.addRange(c);
    s.b.text = cleanInline(t.innerHTML);
  }

  async function pickSlash(i) {
    const s = slash;
    if (!s) return;
    const it = s.items[i];
    closeSlash();
    if (!it) return;
    removeSlashText(s);
    const b = s.b;
    if (s.mode === 'pages') {
      let page = it.page;
      if (!page && it.key.startsWith('newpage:')) page = await createChild({ title: s.q });
      if (page) insertMention(s.t, page);
      return;
    }
    runCommand(it.key, b, s.t);
  }

  function insertMention(t, page) {
    t.focus();
    document.execCommand('insertHTML', false, `<a data-page="${page.id}" class="mention" href="#/p/${page.id}" contenteditable="false">${esc(page.icon || '')}${page.icon ? ' ' : ''}${esc(page.title || 'Untitled')}</a>&nbsp;`);
    const b = blockOf(t);
    if (b) { if (t.classList.contains('blk-cell')) t.dispatchEvent(new Event('input', { bubbles: true })); else b.text = cleanInline(t.innerHTML); }
    changed();
  }

  async function runCommand(key, b, t) {
    const empty = !plain(b.text || '').trim() && b.type !== 'code';
    const after = (nb) => { pushUndo(); insertAfter(empty ? null : b.id, [nb], { focusId: nb.id }); if (empty) { blocks = blocks.filter((x) => x.id !== b.id); render(); focus(nb.id); } };
    if (key.startsWith('color:')) { pushUndo(); b.color = key.slice(6) || undefined; if (!b.color) delete b.color; rerenderBlock(b.id); focus(b.id, 'end'); changed(); return; }
    if (key === 'date') { t.focus(); document.execCommand('insertText', false, new Date().toLocaleDateString(undefined, { day: 'numeric', month: 'long', year: 'numeric' })); return; }
    if (key === 'mention') { t.focus(); document.execCommand('insertText', false, '[['); openSlash(t, b, caretOffset(t) - 2, 'pages'); return; }
    if (TYPES[key] && TYPES[key].text) {
      if (empty || b.type === key) { setType(b, key); return; }
      pushUndo();
      const nb = { id: bid(), type: key, text: '', indent: b.indent || 0 };
      if (key === 'callout') nb.emoji = '💡';
      insertAfter(b.id, [nb], { focusId: nb.id });
      return;
    }
    if (key === 'divider') {
      pushUndo();
      const line = { id: bid(), type: 'divider', indent: b.indent || 0 };
      const next = { id: bid(), type: 'p', text: '', indent: b.indent || 0 };
      if (empty) { Object.assign(b, { type: 'divider', text: '' }); blocks.splice(index(b.id) + 1, 0, next); render(); focus(next.id, 0); changed(); }
      else insertAfter(b.id, [line, next], { focusId: next.id });
      return;
    }
    if (key === 'table') { after({ id: bid(), type: 'table', rows: [['', '', ''], ['', '', ''], ['', '', '']], header: true, indent: b.indent || 0 }); const id = blocks.find((x) => x.type === 'table' && !x.rows.flat().join(''))?.id; if (id) focus(id, 0); return; }
    if (key === 'image' || key === 'file') {
      const nb = { id: bid(), type: key, indent: b.indent || 0 };
      after(nb);
      pickFiles(nb, key === 'image' ? 'image/*' : '');
      return;
    }
    if (key === 'page') {
      const page = await createChild({});
      if (!page) return;
      after({ id: bid(), type: 'page', page: page.id, indent: b.indent || 0 });
      flush();
      openPage(page.id, { focusTitle: true });
      return;
    }
    if (key === 'db') {
      const page = await createDb({});
      if (!page) return;
      after({ id: bid(), type: 'db', page: page.id, indent: b.indent || 0 });
      return;
    }
    if (key === 'link') {
      pickPage(t, (page) => { if (page) after({ id: bid(), type: 'link', page: page.id, indent: b.indent || 0 }); });
    }
  }

  // ---------- Files ----------
  function pickFiles(b, accept) {
    const input = h(`<input type="file" ${accept ? `accept="${accept}"` : ''} hidden>`);
    document.body.append(input);
    input.addEventListener('change', () => { if (input.files[0]) uploadInto(b, input.files[0]); input.remove(); });
    input.addEventListener('cancel', () => input.remove());
    input.click();
  }
  async function uploadInto(b, file) {
    if (!upload) { toast('Pictures and files need the R2 bucket. See the README.'); return; }
    b.uploading = true;
    b.type = /^image\/(png|jpeg|gif|webp|avif)$/.test(file.type) && b.type !== 'file' ? 'image' : 'file';
    rerenderBlock(b.id);
    try {
      const f = await upload(file);
      delete b.uploading;
      Object.assign(b, { file: f.key, name: f.name, size: f.size });
      rerenderBlock(b.id);
      changed();
    } catch (err) {
      delete b.uploading;
      rerenderBlock(b.id);
      toast(err.message || 'Upload failed');
    }
  }
  function insertFiles(afterId, files) {
    pushUndo();
    const list = [...files].slice(0, 20).map((f) => ({ id: bid(), type: f.type.startsWith('image/') ? 'image' : 'file', indent: 0, _f: f }));
    insertAfter(afterId, list.map(({ _f, ...b }) => b), { focusId: null });
    list.forEach((x) => uploadInto(blocks[index(x.id)], x._f));
  }

  // ---------- Keys ----------
  root.addEventListener('keydown', (e) => {
    if (slash && slashKeys(e)) return;
    const mod = e.metaKey || e.ctrlKey;
    if (mod && !e.altKey && e.key.toLowerCase() === 'z') { e.preventDefault(); if (e.shiftKey) doRedo(); else doUndo(); return; }
    if (mod && !e.altKey && e.key.toLowerCase() === 'y') { e.preventDefault(); doRedo(); return; }
    const t = e.target;
    if (t.classList.contains('blk-cell')) return cellKeys(e, t);
    if (t.classList.contains('blk-caption')) { if (e.key === 'Enter') { e.preventDefault(); const b = blockOf(t); const nb = { id: bid(), type: 'p', text: '', indent: 0 }; pushUndo(); insertAfter(b.id, [nb]); } return; }
    if (t.classList.contains('blk-hr')) {
      const b = blockOf(t);
      if (e.key === 'Backspace' || e.key === 'Delete') { e.preventDefault(); removeBlocks(new Set([b.id])); }
      else if (e.key === 'ArrowUp' || e.key === 'ArrowDown') { e.preventDefault(); const j = index(b.id) + (e.key === 'ArrowUp' ? -1 : 1); if (blocks[j]) focus(blocks[j].id, e.key === 'ArrowUp' ? 'end' : 0); }
      else if (e.key === 'Enter') { e.preventDefault(); const nb = { id: bid(), type: 'p', text: '', indent: 0 }; pushUndo(); insertAfter(b.id, [nb]); }
      return;
    }
    if (!t.classList.contains('blk-text')) return;
    const b = blockOf(t);
    if (!b) return;
    if (mod && !e.shiftKey && !e.altKey) {
      const k = e.key.toLowerCase();
      if (k === 'b') { e.preventDefault(); format('b'); return; }
      if (k === 'i') { e.preventDefault(); format('i'); return; }
      if (k === 'u') { e.preventDefault(); format('u'); return; }
      if (k === 'e') { e.preventDefault(); format('code'); return; }
      if (k === 'k') { e.preventDefault(); linkPrompt(); return; }
      if (k === 'd') { e.preventDefault(); duplicate(new Set([b.id])); return; }
      if (k === 'a' && b.type !== 'code') {
        const r = selectionIn(t);
        if (r && htmlOfRange(r) && plain(htmlOfRange(r)).length >= t.textContent.length) { e.preventDefault(); selectAll(); }
        return;
      }
    }
    if (mod && e.shiftKey && e.key.toLowerCase() === 'x') { e.preventDefault(); format('s'); return; }
    if (mod && e.shiftKey && e.key.toLowerCase() === 'h') { e.preventDefault(); format('mark', 'yellow'); return; }
    if (mod && e.altKey && /^[0-9]$/.test(e.key)) {
      e.preventDefault();
      const map = { 0: 'p', 1: 'h1', 2: 'h2', 3: 'h3', 4: 'todo', 5: 'ul', 6: 'ol', 7: 'toggle', 8: 'code', 9: 'quote' };
      setType(b, map[e.key]);
      return;
    }
    if (mod && e.shiftKey && (e.key === 'ArrowUp' || e.key === 'ArrowDown')) {
      e.preventDefault();
      const ids = withChildren(b.id);
      const i = index(b.id);
      const off = caretOffset(t);
      if (e.key === 'ArrowUp' && i > 0) moveBlocks(new Set(ids), i - 1);
      if (e.key === 'ArrowDown') { const end = i + ids.length; if (end < blocks.length) moveBlocks(new Set(ids), end + 1 + (withChildren(blocks[end].id).length - 1)); }
      focus(b.id, off);
      return;
    }
    if (mod && e.key === 'Enter' && b.type === 'todo') { e.preventDefault(); toggleCheck(b); return; }
    if (mod && e.key === 'Enter' && b.type === 'toggle') { e.preventDefault(); toggleOpen(b); return; }

    if (b.type === 'code') {
      if (e.key === 'Tab') { e.preventDefault(); document.execCommand('insertText', false, e.shiftKey ? '' : '  '); return; }
      if (e.key === 'Enter' && !e.shiftKey && !mod) {
        // Enter adds a line; Enter on two empty last lines leaves the block.
        const off = caretOffset(t);
        if (off === t.textContent.length && t.textContent.endsWith('\n\n')) {
          e.preventDefault();
          b.text = t.textContent.replace(/\n+$/, '');
          t.textContent = b.text;
          const nb = { id: bid(), type: 'p', text: '', indent: b.indent || 0 };
          pushUndo(); insertAfter(b.id, [nb]);
          return;
        }
        e.preventDefault();
        document.execCommand('insertText', false, '\n');
        return;
      }
      if (e.key === 'Escape') { e.preventDefault(); selectBlocks([b.id]); return; }
      if (e.key === 'Backspace' && !t.textContent && caretOffset(t) === 0) { e.preventDefault(); setType(b, 'p'); return; }
      if ((e.key === 'ArrowUp' && caretLine(t, 'first')) || (e.key === 'ArrowDown' && caretLine(t, 'last'))) {
        const j = index(b.id) + (e.key === 'ArrowUp' ? -1 : 1);
        if (blocks[j]) { e.preventDefault(); focusNearby(j, e.key === 'ArrowUp' ? -1 : 1); }
      }
      return;
    }

    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      if (e.isComposing) return;
      enter(t, b);
      return;
    }
    if (e.key === 'Enter' && e.shiftKey) { e.preventDefault(); document.execCommand('insertLineBreak'); return; }
    if (e.key === 'Tab') {
      e.preventDefault();
      indent([b.id], e.shiftKey ? -1 : 1);
      return;
    }
    if (e.key === 'Backspace') {
      const r = selectionIn(t);
      if (r && r.collapsed && caretOffset(t) === 0) { e.preventDefault(); backspaceAtStart(t, b); }
      return;
    }
    if (e.key === 'Delete') {
      const r = selectionIn(t);
      if (r && r.collapsed && caretOffset(t) >= textLength(t)) { e.preventDefault(); deleteAtEnd(t, b); }
      return;
    }
    if (e.key === 'ArrowUp' && !e.shiftKey && caretLine(t, 'first')) {
      const j = prevVisible(index(b.id));
      if (j >= 0) { e.preventDefault(); focusNearby(j, -1, caretX()); }
      return;
    }
    if (e.key === 'ArrowDown' && !e.shiftKey && caretLine(t, 'last')) {
      const j = nextVisible(index(b.id));
      if (j < blocks.length) { e.preventDefault(); focusNearby(j, 1, caretX()); }
      return;
    }
    if (e.key === 'ArrowUp' && e.shiftKey && caretLine(t, 'first') && caretOffset(t) === 0) { e.preventDefault(); selectBlocks([b.id]); extendSelection(-1); return; }
    if (e.key === 'ArrowDown' && e.shiftKey && caretLine(t, 'last') && caretOffset(t) >= textLength(t)) { e.preventDefault(); selectBlocks([b.id]); extendSelection(1); return; }
    if (e.key === 'ArrowLeft' && caretOffset(t) === 0 && selectionIn(t)?.collapsed) {
      const j = prevVisible(index(b.id));
      if (j >= 0) { e.preventDefault(); focus(blocks[j].id, 'end'); }
      return;
    }
    if (e.key === 'ArrowRight' && caretOffset(t) >= textLength(t) && selectionIn(t)?.collapsed) {
      const j = nextVisible(index(b.id));
      if (j < blocks.length) { e.preventDefault(); focus(blocks[j].id, 0); }
      return;
    }
    if (e.key === 'Escape') { e.preventDefault(); selectBlocks([b.id]); }
  });

  function caretX() {
    const sel = getSelection();
    if (!sel.rangeCount) return null;
    const r = sel.getRangeAt(0).getClientRects()[0];
    return r ? r.left : null;
  }
  function prevVisible(i) { let j = i - 1; while (j >= 0 && els.get(blocks[j].id)?.hidden) j--; return j; }
  function nextVisible(i) { let j = i + 1; while (j < blocks.length && els.get(blocks[j].id)?.hidden) j++; return j; }
  function focusNearby(j, dir, x = null) {
    const b = blocks[j];
    const el = els.get(b.id);
    const t = el && el.querySelector('.blk-text');
    if (t && x != null) {
      const box = t.getBoundingClientRect();
      const y = dir < 0 ? box.bottom - 4 : box.top + 4;
      const pos = document.caretPositionFromPoint ? document.caretPositionFromPoint(x, y) : null;
      const range = pos ? null : (document.caretRangeFromPoint ? document.caretRangeFromPoint(x, y) : null);
      t.focus({ preventScroll: true });
      const sel = getSelection();
      const r = document.createRange();
      if (pos && t.contains(pos.offsetNode)) { r.setStart(pos.offsetNode, pos.offset); sel.removeAllRanges(); sel.addRange(r); return; }
      if (range && t.contains(range.startContainer)) { sel.removeAllRanges(); sel.addRange(range); return; }
    }
    focus(b.id, dir < 0 ? 'end' : 0);
  }

  function enter(t, b) {
    pushUndo();
    const listy = TYPES[b.type] && TYPES[b.type].list;
    const empty = !t.textContent.trim() && !t.querySelector('a[data-page]');
    if (empty && listy) {
      if ((b.indent || 0) > 0) { b.indent -= 1; rerenderBlock(b.id); refreshNumbers(); focus(b.id, 0); changed(); return; }
      setType(b, 'p');
      return;
    }
    if (empty && ['quote', 'callout', 'h1', 'h2', 'h3'].includes(b.type)) { setType(b, 'p'); return; }
    const [before, after] = splitAtCaret(t);
    const atStart = !plain(before).trim() && before.indexOf('data-page') < 0;
    let type = listy ? b.type : 'p';
    let ind = b.indent || 0;
    if (b.type === 'toggle' && !b.collapsed && !atStart) { type = 'p'; ind += 1; }
    if (atStart && plain(after).trim()) {
      // Enter at the start: a new empty block above, the caret stays with the text.
      const nb = { id: bid(), type: listy ? b.type : 'p', text: '', indent: b.indent || 0 };
      blocks.splice(index(b.id), 0, nb);
      render();
      focus(b.id, 0);
      changed();
      return;
    }
    b.text = before;
    t.innerHTML = linkPages(before, lookup);
    const nb = { id: bid(), type, text: after, indent: ind };
    if (type === 'todo') nb.checked = false;
    insertAfter(b.id, [nb], { focusId: nb.id, offset: 0 });
  }

  function backspaceAtStart(t, b) {
    if (b.type !== 'p') { setType(b, 'p'); focus(b.id, 0); return; }
    if ((b.indent || 0) > 0) { pushUndo(); b.indent -= 1; rerenderBlock(b.id); focus(b.id, 0); changed(); return; }
    const i = index(b.id);
    const j = prevVisible(i);
    if (j < 0) return;
    const prev = blocks[j];
    pushUndo();
    if (!TYPES[prev.type] || !TYPES[prev.type].text) {
      // The block above is a divider, picture, table...: remove it if this one is empty,
      // otherwise select it.
      if (!t.textContent) { blocks.splice(i, 1); render(); focus(prev.id); changed(); }
      else selectBlocks([prev.id]);
      return;
    }
    const at = prev.type === 'code' ? (prev.text || '').length : textLength(h(`<div>${prev.text || ''}</div>`));
    if (prev.type === 'code') prev.text = (prev.text || '') + plain(b.text);
    else prev.text = (prev.text || '') + (b.text || '');
    blocks.splice(i, 1);
    render();
    focus(prev.id, at);
    changed();
  }

  function deleteAtEnd(t, b) {
    const j = nextVisible(index(b.id));
    const next = blocks[j];
    if (!next) return;
    pushUndo();
    if (!TYPES[next.type] || !TYPES[next.type].text) { selectBlocks([next.id]); return; }
    const at = caretOffset(t);
    b.text = (b.text || '') + (next.type === 'code' ? esc(next.text || '') : next.text || '');
    blocks.splice(j, 1);
    render();
    focus(b.id, at);
    changed();
  }

  function indent(ids, dir) {
    pushUndo();
    for (const id of ids) {
      const i = index(id);
      const b = blocks[i];
      const prev = blocks[i - 1];
      const max = prev ? (prev.indent || 0) + 1 : 0;
      b.indent = Math.max(0, Math.min(MAX_INDENT, max, (b.indent || 0) + dir));
    }
    const a = document.activeElement;
    const off = a && a.classList.contains('blk-text') ? caretOffset(a) : 0;
    render();
    if (selected.size) for (const id of selected) els.get(id)?.classList.add('sel');
    else focus(ids[0], off);
    changed();
  }

  function toggleCheck(b) {
    pushUndo();
    b.checked = !b.checked;
    const el = els.get(b.id);
    el.classList.toggle('done', b.checked);
    const cb = el.querySelector('.blk-check');
    cb.classList.toggle('on', b.checked);
    cb.setAttribute('aria-checked', String(b.checked));
    changed();
  }
  function toggleOpen(b) {
    b.collapsed = !b.collapsed;
    const a = document.activeElement;
    const off = a && a.classList.contains('blk-text') && els.get(b.id).contains(a) ? caretOffset(a) : null;
    render();
    if (off != null) focus(b.id, off);
    changed();
  }

  function cellKeys(e, t) {
    const b = blockOf(t);
    const r = Number(t.dataset.r); const c = Number(t.dataset.c);
    const rows = b.rows;
    const go = (rr, cc) => { const cell = els.get(b.id).querySelector(`.blk-cell[data-r="${rr}"][data-c="${cc}"]`); if (cell) { setCaret(cell, 'end'); return true; } return false; };
    if (e.key === 'Tab') {
      e.preventDefault();
      let rr = r; let cc = c + (e.shiftKey ? -1 : 1);
      if (cc >= rows[0].length) { cc = 0; rr++; }
      if (cc < 0) { cc = rows[0].length - 1; rr--; }
      if (rr >= rows.length) { pushUndo(); rows.push(rows[0].map(() => '')); rerenderBlock(b.id); changed(); }
      if (rr >= 0) go(rr, cc);
    } else if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      if (!go(r + 1, c)) { pushUndo(); rows.push(rows[0].map(() => '')); rerenderBlock(b.id); changed(); go(r + 1, c); }
    } else if (e.key === 'ArrowUp' && caretLine(t, 'first')) {
      if (r > 0) { e.preventDefault(); go(r - 1, c); } else { const j = prevVisible(index(b.id)); if (j >= 0) { e.preventDefault(); focus(blocks[j].id, 'end'); } }
    } else if (e.key === 'ArrowDown' && caretLine(t, 'last')) {
      if (r < rows.length - 1) { e.preventDefault(); go(r + 1, c); } else { const j = nextVisible(index(b.id)); if (j < blocks.length) { e.preventDefault(); focus(blocks[j].id, 0); } }
    } else if (e.key === 'Escape') { e.preventDefault(); selectBlocks([b.id]); }
    else if ((e.metaKey || e.ctrlKey) && ['b', 'i', 'u', 'e', 'k'].includes(e.key.toLowerCase())) {
      e.preventDefault();
      const k = e.key.toLowerCase();
      if (k === 'k') linkPrompt(); else format(k === 'e' ? 'code' : k);
    }
  }

  function slashKeys(e) {
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      const n = slash.items.length;
      if (n) { slash.index = (slash.index + (e.key === 'ArrowDown' ? 1 : -1) + n) % n; slashUpdate(); }
      return true;
    }
    if (e.key === 'Enter' || e.key === 'Tab') {
      if (!slash.items.length) { closeSlash(); return false; }
      e.preventDefault();
      pickSlash(slash.index);
      return true;
    }
    if (e.key === 'Escape') { e.preventDefault(); closeSlash(); return true; }
    return false;
  }

  // ---------- Inline formatting ----------
  function format(tag, color) {
    const sel = getSelection();
    if (!sel.rangeCount) return;
    const r = sel.getRangeAt(0);
    const t = r.commonAncestorContainer.nodeType === 1 ? r.commonAncestorContainer.closest('.blk-text, .blk-cell, .blk-caption') : r.commonAncestorContainer.parentElement.closest('.blk-text, .blk-cell, .blk-caption');
    if (!t || t.classList.contains('blk-code')) return;
    pushUndo();
    if (r.collapsed) return;
    // Already inside that formatting: take it off.
    const node = r.commonAncestorContainer.nodeType === 1 ? r.commonAncestorContainer : r.commonAncestorContainer.parentElement;
    const inside = node.closest(tag === 'mark' ? 'mark, span[data-c]' : tag);
    if (inside && t.contains(inside) && inside !== t && (!color || inside.dataset.c === color || color === 'none')) {
      const parent = inside.parentNode;
      while (inside.firstChild) parent.insertBefore(inside.firstChild, inside);
      parent.removeChild(inside);
    } else if (color === 'none') {
      return;
    } else {
      const frag = r.extractContents();
      // Remove the same tag inside the selection, so formatting doesn't nest.
      frag.querySelectorAll(tag === 'mark' ? 'mark, span[data-c]' : tag).forEach((x) => x.replaceWith(...x.childNodes));
      let el;
      if (tag === 'mark') { el = document.createElement(color && color.startsWith('t-') ? 'span' : 'mark'); el.dataset.c = color ? color.replace(/^t-/, '') : 'yellow'; }
      else el = document.createElement(tag);
      el.append(frag);
      r.insertNode(el);
      const nr = document.createRange();
      nr.selectNodeContents(el);
      sel.removeAllRanges(); sel.addRange(nr);
    }
    t.dispatchEvent(new Event('input', { bubbles: true }));
    updateToolbar();
  }

  function linkPrompt() {
    const sel = getSelection();
    if (!sel.rangeCount || sel.isCollapsed) { toast('Select some text first'); return; }
    const range = sel.getRangeAt(0).cloneRange();
    const t = (range.commonAncestorContainer.nodeType === 1 ? range.commonAncestorContainer : range.commonAncestorContainer.parentElement).closest('.blk-text, .blk-cell, .blk-caption');
    if (!t) return;
    const existing = (range.commonAncestorContainer.nodeType === 1 ? range.commonAncestorContainer : range.commonAncestorContainer.parentElement).closest('a');
    const form = h(`<form class="de-linkform"><input type="text" placeholder="Paste a link or type a page name" aria-label="Link" value="${esc(existing ? existing.getAttribute('href') || '' : '')}"><div class="de-linkresults"></div></form>`);
    const input = form.querySelector('input');
    const results = form.querySelector('.de-linkresults');
    const pop = popover(range.getBoundingClientRect(), form);
    const apply = (html) => {
      pop.close();
      t.focus();
      sel.removeAllRanges(); sel.addRange(range);
      pushUndo();
      if (existing && t.contains(existing)) existing.replaceWith(...existing.childNodes);
      if (html) document.execCommand('insertHTML', false, html);
      t.dispatchEvent(new Event('input', { bubbles: true }));
    };
    const text = esc(range.toString());
    const show = () => {
      const q = input.value.trim();
      const pages = q && !/^(https?:|mailto:|www\.)/i.test(q) ? findPage(q.toLowerCase(), 5) : [];
      results.innerHTML = pages.map((p) => `<button type="button" class="de-mi" data-id="${p.id}"><span class="de-mi-icon">${esc(p.icon || '📄')}</span><span class="de-mi-label">${esc(p.title || 'Untitled')}</span></button>`).join('')
        + (existing ? '<button type="button" class="de-mi danger" data-remove="1"><span class="de-mi-icon">✕</span><span class="de-mi-label">Remove link</span></button>' : '');
    };
    show();
    input.addEventListener('input', show);
    results.addEventListener('click', (e) => {
      const b = e.target.closest('button');
      if (!b) return;
      if (b.dataset.remove) apply(text);
      else apply(`<a data-page="${b.dataset.id}">${text}</a>`);
    });
    form.addEventListener('submit', (e) => {
      e.preventDefault();
      const url = safeUrl(input.value);
      if (!url) { if (results.querySelector('[data-id]')) results.querySelector('[data-id]').click(); return; }
      apply(`<a href="${esc(url)}">${text}</a>`);
    });
  }

  // Floating toolbar over selected text.
  const toolbar = h(`<div class="de-toolbar" role="toolbar" aria-label="Text formatting" hidden>
    <button type="button" data-f="turn" title="Turn into">Text ▾</button>
    <button type="button" data-f="b" title="Bold (Ctrl+B)"><b>B</b></button>
    <button type="button" data-f="i" title="Italic (Ctrl+I)"><i>I</i></button>
    <button type="button" data-f="u" title="Underline (Ctrl+U)"><u>U</u></button>
    <button type="button" data-f="s" title="Strikethrough (Ctrl+Shift+X)"><s>S</s></button>
    <button type="button" data-f="code" title="Code (Ctrl+E)"><code>&lt;&gt;</code></button>
    <button type="button" data-f="link" title="Link (Ctrl+K)">${ICONS.link}</button>
    <button type="button" data-f="color" title="Colour">A ▾</button></div>`);
  document.body.append(toolbar);
  toolbar.addEventListener('pointerdown', (e) => e.preventDefault());
  toolbar.addEventListener('click', (e) => {
    const b = e.target.closest('button');
    if (!b) return;
    const f = b.dataset.f;
    if (f === 'link') return linkPrompt();
    if (f === 'turn') {
      const blk = blockOf(getSelection().anchorNode.parentElement);
      if (!blk) return;
      return menu(b, TEXT_TYPES.map((k) => ({ label: TYPES[k].label, icon: TYPE_ICON[k], checked: blk.type === k, onClick: () => setType(blk, k) })), { focus: false });
    }
    if (f === 'color') {
      const saved = getSelection().getRangeAt(0).cloneRange();
      const again = () => { const s = getSelection(); s.removeAllRanges(); s.addRange(saved); };
      return menu(b, [{ heading: 'Text colour' }, ...COLORS.map((c) => ({ label: c[0].toUpperCase() + c.slice(1), icon: `<span class="swatch" data-c="${c}">A</span>`, onClick: () => { again(); format('mark', `t-${c}`); } })),
        { heading: 'Highlight' }, ...COLORS.map((c) => ({ label: c[0].toUpperCase() + c.slice(1), icon: `<span class="swatch bg" data-c="${c}">A</span>`, onClick: () => { again(); format('mark', c); } })),
        '-', { label: 'Remove colour', onClick: () => { again(); format('mark', 'none'); } }], { focus: false });
    }
    format(f);
  });
  function updateToolbar() {
    const sel = getSelection();
    if (!sel.rangeCount || sel.isCollapsed) { toolbar.hidden = true; return; }
    const r = sel.getRangeAt(0);
    const node = r.commonAncestorContainer.nodeType === 1 ? r.commonAncestorContainer : r.commonAncestorContainer.parentElement;
    const t = node && node.closest('.blk-text, .blk-cell, .blk-caption');
    if (!t || !root.contains(t) || t.classList.contains('blk-code')) { toolbar.hidden = true; return; }
    const blk = blockOf(t);
    toolbar.querySelector('[data-f="turn"]').textContent = `${blk && TYPES[blk.type] ? TYPES[blk.type].label : 'Text'} ▾`;
    toolbar.querySelector('[data-f="turn"]').hidden = !t.classList.contains('blk-text');
    toolbar.hidden = false;
    const rect = r.getBoundingClientRect();
    place(toolbar, { left: rect.left, right: rect.right, width: rect.width, top: rect.top - 44, bottom: rect.top - 6 }, 'center', 0);
    if (rect.top < 60) place(toolbar, rect, 'center', 8);
  }
  const onSel = () => { if (!destroyed) updateToolbar(); };
  document.addEventListener('selectionchange', onSel);

  // ---------- Clicks ----------
  root.addEventListener('click', (e) => {
    const b = blockOf(e.target);
    if (!b) return;
    if (e.target.closest('.blk-check')) { toggleCheck(b); return; }
    if (e.target.closest('.blk-arrow')) { toggleOpen(b); return; }
    if (e.target.closest('.blk-emoji')) { emojiPicker(e.target.closest('.blk-emoji'), (em) => { pushUndo(); b.emoji = em || '💡'; rerenderBlock(b.id); changed(); }, { remove: false }); return; }
    if (e.target.closest('.blk-add')) {
      const ids = withChildren(b.id);
      const empty = TYPES[b.type]?.text && !plain(b.text || '').trim() && b.type === 'p';
      if (empty) { focus(b.id, 0); document.execCommand('insertText', false, '/'); return; }
      const nb = { id: bid(), type: 'p', text: '', indent: b.indent || 0 };
      pushUndo();
      insertAfter(ids[ids.length - 1], [nb]);
      document.execCommand('insertText', false, '/');
      return;
    }
    if (e.target.closest('.blk-upload')) { if (!b.uploading) pickFiles(b, b.type === 'image' ? 'image/*' : ''); return; }
    if (e.target.closest('.blk-copy')) { navigator.clipboard.writeText(b.text || '').then(() => toast('Copied')); return; }
    if (e.target.closest('.blk-tadd.row')) { pushUndo(); b.rows.push(b.rows[0].map(() => '')); rerenderBlock(b.id); changed(); return; }
    if (e.target.closest('.blk-tadd.col')) { pushUndo(); b.rows.forEach((r) => r.push('')); rerenderBlock(b.id); changed(); return; }
    const link = e.target.closest('a[data-page], a.blk-pagelink');
    if (link) {
      e.preventDefault();
      const id = link.dataset.page || (link.getAttribute('href') || '').replace('#/p/', '');
      if (id) openPage(id);
      return;
    }
    const ext = e.target.closest('.blk-text a[href], .blk-cell a[href]');
    if (ext && (e.metaKey || e.ctrlKey || !ext.closest('[contenteditable="true"]'))) { e.preventDefault(); window.open(ext.href, '_blank', 'noopener'); return; }
    if (ext) { e.preventDefault(); linkHover(ext); }
    if (e.target === root) {
      // A click below the last block: continue there.
      const last = blocks[blocks.length - 1];
      if (last && (last.type !== 'p' || plain(last.text || '').trim())) { const nb = { id: bid(), type: 'p', text: '', indent: 0 }; pushUndo(); insertAfter(last.id, [nb]); }
      else if (last) focus(last.id, 'end');
    }
  });
  root.addEventListener('change', (e) => {
    if (e.target.matches('.blk-codebar select')) { const b = blockOf(e.target); b.lang = e.target.value; changed(); }
  });

  function linkHover(a) {
    const url = a.getAttribute('href');
    menu(a, [{ label: 'Open link', hint: url.replace(/^https?:\/\//, '').slice(0, 40), icon: ICONS.open, onClick: () => window.open(url, '_blank', 'noopener') },
      { label: 'Edit link', icon: ICONS.link, onClick: () => { const r = document.createRange(); r.selectNodeContents(a); const s = getSelection(); s.removeAllRanges(); s.addRange(r); linkPrompt(); } },
      { label: 'Copy link', icon: ICONS.copy, onClick: () => navigator.clipboard.writeText(url) }], { focus: false });
  }

  // ---------- Block selection ----------
  function selectBlocks(ids) {
    for (const id of selected) els.get(id)?.classList.remove('sel');
    selected.clear();
    for (const id of ids) { selected.add(id); els.get(id)?.classList.add('sel'); }
    anchorSel = ids[0] || null;
    if (ids.length) {
      document.activeElement && document.activeElement.blur && document.activeElement.blur();
      getSelection().removeAllRanges();
      root.focus({ preventScroll: true });
    }
  }
  function selectAll() { selectBlocks(blocks.map((b) => b.id)); }
  function extendSelection(dir) {
    const order = blocks.filter((b) => !els.get(b.id)?.hidden).map((b) => b.id);
    const sel = order.filter((id) => selected.has(id));
    if (!sel.length) return;
    const a = order.indexOf(anchorSel);
    const first = order.indexOf(sel[0]); const last = order.indexOf(sel[sel.length - 1]);
    let lo = first; let hi = last;
    if (dir < 0) { if (hi > a) hi--; else lo = Math.max(0, lo - 1); } else { if (lo < a) lo++; else hi = Math.min(order.length - 1, hi + 1); }
    const keep = anchorSel;
    selectBlocks(order.slice(lo, hi + 1));
    anchorSel = keep;
    els.get(order[dir < 0 ? lo : hi])?.scrollIntoView({ block: 'nearest' });
  }
  root.tabIndex = -1;
  const onDocKey = (e) => {
    if (!selected.size || destroyed) return;
    if (document.activeElement && document.activeElement !== root && document.activeElement !== document.body && !root.contains(document.activeElement)) return;
    if (document.querySelector('dialog[open], .de-pop')) return;
    const mod = e.metaKey || e.ctrlKey;
    const order = blocks.filter((b) => !els.get(b.id)?.hidden).map((b) => b.id);
    const sel = order.filter((id) => selected.has(id));
    if (e.key === 'Escape') { e.preventDefault(); selectBlocks([]); return; }
    if (e.key === 'Enter') { e.preventDefault(); const id = sel[0]; selectBlocks([]); focus(id, 'end'); return; }
    if (e.key === 'Backspace' || e.key === 'Delete') { e.preventDefault(); removeBlocks(new Set(sel)); return; }
    if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
      e.preventDefault();
      if (mod && e.shiftKey) {
        const i = index(sel[0]);
        const keep = [...sel];
        if (e.key === 'ArrowUp' && i > 0) moveBlocks(new Set(sel), i - 1);
        if (e.key === 'ArrowDown') { const end = index(sel[sel.length - 1]) + 1; if (end < blocks.length) moveBlocks(new Set(sel), end + 1); }
        selectBlocks(keep);
        return;
      }
      if (e.shiftKey) { extendSelection(e.key === 'ArrowUp' ? -1 : 1); return; }
      const i = order.indexOf(e.key === 'ArrowUp' ? sel[0] : sel[sel.length - 1]);
      const j = Math.max(0, Math.min(order.length - 1, i + (e.key === 'ArrowUp' ? -1 : 1)));
      selectBlocks([order[j]]);
      els.get(order[j])?.scrollIntoView({ block: 'nearest' });
      return;
    }
    if (e.key === 'Tab') { e.preventDefault(); indent(sel, e.shiftKey ? -1 : 1); selectBlocks(sel); return; }
    if (mod && e.key.toLowerCase() === 'a') { e.preventDefault(); selectAll(); return; }
    if (mod && e.key.toLowerCase() === 'd') { e.preventDefault(); duplicate(new Set(sel)); return; }
    if (mod && (e.key.toLowerCase() === 'z')) { e.preventDefault(); if (e.shiftKey) doRedo(); else doUndo(); return; }
    if (e.key === '/' || (mod && e.key === '/')) { e.preventDefault(); blockMenu(els.get(sel[0]).querySelector('.blk-handle'), blocks[index(sel[0])]); }
  };
  document.addEventListener('keydown', onDocKey);
  const onCopy = (e) => {
    if (!selected.size || destroyed) return;
    if (document.activeElement && root.contains(document.activeElement) && document.activeElement !== root) return;
    const list = blocks.filter((b) => selected.has(b.id));
    e.clipboardData.setData('text/plain', blocksToMd(list, { lookup }));
    e.clipboardData.setData('application/x-dogear', JSON.stringify(list));
    e.preventDefault();
    if (e.type === 'cut') removeBlocks(new Set(list.map((b) => b.id)));
  };
  document.addEventListener('copy', onCopy);
  document.addEventListener('cut', onCopy);
  const onDocDown = (e) => {
    if (!selected.size) return;
    if (!e.target.closest('.blk-handle') && !e.target.closest('.de-pop')) selectBlocks([]);
  };
  document.addEventListener('pointerdown', onDocDown);

  function duplicate(ids) {
    pushUndo();
    const list = blocks.filter((b) => ids.has(b.id)).map((b) => ({ ...JSON.parse(JSON.stringify(b)), id: bid() }));
    const last = blocks.filter((b) => ids.has(b.id)).pop();
    insertAfter(last.id, list, { focusId: null });
    selectBlocks(list.map((b) => b.id));
  }

  // ---------- Paste and drop ----------
  root.addEventListener('paste', (e) => {
    const t = e.target.closest && e.target.closest('.blk-text, .blk-cell, .blk-caption');
    if (!t) return;
    const b = blockOf(t);
    const cd = e.clipboardData;
    const files = [...(cd.files || [])];
    if (files.length && !t.classList.contains('blk-code')) { e.preventDefault(); insertFiles(b.id, files); return; }
    const own = cd.getData('application/x-dogear');
    const text = cd.getData('text/plain');
    if (b.type === 'code' || t.classList.contains('blk-code')) { e.preventDefault(); document.execCommand('insertText', false, text); return; }
    if (own && t.classList.contains('blk-text')) {
      try {
        const list = JSON.parse(own).map((x) => ({ ...x, id: bid() }));
        e.preventDefault();
        pushUndo();
        const empty = !plain(b.text || '').trim();
        insertAfter(b.id, list, { focusId: list[list.length - 1].id });
        if (empty) { blocks = blocks.filter((x) => x.id !== b.id); render(); focus(list[list.length - 1].id); changed(); }
        return;
      } catch { /* fall through */ }
    }
    const html = cd.getData('text/html');
    const multi = /\n/.test(text.trim());
    if (t.classList.contains('blk-text') && multi && (looksLikeMarkdown(text) || text.split('\n').length > 1)) {
      e.preventDefault();
      pushUndo();
      const list = textToBlocks(text, { findPage: (title) => { const p = findPage(title.toLowerCase(), 1)[0]; return p && (p.title || '').toLowerCase() === title.toLowerCase() ? p.id : null; } });
      if (!list.length) return;
      const empty = !plain(b.text || '').trim();
      if (empty && list[0]) { Object.assign(b, list[0], { id: b.id }); list.shift(); }
      blocks.splice(index(b.id) + 1, 0, ...list);
      render();
      focus((list[list.length - 1] || b).id, 'end');
      changed();
      return;
    }
    e.preventDefault();
    const url = safeUrl(text.trim());
    const sel = getSelection();
    if (url && /^https?:\/\/\S+$/.test(text.trim()) && sel.rangeCount && !sel.isCollapsed) {
      document.execCommand('insertHTML', false, `<a href="${esc(url)}">${esc(sel.toString())}</a>`);
    } else if (url && /^https?:\/\/\S+$/.test(text.trim())) {
      document.execCommand('insertHTML', false, `<a href="${esc(url)}">${esc(text.trim())}</a>&nbsp;`);
    } else if (html && !multi) {
      document.execCommand('insertHTML', false, cleanInline(html.replace(/<\/(p|div|h\d|li)>/gi, ' ')).replace(/(<br>)+/g, ' '));
    } else {
      document.execCommand('insertHTML', false, mdInline(text.replace(/\n/g, ' ')));
    }
  });

  // Files dropped from the desktop become pictures/files where they land.
  root.addEventListener('dragover', (e) => { if (e.dataTransfer && [...e.dataTransfer.types].includes('Files')) { e.preventDefault(); showDrop(e.clientY); } });
  root.addEventListener('dragleave', (e) => { if (!root.contains(e.relatedTarget)) hideDrop(); });
  root.addEventListener('drop', (e) => {
    if (!e.dataTransfer || !e.dataTransfer.files.length) return;
    e.preventDefault();
    const at = dropIndex(e.clientY);
    hideDrop();
    insertFiles(at.index > 0 ? blocks[at.index - 1].id : null, e.dataTransfer.files);
  });

  // ---------- Dragging blocks by the handle (mouse and touch) ----------
  const dropLine = h('<div class="ed-drop" hidden></div>');
  function dropIndex(y) {
    const vis = blocks.filter((b) => !els.get(b.id)?.hidden);
    for (let k = 0; k < vis.length; k++) {
      const r = els.get(vis[k].id).getBoundingClientRect();
      if (y < r.top + r.height / 2) return { index: index(vis[k].id), top: r.top, left: r.left };
    }
    const last = vis[vis.length - 1];
    const r = last ? els.get(last.id).getBoundingClientRect() : root.getBoundingClientRect();
    return { index: blocks.length, top: r.bottom, left: r.left };
  }
  function showDrop(y, indentPx = 0) {
    if (!dropLine.isConnected) document.body.append(dropLine);
    const at = dropIndex(y);
    const box = root.getBoundingClientRect();
    dropLine.hidden = false;
    dropLine.style.top = `${at.top - 2}px`;
    dropLine.style.left = `${box.left + 28 + indentPx}px`;
    dropLine.style.width = `${Math.max(40, box.width - 28 - indentPx)}px`;
    return at;
  }
  function hideDrop() { dropLine.hidden = true; }

  root.addEventListener('pointerdown', (e) => {
    const handle = e.target.closest('.blk-handle');
    if (!handle || e.button > 0) return;
    e.preventDefault();
    const b = blockOf(handle);
    if (e.shiftKey && selected.size) {
      const order = blocks.map((x) => x.id);
      const a = order.indexOf(anchorSel); const z = order.indexOf(b.id);
      const keep = anchorSel;
      selectBlocks(order.slice(Math.min(a, z), Math.max(a, z) + 1));
      anchorSel = keep;
      return;
    }
    const start = { x: e.clientX, y: e.clientY };
    let dragging = false;
    let ghost = null;
    const ids = selected.has(b.id) ? new Set(blocks.filter((x) => selected.has(x.id)).flatMap((x) => withChildren(x.id))) : new Set(withChildren(b.id));
    handle.setPointerCapture(e.pointerId);
    const move = (ev) => {
      if (!dragging && Math.hypot(ev.clientX - start.x, ev.clientY - start.y) > 5) {
        dragging = true;
        closeMenus();
        ghost = h('<div class="ed-ghost"></div>');
        for (const id of ids) { const c = els.get(id).cloneNode(true); c.hidden = false; ghost.append(c); els.get(id).classList.add('dragging'); }
        document.body.append(ghost);
        root.classList.add('is-dragging');
      }
      if (!dragging) return;
      ghost.style.transform = `translate(${ev.clientX + 8}px, ${ev.clientY - 10}px)`;
      const at = dropIndex(ev.clientY);
      const above = blocks[at.index - 1];
      const nest = above && !ids.has(above.id) && ev.clientX - start.x > 40 ? 1 : 0;
      showDrop(ev.clientY, ((above && !ids.has(above.id) ? above.indent || 0 : 0) + nest) * 24);
      if (ev.clientY < 60) window.scrollBy(0, -12); else if (ev.clientY > window.innerHeight - 60) window.scrollBy(0, 12);
    };
    const up = (ev) => {
      handle.removeEventListener('pointermove', move);
      handle.removeEventListener('pointerup', up);
      handle.removeEventListener('pointercancel', up);
      if (!dragging) { blockMenu(handle, b); return; }
      ghost.remove();
      root.classList.remove('is-dragging');
      hideDrop();
      for (const id of ids) els.get(id)?.classList.remove('dragging');
      if (ev.type === 'pointercancel') return;
      const at = dropIndex(ev.clientY);
      const above = blocks[at.index - 1];
      const nest = above && !ids.has(above.id) && ev.clientX - start.x > 40 ? 1 : 0;
      const ind = above && !ids.has(above.id) ? Math.min(MAX_INDENT, (above.indent || 0) + nest) : 0;
      if (blocks[at.index] && ids.has(blocks[at.index].id) && !nest) return; // dropped where it was
      moveBlocks(ids, at.index, ind);
    };
    handle.addEventListener('pointermove', move);
    handle.addEventListener('pointerup', up);
    handle.addEventListener('pointercancel', up);
  });

  // ---------- Block menu (the handle) ----------
  function blockMenu(anchor, b) {
    if (!selected.has(b.id)) selectBlocks([b.id]);
    const ids = new Set(selected);
    const one = ids.size === 1;
    const items = [{ heading: one ? TYPES[b.type]?.label || 'Block' : `${ids.size} blocks` }];
    if (TYPES[b.type]?.text) items.push({ label: 'Turn into', icon: '↻', submenu: () => TEXT_TYPES.map((k) => ({ label: TYPES[k].label, icon: TYPE_ICON[k], checked: b.type === k, onClick: () => { for (const id of ids) { const x = blocks[index(id)]; if (TYPES[x.type]?.text) setType(x, k); } selectBlocks([...ids]); } })) });
    items.push({ label: 'Colour', icon: '🎨', submenu: () => [{ label: 'Default', onClick: () => colorBlocks(ids, null) }, ...COLORS.map((c) => ({ label: c[0].toUpperCase() + c.slice(1), icon: `<span class="swatch" data-c="${c}">A</span>`, checked: b.color === c, onClick: () => colorBlocks(ids, c) })), ...COLORS.map((c) => ({ label: `${c[0].toUpperCase() + c.slice(1)} background`, icon: `<span class="swatch bg" data-c="${c}">A</span>`, checked: b.color === `${c}-bg`, onClick: () => colorBlocks(ids, `${c}-bg`) }))] });
    if (b.type === 'table' && one) {
      items.push('-',
        { label: b.header ? 'Plain first row' : 'Header row', icon: '▤', onClick: () => { pushUndo(); b.header = !b.header; rerenderBlock(b.id); changed(); } },
        { label: 'Add row', icon: '+', onClick: () => { pushUndo(); b.rows.push(b.rows[0].map(() => '')); rerenderBlock(b.id); changed(); } },
        { label: 'Add column', icon: '+', onClick: () => { pushUndo(); b.rows.forEach((r) => r.push('')); rerenderBlock(b.id); changed(); } },
        { label: 'Delete last row', icon: '−', onClick: () => { if (b.rows.length > 1) { pushUndo(); b.rows.pop(); rerenderBlock(b.id); changed(); } } },
        { label: 'Delete last column', icon: '−', onClick: () => { if (b.rows[0].length > 1) { pushUndo(); b.rows.forEach((r) => r.pop()); rerenderBlock(b.id); changed(); } } });
    }
    if (b.type === 'image' && b.file && one) {
      items.push('-', { label: 'Width', icon: '↔', submenu: () => [25, 50, 75, 100].map((w) => ({ label: `${w}%`, checked: (Number(b.width) || 100) === w, onClick: () => { pushUndo(); b.width = w; rerenderBlock(b.id); changed(); } })) },
        { label: 'Replace', icon: ICONS.upload, onClick: () => pickFiles(b, 'image/*') },
        { label: 'Open full size', icon: ICONS.open, onClick: () => window.open(fileUrl(b.file), '_blank', 'noopener') });
    }
    if (b.type === 'file' && b.file && one) items.push('-', { label: 'Replace', icon: ICONS.upload, onClick: () => pickFiles(b, '') });
    if ((b.type === 'file' || b.type === 'image') && b.file && one && opts.owner !== false) items.push({ label: 'Send as a Bone link', icon: ICONS.link || '🔗', onClick: () => sendWithBone(b) });
    if ((b.type === 'page' || b.type === 'link' || b.type === 'db') && one && b.page) items.push('-', { label: 'Open', icon: ICONS.open, onClick: () => openPage(b.page) });
    items.push('-',
      { label: 'Duplicate', icon: ICONS.copy, kbd: 'Ctrl+D', onClick: () => duplicate(ids) },
      { label: 'Copy as Markdown', icon: ICONS.copy, onClick: () => navigator.clipboard.writeText(blocksToMd(blocks.filter((x) => ids.has(x.id)), { lookup })).then(() => toast('Copied')) },
      { label: 'Move up', icon: '↑', kbd: 'Ctrl+Shift+↑', onClick: () => { const i = index([...ids][0]); if (i > 0) moveBlocks(ids, i - 1); selectBlocks([...ids]); } },
      { label: 'Move down', icon: '↓', kbd: 'Ctrl+Shift+↓', onClick: () => { const last = index([...ids].pop()) + 1; if (last < blocks.length) moveBlocks(ids, last + 1); selectBlocks([...ids]); } },
      { label: 'Delete', icon: ICONS.trash, danger: true, kbd: 'Del', onClick: () => removeBlocks(ids) });
    menu(anchor, items);
  }
  // A Bone share link (Park) for this file: anyone with it can download it for 30 days.
  async function sendWithBone(b) {
    toast('Making a Bone link…', { ms: 30000 });
    try {
      const out = await api('POST', `/api/v1/files/${encodeURIComponent(b.file)}/bone`, { title: b.name || 'File' });
      let copied = false;
      try { await navigator.clipboard.writeText(out.url); copied = true; } catch { /* no clipboard access */ }
      toast(copied ? 'Bone link copied (works for 30 days)' : 'Bone link made', { action: 'Open', onAction: () => window.open(out.url, '_blank', 'noopener'), ms: 10000 });
    } catch (err) {
      toast(err.code === 'not_set_up' ? 'Park is not connected yet (see the README)' : err.message || 'Park could not be reached');
    }
  }
  function colorBlocks(ids, c) {
    pushUndo();
    for (const id of ids) { const x = blocks[index(id)]; if (c) x.color = c; else delete x.color; }
    render();
    selectBlocks([...ids]);
    changed();
  }

  // ---------- Public ----------
  function flush() { emit.flush(); }

  return {
    setBlocks(list, { keepFocus = false } = {}) {
      const a = keepFocus ? snapshot().focus : null;
      blocks = Array.isArray(list) && list.length ? JSON.parse(JSON.stringify(list)) : [{ id: bid(), type: 'p', text: '', indent: 0 }];
      for (const b of blocks) if (!b.id) b.id = bid();
      undo = []; redo = [];
      render();
      if (a) focus(a.id, a.offset);
    },
    getBlocks: () => blocks.map((b) => ({ ...b })),
    focusStart() { if (blocks[0]) focus(blocks[0].id, 0); },
    focusEnd() { const last = blocks[blocks.length - 1]; if (last) focus(last.id, 'end'); },
    appendBlocks(list) { pushUndo(); blocks.push(...list); render(); changed(); },
    // A new empty block at the top (Enter in the title).
    newFirst() {
      pushUndo();
      const first = blocks[0];
      if (first && first.type === 'p' && !plain(first.text || '').trim()) { focus(first.id, 0); return; }
      const nb = { id: bid(), type: 'p', text: '', indent: 0 };
      blocks.unshift(nb); render(); focus(nb.id, 0); changed();
    },
    refreshLinks() {
      // Titles of linked pages changed: redraw just the blocks that show them.
      for (const b of blocks) if (['page', 'link'].includes(b.type) || (b.text || '').includes('data-page')) {
        const el = els.get(b.id);
        if (el && !el.contains(document.activeElement)) rerenderBlock(b.id);
      }
    },
    flush,
    destroy() { destroyed = true; emit.flush(); document.removeEventListener('selectionchange', onSel); document.removeEventListener('keydown', onDocKey); document.removeEventListener('copy', onCopy); document.removeEventListener('cut', onCopy); document.removeEventListener('pointerdown', onDocDown); toolbar.remove(); dropLine.remove(); closeSlash(); },
  };
}
