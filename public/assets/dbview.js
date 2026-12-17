// Databases: a page of kind 'db' whose rows are its child pages. The setup (properties and
// views) is the page's `schema`; each row keeps its values in `props`, keyed by property id.
// Views: table, board, list, calendar and gallery, each with its own filters and sorts.
import { esc, COLORS } from '/share/render.js';
import { store, newId, posBetween, byPos } from './store.js';
import { h, menu, popover, closeMenus, ICONS, toast, confirmDialog, promptDialog, emojiPicker } from './ui.js';
import { toCsv } from './md.js';

export const PROP_TYPES = {
  text: { label: 'Text', icon: '≡' },
  number: { label: 'Number', icon: '#' },
  select: { label: 'Select', icon: '◉' },
  multi: { label: 'Multi-select', icon: '☰' },
  status: { label: 'Status', icon: '◔' },
  date: { label: 'Date', icon: '📅' },
  checkbox: { label: 'Checkbox', icon: '☑' },
  url: { label: 'URL', icon: '🔗' },
  email: { label: 'Email', icon: '@' },
  phone: { label: 'Phone', icon: '☎' },
  created: { label: 'Created time', icon: '⏱' },
  edited: { label: 'Edited time', icon: '✎' },
};
const VIEW_TYPES = { table: { label: 'Table', icon: ICONS.db }, board: { label: 'Board', icon: ICONS.board }, list: { label: 'List', icon: ICONS.list }, calendar: { label: 'Calendar', icon: ICONS.calendar }, gallery: { label: 'Gallery', icon: ICONS.gallery } };
const sid = () => newId().slice(0, 8);
const optionColor = (i) => COLORS[i % COLORS.length];

export function defaultSchema() {
  const status = { id: sid(), name: 'Status', type: 'status', options: [{ id: sid(), name: 'Not started', color: 'gray' }, { id: sid(), name: 'In progress', color: 'blue' }, { id: sid(), name: 'Done', color: 'green' }] };
  return {
    props: [status, { id: sid(), name: 'Tags', type: 'multi', options: [] }, { id: sid(), name: 'Date', type: 'date' }],
    views: [{ id: sid(), name: 'Table', type: 'table', filters: [], sorts: [], hidden: [] }],
  };
}

export function schemaOf(db) {
  const s = db && db.schema && typeof db.schema === 'object' ? db.schema : null;
  const out = { props: Array.isArray(s && s.props) ? s.props : [], views: Array.isArray(s && s.views) && s.views.length ? s.views : [{ id: 'default', name: 'Table', type: 'table', filters: [], sorts: [], hidden: [] }] };
  return JSON.parse(JSON.stringify(out));
}

// ---------- Values ----------
export function valueOf(row, prop) {
  if (prop.id === 'title') return row.title || '';
  if (prop.type === 'created') return row.created_at;
  if (prop.type === 'edited') return row.updated_at;
  const v = row.props ? row.props[prop.id] : undefined;
  return v === undefined ? null : v;
}
function isEmpty(v) { return v == null || v === '' || (Array.isArray(v) && !v.length) || v === false; }
function optionName(prop, id) { const o = (prop.options || []).find((x) => x.id === id); return o ? o.name : ''; }
export function textOf(row, prop) {
  const v = valueOf(row, prop);
  if (v == null) return '';
  switch (prop.type) {
    case 'select': case 'status': return optionName(prop, v);
    case 'multi': return (Array.isArray(v) ? v : []).map((id) => optionName(prop, id)).filter(Boolean).join(', ');
    case 'checkbox': return v ? 'Yes' : 'No';
    case 'created': case 'edited': return new Date(v).toISOString();
    default: return String(v);
  }
}
function fmtDate(s) {
  if (!s) return '';
  const d = new Date(`${String(s).slice(0, 10)}T00:00:00`);
  if (Number.isNaN(d.getTime())) return String(s);
  return d.toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: d.getFullYear() === new Date().getFullYear() ? undefined : 'numeric' });
}
const todayStr = () => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };

function chip(prop, id) {
  const o = (prop.options || []).find((x) => x.id === id);
  if (!o) return '';
  return `<span class="chip" data-c="${esc(o.color || 'gray')}">${esc(o.name)}</span>`;
}

export function cellHtml(row, prop) {
  const v = valueOf(row, prop);
  switch (prop.type) {
    case 'select': case 'status': return v ? chip(prop, v) : '';
    case 'multi': return (Array.isArray(v) ? v : []).map((id) => chip(prop, id)).join('');
    case 'checkbox': return `<span class="db-check${v ? ' on' : ''}" role="checkbox" aria-checked="${!!v}">${v ? ICONS.check : ''}</span>`;
    case 'date': return v ? `<span class="db-date${String(v) < todayStr() ? ' past' : ''}">${esc(fmtDate(v))}</span>` : '';
    case 'url': return v ? `<a href="${esc(/^https?:/i.test(v) ? v : `https://${v}`)}" target="_blank" rel="noopener noreferrer">${esc(String(v).replace(/^https?:\/\//, ''))}</a>` : '';
    case 'email': return v ? `<a href="mailto:${esc(v)}">${esc(v)}</a>` : '';
    case 'phone': return v ? `<a href="tel:${esc(v)}">${esc(v)}</a>` : '';
    case 'number': return v == null || v === '' ? '' : esc(Number(v).toLocaleString());
    case 'created': case 'edited': return `<span class="muted">${esc(new Date(v).toLocaleDateString(undefined, { day: 'numeric', month: 'short' }))}</span>`;
    default: return esc(v || '');
  }
}

// ---------- Filters and sorts ----------
const OPS = {
  text: [['contains', 'contains'], ['not_contains', 'does not contain'], ['is', 'is'], ['is_not', 'is not'], ['empty', 'is empty'], ['not_empty', 'is not empty']],
  number: [['eq', '='], ['ne', '≠'], ['gt', '>'], ['lt', '<'], ['ge', '≥'], ['le', '≤'], ['empty', 'is empty'], ['not_empty', 'is not empty']],
  select: [['is', 'is'], ['is_not', 'is not'], ['empty', 'is empty'], ['not_empty', 'is not empty']],
  multi: [['has', 'has'], ['has_not', 'does not have'], ['empty', 'is empty'], ['not_empty', 'is not empty']],
  date: [['is', 'is'], ['before', 'is before'], ['after', 'is after'], ['today', 'is today'], ['week', 'is in the next 7 days'], ['overdue', 'is before today'], ['empty', 'is empty'], ['not_empty', 'is not empty']],
  checkbox: [['checked', 'is ticked'], ['unchecked', 'is not ticked']],
  created: [['before', 'is before'], ['after', 'is after']],
};
const opsFor = (type) => OPS[{ title: 'text', url: 'text', email: 'text', phone: 'text', status: 'select', edited: 'created' }[type] || type] || OPS.text;

export function matches(row, f, props) {
  const prop = f.prop === 'title' ? { id: 'title', type: 'text' } : props.find((p) => p.id === f.prop);
  if (!prop) return true;
  const v = valueOf(row, prop);
  const val = f.value;
  const s = (x) => String(x ?? '').toLowerCase();
  switch (f.op) {
    case 'empty': return isEmpty(v);
    case 'not_empty': return !isEmpty(v);
    case 'contains': return s(textOf(row, prop)).includes(s(val));
    case 'not_contains': return !s(textOf(row, prop)).includes(s(val));
    case 'is': return prop.type === 'date' ? String(v || '').slice(0, 10) === String(val || '') : ['select', 'status'].includes(prop.type) ? v === val : s(v) === s(val);
    case 'is_not': return ['select', 'status'].includes(prop.type) ? v !== val : s(v) !== s(val);
    case 'has': return Array.isArray(v) && v.includes(val);
    case 'has_not': return !Array.isArray(v) || !v.includes(val);
    case 'eq': return v !== null && v !== '' && Number(v) === Number(val);
    case 'ne': return Number(v) !== Number(val);
    case 'gt': return v !== null && v !== '' && Number(v) > Number(val);
    case 'lt': return v !== null && v !== '' && Number(v) < Number(val);
    case 'ge': return v !== null && v !== '' && Number(v) >= Number(val);
    case 'le': return v !== null && v !== '' && Number(v) <= Number(val);
    case 'checked': return !!v;
    case 'unchecked': return !v;
    case 'before': return v != null && v !== '' && (typeof v === 'number' ? v < Date.parse(val) : String(v).slice(0, 10) < String(val));
    case 'after': return v != null && v !== '' && (typeof v === 'number' ? v > Date.parse(val) + 86399999 : String(v).slice(0, 10) > String(val));
    case 'today': return String(v || '').slice(0, 10) === todayStr();
    case 'week': { if (!v) return false; const d = String(v).slice(0, 10); const end = new Date(Date.now() + 7 * 86400000).toISOString().slice(0, 10); return d >= todayStr() && d <= end; }
    case 'overdue': return !!v && String(v).slice(0, 10) < todayStr();
    default: return true;
  }
}

export function rowsFor(db, view, { search = '' } = {}) {
  const schema = schemaOf(db);
  let rows = store.children(db.id).filter((r) => !r.template);
  const filters = (view.filters || []).filter((f) => f.prop && f.op);
  if (filters.length) rows = rows.filter((r) => (view.match === 'any' ? filters.some((f) => matches(r, f, schema.props)) : filters.every((f) => matches(r, f, schema.props))));
  if (search) { const q = search.toLowerCase(); rows = rows.filter((r) => (r.title || '').toLowerCase().includes(q) || schema.props.some((p) => textOf(r, p).toLowerCase().includes(q))); }
  const sorts = (view.sorts || []).filter((s) => s.prop);
  if (sorts.length) {
    rows.sort((a, b) => {
      for (const s of sorts) {
        const prop = s.prop === 'title' ? { id: 'title', type: 'text' } : schema.props.find((p) => p.id === s.prop);
        if (!prop) continue;
        let va = valueOf(a, prop); let vb = valueOf(b, prop);
        if (['select', 'status'].includes(prop.type)) { const ids = (prop.options || []).map((o) => o.id); va = va ? ids.indexOf(va) : 999; vb = vb ? ids.indexOf(vb) : 999; }
        else if (prop.type === 'multi') { va = textOf(a, prop); vb = textOf(b, prop); }
        else if (prop.type === 'number') { va = va === null || va === '' ? Infinity : Number(va); vb = vb === null || vb === '' ? Infinity : Number(vb); }
        else if (prop.type === 'checkbox') { va = va ? 1 : 0; vb = vb ? 1 : 0; }
        else { va = va == null || va === '' ? '￿' : String(va).toLowerCase(); vb = vb == null || vb === '' ? '￿' : String(vb).toLowerCase(); }
        if (va < vb) return s.dir === 'desc' ? 1 : -1;
        if (va > vb) return s.dir === 'desc' ? -1 : 1;
      }
      return byPos(a, b);
    });
  }
  return rows;
}

// Values a new row gets so it shows up in a filtered view.
function defaultsFor(view, props) {
  const out = {};
  for (const f of view.filters || []) {
    const p = props.find((x) => x.id === f.prop);
    if (!p) continue;
    if (f.op === 'is' && ['select', 'status', 'text', 'date', 'url', 'email', 'phone'].includes(p.type)) out[p.id] = f.value;
    if (f.op === 'has' && p.type === 'multi') out[p.id] = [f.value];
    if (f.op === 'checked') out[p.id] = true;
    if (f.op === 'eq' && p.type === 'number') out[p.id] = Number(f.value);
    if (f.op === 'today') out[p.id] = todayStr();
  }
  return out;
}

// ---------- Editing one value ----------
export function setValue(row, prop, value) {
  if (prop.id === 'title') { store.update(row.id, { title: value }); return; }
  const props = { ...(row.props || {}) };
  if (value === null || value === undefined || value === '' || (Array.isArray(value) && !value.length)) delete props[prop.id];
  else props[prop.id] = value;
  store.update(row.id, { props });
}

function saveSchema(db, schema) { store.update(db.id, { schema }); }

export function editValue(anchor, row, prop, db) {
  const v = valueOf(row, prop);
  if (prop.type === 'checkbox') { setValue(row, prop, !v); return; }
  if (prop.type === 'created' || prop.type === 'edited') return;
  if (['select', 'status', 'multi'].includes(prop.type)) { optionPicker(anchor, row, prop, db); return; }
  const type = { number: 'number', date: 'date', url: 'url', email: 'email', phone: 'tel' }[prop.type] || 'text';
  const form = h(`<form class="db-edit"><${type === 'text' ? 'textarea rows="3"' : `input type="${type}"`} aria-label="${esc(prop.name || 'Title')}"></${type === 'text' ? 'textarea' : 'input'}>
    <div class="db-edit-actions">${prop.type === 'date' ? '<button type="button" class="btn small" data-today>Today</button><button type="button" class="btn small" data-clear>Clear</button>' : ''}<button class="btn small primary">Done</button></div></form>`);
  const input = form.querySelector('input, textarea');
  input.value = v == null ? '' : String(v).slice(0, prop.type === 'date' ? 10 : 100000);
  const save = () => {
    let val = input.value.trim();
    if (prop.type === 'number') val = val === '' ? null : Number(val);
    if (val !== (v ?? '') && val !== v) setValue(row, prop, val);
    closeMenus();
  };
  form.addEventListener('submit', (e) => { e.preventDefault(); save(); });
  input.addEventListener('keydown', (e) => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); save(); } });
  form.addEventListener('click', (e) => {
    if (e.target.dataset.today !== undefined) { input.value = todayStr(); save(); }
    if (e.target.dataset.clear !== undefined) { input.value = ''; save(); }
  });
  popover(anchor, form, { className: 'de-pop-edit' });
}

function optionPicker(anchor, row, prop, db) {
  const multi = prop.type === 'multi';
  const el = h(`<div class="db-opts"><input type="text" placeholder="Find or add an option" aria-label="Option"><div class="db-opts-list"></div></div>`);
  const input = el.querySelector('input');
  const list = el.querySelector('.db-opts-list');
  const current = () => { const r = store.get(row.id) || row; const v = valueOf(r, prop); return multi ? (Array.isArray(v) ? v : []) : v; };
  const draw = () => {
    const q = input.value.trim().toLowerCase();
    const opts = (prop.options || []).filter((o) => o.name.toLowerCase().includes(q));
    const cur = current();
    list.innerHTML = opts.map((o) => `<div class="db-opt"><button type="button" class="db-opt-pick${(multi ? cur.includes(o.id) : cur === o.id) ? ' on' : ''}" data-id="${o.id}"><span class="chip" data-c="${esc(o.color)}">${esc(o.name)}</span></button><button type="button" class="icon-btn small" data-edit="${o.id}" aria-label="Edit option">${ICONS.dots}</button></div>`).join('')
      + (q && !opts.some((o) => o.name.toLowerCase() === q) ? `<button type="button" class="db-opt-new" data-new="1">Add <span class="chip" data-c="${optionColor((prop.options || []).length)}">${esc(input.value.trim())}</span></button>` : '')
      + (!multi && cur ? '<button type="button" class="db-opt-new" data-clear="1">Clear</button>' : '');
  };
  const pick = (id) => {
    const r = store.get(row.id) || row;
    if (multi) { const cur = current(); setValue(r, prop, cur.includes(id) ? cur.filter((x) => x !== id) : [...cur, id]); draw(); }
    else { setValue(r, prop, current() === id ? null : id); closeMenus(); }
  };
  const add = () => {
    const name = input.value.trim().slice(0, 100);
    if (!name) return;
    const schema = schemaOf(store.get(db.id));
    const p = schema.props.find((x) => x.id === prop.id);
    const o = { id: sid(), name, color: optionColor((p.options || []).length) };
    p.options = [...(p.options || []), o];
    prop.options = p.options;
    saveSchema(db, schema);
    input.value = '';
    pick(o.id);
    if (multi) draw();
  };
  list.addEventListener('click', (e) => {
    const b = e.target.closest('button');
    if (!b) return;
    if (b.dataset.id) pick(b.dataset.id);
    else if (b.dataset.new) add();
    else if (b.dataset.clear) { setValue(store.get(row.id) || row, prop, null); closeMenus(); }
    else if (b.dataset.edit) editOption(b, db, prop, b.dataset.edit);
  });
  input.addEventListener('input', draw);
  input.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      const q = input.value.trim().toLowerCase();
      const exact = (prop.options || []).find((o) => o.name.toLowerCase() === q) || (q && (prop.options || []).find((o) => o.name.toLowerCase().includes(q)));
      if (exact) { pick(exact.id); input.value = ''; draw(); } else add();
    }
  });
  draw();
  popover(anchor, el, { className: 'de-pop-edit' });
}

function editOption(anchor, db, prop, optId) {
  const schema = schemaOf(store.get(db.id));
  const p = schema.props.find((x) => x.id === prop.id);
  const o = p.options.find((x) => x.id === optId);
  menu(anchor, [
    { label: 'Rename', icon: '✎', onClick: async () => { const name = await promptDialog('Rename option', { value: o.name }); if (name && name.trim()) { o.name = name.trim().slice(0, 100); saveSchema(db, schema); } } },
    { heading: 'Colour' },
    ...COLORS.map((c) => ({ label: c[0].toUpperCase() + c.slice(1), icon: `<span class="chip" data-c="${c}">&nbsp;</span>`, checked: o.color === c, onClick: () => { o.color = c; saveSchema(db, schema); } })),
    '-',
    { label: 'Delete option', icon: ICONS.trash, danger: true, onClick: () => { p.options = p.options.filter((x) => x.id !== optId); saveSchema(db, schema); } },
  ]);
}

// ---------- Property menu ----------
function propMenu(anchor, db, propId, view, rerender) {
  const schema = schemaOf(store.get(db.id));
  const v = schema.views.find((x) => x.id === view.id) || view;
  const isTitle = propId === 'title';
  const p = isTitle ? { id: 'title', name: 'Name', type: 'text' } : schema.props.find((x) => x.id === propId);
  if (!p) return;
  const save = () => { saveSchema(db, schema); rerender(); };
  const items = [{ heading: p.name || 'Property' }];
  if (!isTitle) {
    items.push({ label: 'Rename', icon: '✎', onClick: async () => { const name = await promptDialog('Rename property', { value: p.name }); if (name && name.trim()) { p.name = name.trim().slice(0, 100); save(); } } });
    items.push({ label: 'Type', icon: PROP_TYPES[p.type]?.icon || '≡', hint: PROP_TYPES[p.type]?.label, submenu: () => Object.entries(PROP_TYPES).map(([k, t]) => ({ label: t.label, icon: t.icon, checked: p.type === k, onClick: () => { convertProp(db, schema, p, k); rerender(); } })) });
  }
  items.push('-',
    { label: 'Sort ascending', icon: '↑', onClick: () => { v.sorts = [{ prop: p.id, dir: 'asc' }]; save(); } },
    { label: 'Sort descending', icon: '↓', onClick: () => { v.sorts = [{ prop: p.id, dir: 'desc' }]; save(); } },
    { label: 'Filter', icon: ICONS.filter, onClick: () => { v.filters = [...(v.filters || []), { prop: p.id, op: opsFor(p.type)[0][0], value: '' }]; save(); setTimeout(() => document.querySelector(`[data-db="${db.id}"] [data-act="filter"]`)?.click(), 50); } });
  if (!isTitle) {
    items.push({ label: 'Hide in this view', icon: '👁', onClick: () => { v.hidden = [...new Set([...(v.hidden || []), p.id])]; save(); } },
      { label: 'Move left', icon: '←', onClick: () => { const i = schema.props.indexOf(p); if (i > 0) { schema.props.splice(i, 1); schema.props.splice(i - 1, 0, p); save(); } } },
      { label: 'Move right', icon: '→', onClick: () => { const i = schema.props.indexOf(p); if (i < schema.props.length - 1) { schema.props.splice(i, 1); schema.props.splice(i + 1, 0, p); save(); } } },
      '-',
      { label: 'Delete property', icon: ICONS.trash, danger: true, onClick: async () => { if (await confirmDialog('Delete this property?', `"${p.name}" and its values in every row will be removed.`, { ok: 'Delete', danger: true })) { schema.props = schema.props.filter((x) => x.id !== p.id); for (const vw of schema.views) { vw.filters = (vw.filters || []).filter((f) => f.prop !== p.id); vw.sorts = (vw.sorts || []).filter((s) => s.prop !== p.id); } save(); } } });
  }
  menu(anchor, items);
}

function convertProp(db, schema, p, type) {
  const old = p.type;
  if (old === type) return;
  const rows = store.children(db.id);
  const toOptions = ['select', 'status', 'multi'].includes(type);
  const fromOptions = ['select', 'status', 'multi'].includes(old);
  if (toOptions && !fromOptions) {
    // Text values become options.
    const names = new Map();
    p.options = p.options || [];
    for (const r of rows) {
      const raw = r.props && r.props[p.id];
      if (raw == null || raw === '') continue;
      const parts = type === 'multi' ? String(raw).split(',').map((x) => x.trim()).filter(Boolean) : [String(raw).trim()];
      const ids = parts.map((n) => {
        if (!names.has(n)) { const o = { id: sid(), name: n.slice(0, 100), color: optionColor(p.options.length) }; p.options.push(o); names.set(n, o.id); }
        return names.get(n);
      });
      store.update(r.id, { props: { ...r.props, [p.id]: type === 'multi' ? ids : ids[0] } });
    }
  } else if (fromOptions && !toOptions) {
    for (const r of rows) {
      const v = r.props && r.props[p.id];
      if (v == null) continue;
      const text = Array.isArray(v) ? v.map((id) => optionName(p, id)).join(', ') : optionName(p, v);
      store.update(r.id, { props: { ...r.props, [p.id]: type === 'checkbox' ? !!text : type === 'number' ? (Number(text) || null) : text } });
    }
  } else if (fromOptions && toOptions && (old === 'multi') !== (type === 'multi')) {
    for (const r of rows) {
      const v = r.props && r.props[p.id];
      if (v == null) continue;
      store.update(r.id, { props: { ...r.props, [p.id]: type === 'multi' ? [v] : (Array.isArray(v) ? v[0] : v) } });
    }
  } else if (type === 'number') {
    for (const r of rows) { const v = r.props && r.props[p.id]; if (v != null && typeof v !== 'number') store.update(r.id, { props: { ...r.props, [p.id]: Number(String(v).replace(/[^0-9.-]/g, '')) || null } }); }
  } else if (type === 'checkbox') {
    for (const r of rows) { const v = r.props && r.props[p.id]; if (v != null && typeof v !== 'boolean') store.update(r.id, { props: { ...r.props, [p.id]: !!v && v !== 'false' && v !== '0' } }); }
  } else if (old === 'checkbox' || old === 'number') {
    for (const r of rows) { const v = r.props && r.props[p.id]; if (v != null) store.update(r.id, { props: { ...r.props, [p.id]: String(v) } }); }
  }
  p.type = type;
  if (type === 'status' && !(p.options || []).length) p.options = [{ id: sid(), name: 'Not started', color: 'gray' }, { id: sid(), name: 'In progress', color: 'blue' }, { id: sid(), name: 'Done', color: 'green' }];
  saveSchema(db, schema);
}

function addProp(anchor, db, view, rerender) {
  menu(anchor, [{ heading: 'New property' }, ...Object.entries(PROP_TYPES).map(([k, t]) => ({
    label: t.label, icon: t.icon,
    onClick: () => {
      const schema = schemaOf(store.get(db.id));
      const p = { id: sid(), name: t.label, type: k };
      if (['select', 'multi'].includes(k)) p.options = [];
      if (k === 'status') p.options = [{ id: sid(), name: 'Not started', color: 'gray' }, { id: sid(), name: 'In progress', color: 'blue' }, { id: sid(), name: 'Done', color: 'green' }];
      schema.props.push(p);
      const v = schema.views.find((x) => x.id === view.id);
      if (v) v.hidden = (v.hidden || []).filter((x) => x !== p.id);
      saveSchema(db, schema);
      rerender();
      setTimeout(async () => { const name = await promptDialog('Name the property', { value: t.label }); if (name && name.trim()) { const s2 = schemaOf(store.get(db.id)); const p2 = s2.props.find((x) => x.id === p.id); if (p2) { p2.name = name.trim().slice(0, 100); saveSchema(db, s2); rerender(); } } }, 30);
    },
  }))]);
}

// ---------- New rows ----------
async function newRow(db, view, extra = {}, { open = false, templateId = null } = {}) {
  const schema = schemaOf(db);
  const rows = store.children(db.id);
  const props = { ...defaultsFor(view, schema.props), ...(extra.props || {}) };
  let content;
  let title = extra.title || '';
  let icon = null;
  if (templateId) {
    const t = store.get(templateId);
    try { content = (await store.content(templateId)).content; } catch { content = []; }
    title = title || t.title || '';
    icon = t.icon;
    Object.assign(props, t.props || {}, extra.props || {});
  }
  const row = store.create({ parent_id: db.id, title, icon, props, content, pos: posBetween(rows.length ? rows[rows.length - 1].pos : '', '') });
  if (open && opts.openPage) opts.openPage(row.id);
  return row;
}

let opts = { openPage: null };
export function configure(o) { opts = { ...opts, ...o }; }

// ---------- The view ----------
export function mountDatabase(el, dbId, { inline = false } = {}) {
  let viewId = null;
  let search = '';
  let month = null;
  el.classList.add('db');
  el.dataset.db = dbId;

  const db = () => store.get(dbId);

  function render() {
    const d = db();
    if (!d) { el.innerHTML = '<div class="db-missing muted">This database was deleted.</div>'; return; }
    if (d.trashed_at) { el.innerHTML = `<div class="db-missing muted">This database is in the trash.</div>`; return; }
    const schema = schemaOf(d);
    const remembered = localStorage.getItem(`dogear:view:${dbId}`);
    const view = schema.views.find((v) => v.id === viewId) || schema.views.find((v) => v.id === remembered) || schema.views[0];
    viewId = view.id;
    const rows = rowsFor(d, view, { search });
    const templates = store.children(dbId).filter((r) => r.template);
    const activeFilters = (view.filters || []).filter((f) => f.prop).length;
    const activeSorts = (view.sorts || []).filter((s) => s.prop).length;
    const keepFocus = document.activeElement && el.contains(document.activeElement) && document.activeElement.matches('.db-search input') ? document.activeElement.selectionStart : null;
    el.innerHTML = `
      ${inline ? `<div class="db-inline-title"><a href="#/p/${d.id}" class="db-title-link">${esc(d.icon || '▤')} <span>${esc(d.title || 'Untitled database')}</span></a></div>` : ''}
      <div class="db-bar">
        <div class="db-tabs" role="tablist">${schema.views.map((v) => `<button type="button" role="tab" class="db-tab${v.id === view.id ? ' active' : ''}" aria-selected="${v.id === view.id}" data-view="${v.id}">${VIEW_TYPES[v.type]?.icon || ''}<span>${esc(v.name)}</span></button>`).join('')}
          <button type="button" class="icon-btn small" data-act="addview" aria-label="Add a view" title="Add a view">${ICONS.plus}</button></div>
        <div class="db-tools">
          <label class="db-search">${ICONS.search}<input type="search" placeholder="Search" aria-label="Search this database" value="${esc(search)}"></label>
          <button type="button" class="btn small${activeFilters ? ' on' : ''}" data-act="filter">${ICONS.filter}<span>Filter${activeFilters ? ` ${activeFilters}` : ''}</span></button>
          <button type="button" class="btn small${activeSorts ? ' on' : ''}" data-act="sort">${ICONS.sort}<span>Sort${activeSorts ? ` ${activeSorts}` : ''}</span></button>
          <button type="button" class="icon-btn small" data-act="viewmenu" aria-label="View options" title="View options">${ICONS.dots}</button>
          <span class="db-new"><button type="button" class="btn small primary" data-act="new">New</button><button type="button" class="btn small primary db-new-more" data-act="newmenu" aria-label="New from a template">▾</button></span>
        </div>
      </div>
      <div class="db-body db-view-${view.type}"></div>
      <div class="db-foot muted">${rows.length} ${rows.length === 1 ? 'row' : 'rows'}${templates.length ? ` · ${templates.length} ${templates.length === 1 ? 'template' : 'templates'}` : ''}</div>`;
    const body = el.querySelector('.db-body');
    const visible = schema.props.filter((p) => !(view.hidden || []).includes(p.id));
    ({ table: renderTable, board: renderBoard, list: renderList, calendar: renderCalendar, gallery: renderGallery }[view.type] || renderTable)(body, d, schema, view, rows, visible);
    if (keepFocus != null) { const i = el.querySelector('.db-search input'); i.focus(); i.setSelectionRange(keepFocus, keepFocus); }
  }

  // Table
  function renderTable(body, d, schema, view, rows, visible) {
    const cols = [{ id: 'title', name: 'Name', type: 'title' }, ...visible];
    body.innerHTML = `<div class="db-scroll"><table class="db-table"><thead><tr>${cols.map((p) => `<th data-prop="${p.id}" style="${view.widths && view.widths[p.id] ? `width:${view.widths[p.id]}px` : ''}"><button type="button" class="db-th">${p.id === 'title' ? '' : `<span class="db-th-icon">${PROP_TYPES[p.type]?.icon || ''}</span>`}${esc(p.name)}</button><span class="db-resize" data-resize="${p.id}"></span></th>`).join('')}<th class="db-th-add"><button type="button" class="icon-btn small" data-act="addprop" aria-label="Add a property" title="Add a property">${ICONS.plus}</button></th></tr></thead>
      <tbody>${rows.map((r) => `<tr data-row="${r.id}">${cols.map((p) => p.id === 'title'
        ? `<td class="db-cell db-titlecell" data-prop="title"><span class="db-rowicon">${esc(r.icon || '')}</span><span class="db-titletext" tabindex="0">${esc(r.title || '')}</span><button type="button" class="db-open" data-open="${r.id}">${ICONS.open}<span>Open</span></button></td>`
        : `<td class="db-cell db-t-${p.type}" data-prop="${p.id}" tabindex="0">${cellHtml(r, p)}</td>`).join('')}<td></td></tr>`).join('')}</tbody></table></div>
      <button type="button" class="db-addrow" data-act="new">${ICONS.plus} New</button>`;
    // Column widths: drag the edge of a header.
    body.querySelectorAll('.db-resize').forEach((handle) => handle.addEventListener('pointerdown', (e) => {
      e.preventDefault();
      const th = handle.parentElement;
      const startX = e.clientX; const startW = th.offsetWidth;
      handle.setPointerCapture(e.pointerId);
      const move = (ev) => { th.style.width = `${Math.max(80, startW + ev.clientX - startX)}px`; };
      const up = () => {
        handle.removeEventListener('pointermove', move); handle.removeEventListener('pointerup', up);
        const s = schemaOf(store.get(d.id)); const v = s.views.find((x) => x.id === view.id);
        v.widths = { ...(v.widths || {}), [handle.dataset.resize]: th.offsetWidth };
        saveSchema(d, s);
      };
      handle.addEventListener('pointermove', move); handle.addEventListener('pointerup', up);
    }));
  }

  // Board, grouped by a select or status property
  function renderBoard(body, d, schema, view, rows, visible) {
    const groupProp = schema.props.find((p) => p.id === view.group && ['select', 'status'].includes(p.type)) || schema.props.find((p) => ['status', 'select'].includes(p.type));
    if (!groupProp) { body.innerHTML = `<div class="db-empty">A board groups rows by a Select or Status property. <button type="button" class="btn small" data-act="addprop">Add one</button></div>`; return; }
    const cols = [...(groupProp.options || []), { id: '', name: `No ${groupProp.name}`, color: 'gray' }];
    const cardProps = visible.filter((p) => p.id !== groupProp.id);
    body.innerHTML = `<div class="db-board" data-group="${groupProp.id}">${cols.map((o) => {
      const items = rows.filter((r) => (valueOf(r, groupProp) || '') === o.id);
      if (!o.id && !items.length) return '';
      return `<section class="db-col" data-opt="${o.id}"><header><span class="chip" data-c="${esc(o.color)}">${esc(o.name)}</span><span class="muted">${items.length}</span></header>
        <div class="db-cards">${items.map((r) => card(r, cardProps)).join('')}</div>
        <button type="button" class="db-addcard" data-new-opt="${o.id}">${ICONS.plus} New</button></section>`;
    }).join('')}</div>`;
    dragCards(body, d, groupProp, 'opt');
  }

  function card(r, props) {
    const vals = props.map((p) => { const v = cellHtml(r, p); return v ? `<div class="db-cardval">${v}</div>` : ''; }).join('');
    return `<article class="db-card" data-row="${r.id}" tabindex="0"><div class="db-cardtitle">${r.icon ? `${esc(r.icon)} ` : ''}${esc(r.title || 'Untitled')}</div>${vals}</article>`;
  }

  // Drag a card to another column (board) or day (calendar); the pointer works for touch too.
  function dragCards(body, d, prop, attr) {
    body.querySelectorAll('.db-card').forEach((c) => c.addEventListener('pointerdown', (e) => {
      if (e.button > 0 || e.target.closest('a, button')) return;
      const start = { x: e.clientX, y: e.clientY };
      let ghost = null;
      const id = c.dataset.row;
      const move = (ev) => {
        if (!ghost && Math.hypot(ev.clientX - start.x, ev.clientY - start.y) > 6) {
          ghost = c.cloneNode(true); ghost.classList.add('db-ghost'); document.body.append(ghost); c.classList.add('dragging');
          c.setPointerCapture(ev.pointerId);
        }
        if (!ghost) return;
        ghost.style.transform = `translate(${ev.clientX - 20}px, ${ev.clientY - 14}px)`;
        body.querySelectorAll('.drop').forEach((x) => x.classList.remove('drop'));
        const under = document.elementFromPoint(ev.clientX, ev.clientY);
        const target = under && under.closest(`[data-${attr}]`);
        if (target) target.classList.add('drop');
      };
      const up = (ev) => {
        c.removeEventListener('pointermove', move); c.removeEventListener('pointerup', up); c.removeEventListener('pointercancel', up);
        if (!ghost) return;
        ghost.remove(); c.classList.remove('dragging');
        body.querySelectorAll('.drop').forEach((x) => x.classList.remove('drop'));
        c.dataset.dragged = '1';
        setTimeout(() => delete c.dataset.dragged, 0);
        const under = document.elementFromPoint(ev.clientX, ev.clientY);
        const target = under && under.closest(`[data-${attr}]`);
        if (!target) return;
        const row = store.get(id);
        const value = target.dataset[attr];
        // Place it above the card it was dropped on (or at the end of the column).
        const overCard = under.closest('.db-card');
        const siblings = [...target.querySelectorAll('.db-card')].map((x) => store.get(x.dataset.row)).filter((x) => x && x.id !== id);
        let pos = row.pos;
        if (overCard && overCard.dataset.row !== id) {
          const i = siblings.findIndex((x) => x.id === overCard.dataset.row);
          pos = posBetween(i > 0 ? siblings[i - 1].pos : '', siblings[i].pos);
        } else if (siblings.length && attr === 'opt') pos = posBetween(siblings[siblings.length - 1].pos, '');
        const props = { ...(row.props || {}) };
        if (value) props[prop.id] = value; else delete props[prop.id];
        store.update(id, { props, pos });
      };
      c.addEventListener('pointermove', move); c.addEventListener('pointerup', up); c.addEventListener('pointercancel', up);
    }));
  }

  function renderList(body, d, schema, view, rows, visible) {
    body.innerHTML = `<ul class="db-list">${rows.map((r) => `<li class="db-listrow" data-row="${r.id}" tabindex="0"><span class="db-listtitle">${esc(r.icon || '📄')} ${esc(r.title || 'Untitled')}</span><span class="db-listvals">${visible.map((p) => cellHtml(r, p)).filter(Boolean).map((v) => `<span>${v}</span>`).join('')}</span></li>`).join('') || '<li class="db-empty">No rows</li>'}</ul>
      <button type="button" class="db-addrow" data-act="new">${ICONS.plus} New</button>`;
  }

  function renderGallery(body, d, schema, view, rows, visible) {
    body.innerHTML = `<div class="db-gallery">${rows.map((r) => `<article class="db-card db-gcard" data-row="${r.id}" tabindex="0"><div class="db-gicon">${esc(r.icon || '📄')}</div>${card(r, visible).replace(/^<article[^>]*>|<\/article>$/g, '')}</article>`).join('')}
      <button type="button" class="db-gnew" data-act="new">${ICONS.plus} New</button></div>`;
  }

  function renderCalendar(body, d, schema, view, rows) {
    const dateProp = schema.props.find((p) => p.id === view.date && p.type === 'date') || schema.props.find((p) => p.type === 'date');
    if (!dateProp) { body.innerHTML = `<div class="db-empty">A calendar needs a Date property. <button type="button" class="btn small" data-act="addprop">Add one</button></div>`; return; }
    const now = new Date();
    const m = month || { y: now.getFullYear(), m: now.getMonth() };
    month = m;
    const first = new Date(m.y, m.m, 1);
    const startDay = (first.getDay() + 6) % 7; // weeks start on Monday
    const days = new Date(m.y, m.m + 1, 0).getDate();
    const cells = [];
    for (let i = 0; i < Math.ceil((startDay + days) / 7) * 7; i++) {
      const dt = new Date(m.y, m.m, i - startDay + 1);
      const key = `${dt.getFullYear()}-${String(dt.getMonth() + 1).padStart(2, '0')}-${String(dt.getDate()).padStart(2, '0')}`;
      cells.push({ key, day: dt.getDate(), other: dt.getMonth() !== m.m });
    }
    const byDay = new Map();
    for (const r of rows) { const v = valueOf(r, dateProp); if (v) { const k = String(v).slice(0, 10); if (!byDay.has(k)) byDay.set(k, []); byDay.get(k).push(r); } }
    const undated = rows.filter((r) => !valueOf(r, dateProp));
    const today = todayStr();
    body.innerHTML = `<div class="db-calbar"><strong>${first.toLocaleDateString(undefined, { month: 'long', year: 'numeric' })}</strong>
      <span><button type="button" class="icon-btn small" data-cal="-1" aria-label="Previous month">${ICONS.back}</button><button type="button" class="btn small" data-cal="0">Today</button><button type="button" class="icon-btn small" data-cal="1" aria-label="Next month"><span style="display:inline-block;transform:scaleX(-1)">${ICONS.back}</span></button></span></div>
      <div class="db-cal">${['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'].map((x) => `<div class="db-calhead">${x}</div>`).join('')}
      ${cells.map((c) => `<div class="db-day${c.other ? ' other' : ''}${c.key === today ? ' today' : ''}" data-day="${c.key}"><div class="db-daynum"><span>${c.day}</span><button type="button" class="db-dayadd" data-new-day="${c.key}" aria-label="New on ${c.key}">${ICONS.plus}</button></div>${(byDay.get(c.key) || []).map((r) => `<article class="db-card db-calcard" data-row="${r.id}" tabindex="0">${esc(r.icon || '')} ${esc(r.title || 'Untitled')}</article>`).join('')}</div>`).join('')}</div>
      ${undated.length ? `<details class="db-undated"><summary>${undated.length} without a date</summary>${undated.map((r) => `<article class="db-card db-calcard" data-row="${r.id}" tabindex="0">${esc(r.title || 'Untitled')}</article>`).join('')}</details>` : ''}`;
    dragCards(body, d, dateProp, 'day');
  }

  // ---------- Events ----------
  el.addEventListener('click', async (e) => {
    const d = db();
    if (!d) return;
    const schema = schemaOf(d);
    const view = schema.views.find((v) => v.id === viewId) || schema.views[0];
    const t = e.target;
    const tab = t.closest('[data-view]');
    if (tab) {
      if (tab.dataset.view === viewId && tab.classList.contains('active')) { viewMenu(tab, d, view); return; }
      viewId = tab.dataset.view; localStorage.setItem(`dogear:view:${dbId}`, viewId); render(); return;
    }
    const act = t.closest('[data-act]')?.dataset.act;
    if (act === 'new') { const r = await newRow(d, view); render(); focusTitle(r.id); return; }
    if (act === 'newmenu') {
      const templates = store.children(dbId).filter((r) => r.template);
      menu(t.closest('button'), [
        { heading: 'New row' },
        { label: 'Empty row', icon: ICONS.page, onClick: async () => { const r = await newRow(d, view); render(); focusTitle(r.id); } },
        ...templates.map((tp) => ({ label: tp.title || 'Untitled template', icon: esc(tp.icon || '📋'), onClick: () => newRow(d, view, {}, { templateId: tp.id, open: true }) })),
        '-',
        { label: 'New template', icon: ICONS.template, hint: 'Rows made from it get its content', onClick: () => { const r = store.create({ parent_id: dbId, title: 'New template', template: true, pos: 'zz' }); opts.openPage && opts.openPage(r.id); } },
        ...(templates.length ? [{ label: 'Edit templates', icon: '✎', submenu: () => templates.map((tp) => ({ label: tp.title || 'Untitled', onClick: () => opts.openPage && opts.openPage(tp.id) })) }] : []),
      ]);
      return;
    }
    if (act === 'addview') { addView(t.closest('button'), d); return; }
    if (act === 'viewmenu') { viewMenu(t.closest('button'), d, view); return; }
    if (act === 'filter') { filterPanel(t.closest('button'), d, view); return; }
    if (act === 'sort') { sortPanel(t.closest('button'), d, view); return; }
    if (act === 'addprop') { addProp(t.closest('button'), d, view, render); return; }
    const th = t.closest('th[data-prop]');
    if (th && !t.closest('.db-resize')) { propMenu(th, d, th.dataset.prop, view, render); return; }
    const open = t.closest('[data-open]');
    if (open) { opts.openPage && opts.openPage(open.dataset.open); return; }
    const cal = t.closest('[data-cal]');
    if (cal) {
      const k = Number(cal.dataset.cal);
      const now = new Date();
      if (!k) month = { y: now.getFullYear(), m: now.getMonth() };
      else { const dt = new Date(month.y, month.m + k, 1); month = { y: dt.getFullYear(), m: dt.getMonth() }; }
      render();
      return;
    }
    const nd = t.closest('[data-new-day]');
    if (nd) {
      const dateProp = schema.props.find((p) => p.id === view.date && p.type === 'date') || schema.props.find((p) => p.type === 'date');
      const r = await newRow(d, view, { props: { [dateProp.id]: nd.dataset.newDay } });
      opts.openPage && opts.openPage(r.id, { focusTitle: true });
      return;
    }
    const no = t.closest('[data-new-opt]');
    if (no) {
      const groupProp = schema.props.find((p) => p.id === el.querySelector('.db-board[data-group]').dataset.group);
      const r = await newRow(d, view, { props: no.dataset.newOpt ? { [groupProp.id]: no.dataset.newOpt } : {} });
      render();
      focusTitle(r.id);
      return;
    }
    const cardEl = t.closest('.db-card, .db-listrow');
    if (cardEl && !t.closest('a') && !cardEl.dataset.dragged) { opts.openPage && opts.openPage(cardEl.dataset.row); return; }
    const cell = t.closest('td.db-cell');
    if (cell && !t.closest('a')) {
      const row = store.get(cell.closest('tr').dataset.row);
      if (cell.dataset.prop === 'title') { editTitle(cell, row); return; }
      const prop = schema.props.find((p) => p.id === cell.dataset.prop);
      if (prop) editValue(cell, row, prop, d);
    }
  });
  el.addEventListener('keydown', (e) => {
    const cell = e.target.closest('td.db-cell, .db-titletext');
    if (cell && e.key === 'Enter') { e.preventDefault(); (cell.closest('td') || cell).click(); }
    const c = e.target.closest('.db-card, .db-listrow');
    if (c && e.key === 'Enter') { e.preventDefault(); c.click(); }
  });
  el.addEventListener('input', (e) => {
    if (e.target.closest('.db-search')) { search = e.target.value; render(); }
  });

  function focusTitle(id) {
    const cell = el.querySelector(`tr[data-row="${id}"] td[data-prop="title"]`);
    if (cell) editTitle(cell, store.get(id));
    else { const cardEl = el.querySelector(`.db-card[data-row="${id}"]`); if (cardEl) inlineCardTitle(cardEl, store.get(id)); }
  }
  function editTitle(cell, row) {
    if (cell.querySelector('input')) return;
    const span = cell.querySelector('.db-titletext');
    const input = h(`<input class="db-titleinput" aria-label="Name" placeholder="Untitled">`);
    input.value = row.title || '';
    span.replaceWith(input);
    input.focus();
    let done = false;
    const save = (next) => {
      if (done) return; done = true;
      if (input.value !== (row.title || '')) store.update(row.id, { title: input.value.slice(0, 500) });
      render();
      if (next) { const d = db(); const schema = schemaOf(d); const view = schema.views.find((v) => v.id === viewId); newRow(d, view).then((r) => { render(); focusTitle(r.id); }); }
    };
    input.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); save(e.shiftKey ? false : !input.value ? false : e.metaKey || e.ctrlKey); } if (e.key === 'Escape') { input.value = row.title || ''; save(false); } });
    input.addEventListener('blur', () => save(false));
  }
  function inlineCardTitle(cardEl, row) {
    const t = cardEl.querySelector('.db-cardtitle');
    const input = h('<input class="db-titleinput" aria-label="Name" placeholder="Untitled">');
    t.replaceChildren(input);
    input.focus();
    let done = false;
    const save = () => { if (done) return; done = true; if (input.value) store.update(row.id, { title: input.value.slice(0, 500) }); render(); };
    input.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === 'Escape') { e.preventDefault(); save(); } });
    input.addEventListener('blur', save);
    input.addEventListener('pointerdown', (e) => e.stopPropagation());
  }

  function addView(anchor, d) {
    menu(anchor, [{ heading: 'Add a view' }, ...Object.entries(VIEW_TYPES).map(([k, v]) => ({
      label: v.label, icon: v.icon,
      onClick: () => {
        const schema = schemaOf(store.get(d.id));
        const nv = { id: sid(), name: v.label, type: k, filters: [], sorts: [], hidden: [] };
        if (k === 'board') { const g = schema.props.find((p) => ['status', 'select'].includes(p.type)); if (g) nv.group = g.id; }
        if (k === 'calendar') { const g = schema.props.find((p) => p.type === 'date'); if (g) nv.date = g.id; }
        schema.views.push(nv);
        saveSchema(d, schema);
        viewId = nv.id;
        localStorage.setItem(`dogear:view:${dbId}`, viewId);
        render();
      },
    }))]);
  }

  function viewMenu(anchor, d, view) {
    const schema = schemaOf(store.get(d.id));
    const v = schema.views.find((x) => x.id === view.id);
    const save = () => { saveSchema(d, schema); render(); };
    const items = [{ heading: v.name },
      { label: 'Rename view', icon: '✎', onClick: async () => { const n = await promptDialog('Rename view', { value: v.name }); if (n && n.trim()) { v.name = n.trim().slice(0, 60); save(); } } },
      { label: 'Layout', icon: VIEW_TYPES[v.type]?.icon, hint: VIEW_TYPES[v.type]?.label, submenu: () => Object.entries(VIEW_TYPES).map(([k, t]) => ({ label: t.label, icon: t.icon, checked: v.type === k, onClick: () => { v.type = k; save(); } })) }];
    if (v.type === 'board') items.push({ label: 'Group by', icon: '▥', submenu: () => schema.props.filter((p) => ['select', 'status'].includes(p.type)).map((p) => ({ label: p.name, checked: v.group === p.id, onClick: () => { v.group = p.id; save(); } })) });
    if (v.type === 'calendar') items.push({ label: 'Show by', icon: ICONS.calendar, submenu: () => schema.props.filter((p) => p.type === 'date').map((p) => ({ label: p.name, checked: v.date === p.id, onClick: () => { v.date = p.id; save(); } })) });
    items.push({ label: 'Properties shown', icon: '👁', submenu: () => schema.props.map((p) => ({ label: p.name, checked: !(v.hidden || []).includes(p.id), onClick: () => { const hid = new Set(v.hidden || []); if (hid.has(p.id)) hid.delete(p.id); else hid.add(p.id); v.hidden = [...hid]; save(); } })) },
      { label: 'Add a property', icon: ICONS.plus, onClick: () => addProp(anchor, d, view, render) },
      '-',
      { label: 'Duplicate view', icon: ICONS.copy, onClick: () => { const c = { ...JSON.parse(JSON.stringify(v)), id: sid(), name: `${v.name} copy` }; schema.views.push(c); viewId = c.id; save(); } },
      { label: 'Download as CSV', icon: ICONS.export, onClick: () => downloadCsv(d, v) },
      { label: 'Open as full page', icon: ICONS.open, onClick: () => opts.openPage && opts.openPage(d.id) });
    if (schema.views.length > 1) items.push('-', { label: 'Delete view', icon: ICONS.trash, danger: true, onClick: () => { schema.views = schema.views.filter((x) => x.id !== v.id); viewId = null; save(); } });
    menu(anchor, items);
  }

  function filterPanel(anchor, d, view) {
    const schema = schemaOf(store.get(d.id));
    const v = schema.views.find((x) => x.id === view.id);
    v.filters = v.filters || [];
    const all = [{ id: 'title', name: 'Name', type: 'text' }, ...schema.props];
    const el2 = h('<div class="db-panel"></div>');
    const draw = () => {
      el2.innerHTML = `<div class="db-panel-head"><strong>Filters</strong>${v.filters.length > 1 ? `<select data-match aria-label="Match"><option value="all"${v.match !== 'any' ? ' selected' : ''}>Match all</option><option value="any"${v.match === 'any' ? ' selected' : ''}>Match any</option></select>` : ''}</div>
        ${v.filters.map((f, i) => {
          const p = all.find((x) => x.id === f.prop) || all[0];
          const ops = opsFor(p.type);
          const needs = !['empty', 'not_empty', 'checked', 'unchecked', 'today', 'week', 'overdue'].includes(f.op);
          let valueInput = '';
          if (needs) {
            if (['select', 'status', 'multi'].includes(p.type)) valueInput = `<select data-i="${i}" data-k="value" aria-label="Value"><option value="">Choose…</option>${(p.options || []).map((o) => `<option value="${o.id}"${f.value === o.id ? ' selected' : ''}>${esc(o.name)}</option>`).join('')}</select>`;
            else valueInput = `<input data-i="${i}" data-k="value" type="${['date', 'created', 'edited'].includes(p.type) ? 'date' : p.type === 'number' ? 'number' : 'text'}" value="${esc(f.value ?? '')}" aria-label="Value" placeholder="Value">`;
          }
          return `<div class="db-frow"><select data-i="${i}" data-k="prop" aria-label="Property">${all.map((x) => `<option value="${x.id}"${x.id === p.id ? ' selected' : ''}>${esc(x.name)}</option>`).join('')}</select>
            <select data-i="${i}" data-k="op" aria-label="Condition">${ops.map(([k, l]) => `<option value="${k}"${k === f.op ? ' selected' : ''}>${l}</option>`).join('')}</select>${valueInput}
            <button type="button" class="icon-btn small" data-del="${i}" aria-label="Remove filter">${ICONS.close}</button></div>`;
        }).join('') || '<p class="muted small">No filters. Every row shows.</p>'}
        <button type="button" class="btn small" data-addf>${ICONS.plus} Add a filter</button>`;
    };
    const save = debounceSave(d, schema);
    el2.addEventListener('change', (e) => {
      const i = Number(e.target.dataset.i);
      if (e.target.dataset.match !== undefined) { v.match = e.target.value; save(); return; }
      const k = e.target.dataset.k;
      if (!k) return;
      v.filters[i][k] = e.target.value;
      if (k === 'prop') { const p = all.find((x) => x.id === e.target.value); v.filters[i].op = opsFor(p.type)[0][0]; v.filters[i].value = ''; }
      save(); draw();
    });
    el2.addEventListener('input', (e) => { if (e.target.dataset.k === 'value' && e.target.tagName === 'INPUT') { v.filters[Number(e.target.dataset.i)].value = e.target.value; save(); } });
    el2.addEventListener('click', (e) => {
      const del = e.target.closest('[data-del]');
      if (del) { v.filters.splice(Number(del.dataset.del), 1); save(); draw(); }
      if (e.target.closest('[data-addf]')) { v.filters.push({ prop: 'title', op: 'contains', value: '' }); save(); draw(); }
    });
    draw();
    popover(anchor, el2, { className: 'de-pop-panel', onClose: () => save.flush() });
  }

  function sortPanel(anchor, d, view) {
    const schema = schemaOf(store.get(d.id));
    const v = schema.views.find((x) => x.id === view.id);
    v.sorts = v.sorts || [];
    const all = [{ id: 'title', name: 'Name' }, ...schema.props];
    const el2 = h('<div class="db-panel"></div>');
    const draw = () => {
      el2.innerHTML = `<div class="db-panel-head"><strong>Sort</strong></div>${v.sorts.map((s, i) => `<div class="db-frow"><select data-i="${i}" data-k="prop" aria-label="Property">${all.map((x) => `<option value="${x.id}"${x.id === s.prop ? ' selected' : ''}>${esc(x.name)}</option>`).join('')}</select>
        <select data-i="${i}" data-k="dir" aria-label="Direction"><option value="asc"${s.dir !== 'desc' ? ' selected' : ''}>Ascending</option><option value="desc"${s.dir === 'desc' ? ' selected' : ''}>Descending</option></select>
        <button type="button" class="icon-btn small" data-del="${i}" aria-label="Remove sort">${ICONS.close}</button></div>`).join('') || '<p class="muted small">Your own order (drag cards on a board).</p>'}
        <button type="button" class="btn small" data-adds>${ICONS.plus} Add a sort</button>`;
    };
    const save = debounceSave(d, schema);
    el2.addEventListener('change', (e) => { const k = e.target.dataset.k; if (!k) return; v.sorts[Number(e.target.dataset.i)][k] = e.target.value; save(); });
    el2.addEventListener('click', (e) => {
      const del = e.target.closest('[data-del]');
      if (del) { v.sorts.splice(Number(del.dataset.del), 1); save(); draw(); }
      if (e.target.closest('[data-adds]')) { v.sorts.push({ prop: 'title', dir: 'asc' }); save(); draw(); }
    });
    draw();
    popover(anchor, el2, { className: 'de-pop-panel', onClose: () => save.flush() });
  }

  function debounceSave(d, schema) {
    let t = null;
    const fn = () => { clearTimeout(t); t = setTimeout(() => saveSchema(d, schema), 250); };
    fn.flush = () => { clearTimeout(t); saveSchema(d, schema); };
    return fn;
  }

  const onTree = (e) => {
    if (!el.isConnected) { store.removeEventListener('tree', onTree); return; }
    const changed = e.detail && e.detail.changed;
    if (changed && !changed.some((id) => id === dbId || (store.get(id) && store.get(id).parent_id === dbId))) {
      if (!(e.detail.gone && e.detail.gone.length)) return;
    }
    if (el.querySelector('.db-titleinput:focus')) return;
    render();
  };
  store.addEventListener('tree', onTree);
  render();
  return { render, destroy() { store.removeEventListener('tree', onTree); } };
}

export function downloadCsv(d, view) {
  const schema = schemaOf(d);
  const rows = rowsFor(d, view || schema.views[0]);
  const props = schema.props;
  const out = [['Name', ...props.map((p) => p.name)], ...rows.map((r) => [r.title || '', ...props.map((p) => textOf(r, p))])];
  const blob = new Blob([toCsv(out)], { type: 'text/csv' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = `${(d.title || 'database').replace(/[\\/:*?"<>|]/g, '_')}.csv`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}

// Properties shown at the top of a row page.
export function renderRowProps(el, row) {
  const d = store.get(row.parent_id);
  if (!d || d.kind !== 'db') { el.hidden = true; return; }
  const schema = schemaOf(d);
  el.hidden = false;
  el.innerHTML = `${schema.props.map((p) => `<div class="rp-row"><button type="button" class="rp-name" data-prop="${p.id}"><span>${PROP_TYPES[p.type]?.icon || ''}</span>${esc(p.name)}</button><div class="rp-val db-t-${p.type}" data-val="${p.id}" tabindex="0">${cellHtml(row, p) || '<span class="muted">Empty</span>'}</div></div>`).join('')}
    <button type="button" class="rp-add" data-act="addprop">${ICONS.plus} Add a property</button>`;
  el.onclick = (e) => {
    const cur = store.get(row.id);
    const v = e.target.closest('[data-val]');
    if (v && !e.target.closest('a')) { const p = schema.props.find((x) => x.id === v.dataset.val); editValue(v, cur, p, d); return; }
    const n = e.target.closest('.rp-name');
    if (n) { propMenu(n, d, n.dataset.prop, schemaOf(d).views[0], () => renderRowProps(el, store.get(row.id))); return; }
    if (e.target.closest('[data-act="addprop"]')) addProp(e.target.closest('button'), d, schemaOf(d).views[0], () => renderRowProps(el, store.get(row.id)));
  };
  el.onkeydown = (e) => { if (e.key === 'Enter' && e.target.matches('[data-val]')) { e.preventDefault(); e.target.click(); } };
}

export { emojiPicker };
