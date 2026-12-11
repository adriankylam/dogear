// Import (Markdown, CSV, zip, Dogear backup) and export (Markdown files, CSVs, files and a
// full JSON backup in one zip). The zip code is small and has no dependencies.
import { store, api, newId, posBetween } from './store.js';
import { mdToBlocks, blocksToMd, parseCsv, toCsv } from './md.js';
import { schemaOf, textOf } from './dbview.js';

// ---------- CRC-32 and a store-only zip writer ----------
const CRC = (() => { const t = new Uint32Array(256); for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; t[n] = c >>> 0; } return t; })();
function crc32(buf) { let c = 0xffffffff; for (let i = 0; i < buf.length; i++) c = CRC[(c ^ buf[i]) & 0xff] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; }

export function zip(files) {
  const enc = new TextEncoder();
  const parts = [];
  const central = [];
  let offset = 0;
  const d = new Date();
  const time = (d.getHours() << 11) | (d.getMinutes() << 5) | (d.getSeconds() >> 1);
  const date = ((d.getFullYear() - 1980) << 9) | ((d.getMonth() + 1) << 5) | d.getDate();
  for (const f of files) {
    const name = enc.encode(f.name);
    const data = typeof f.data === 'string' ? enc.encode(f.data) : new Uint8Array(f.data);
    const crc = crc32(data);
    const head = new DataView(new ArrayBuffer(30));
    head.setUint32(0, 0x04034b50, true); head.setUint16(4, 20, true); head.setUint16(6, 0x0800, true);
    head.setUint16(10, time, true); head.setUint16(12, date, true);
    head.setUint32(14, crc, true); head.setUint32(18, data.length, true); head.setUint32(22, data.length, true);
    head.setUint16(26, name.length, true);
    parts.push(new Uint8Array(head.buffer), name, data);
    const c = new DataView(new ArrayBuffer(46));
    c.setUint32(0, 0x02014b50, true); c.setUint16(4, 20, true); c.setUint16(6, 20, true); c.setUint16(8, 0x0800, true);
    c.setUint16(12, time, true); c.setUint16(14, date, true);
    c.setUint32(16, crc, true); c.setUint32(20, data.length, true); c.setUint32(24, data.length, true);
    c.setUint16(28, name.length, true); c.setUint32(42, offset, true);
    central.push(new Uint8Array(c.buffer), name);
    offset += 30 + name.length + data.length;
  }
  const size = central.reduce((n, p) => n + p.length, 0);
  const end = new DataView(new ArrayBuffer(22));
  end.setUint32(0, 0x06054b50, true); end.setUint16(8, files.length, true); end.setUint16(10, files.length, true);
  end.setUint32(12, size, true); end.setUint32(16, offset, true);
  return new Blob([...parts, ...central, new Uint8Array(end.buffer)], { type: 'application/zip' });
}

// Reads a zip (stored or deflated entries) with the browser's own DecompressionStream.
export async function unzip(blob) {
  const buf = new Uint8Array(await blob.arrayBuffer());
  const dv = new DataView(buf.buffer);
  let eocd = -1;
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 65557); i--) if (dv.getUint32(i, true) === 0x06054b50) { eocd = i; break; }
  if (eocd < 0) throw new Error('Not a zip file');
  const count = dv.getUint16(eocd + 10, true);
  let p = dv.getUint32(eocd + 16, true);
  const out = [];
  const dec = new TextDecoder();
  for (let n = 0; n < count && n < 5000; n++) {
    if (dv.getUint32(p, true) !== 0x02014b50) break;
    const method = dv.getUint16(p + 10, true);
    const csize = dv.getUint32(p + 20, true);
    const nameLen = dv.getUint16(p + 28, true);
    const extraLen = dv.getUint16(p + 30, true);
    const commentLen = dv.getUint16(p + 32, true);
    const local = dv.getUint32(p + 42, true);
    const name = dec.decode(buf.subarray(p + 46, p + 46 + nameLen));
    p += 46 + nameLen + extraLen + commentLen;
    if (name.endsWith('/')) continue;
    const start = local + 30 + dv.getUint16(local + 26, true) + dv.getUint16(local + 28, true);
    const raw = buf.subarray(start, start + csize);
    out.push({
      name,
      async bytes() {
        if (method === 0) return raw;
        if (method !== 8) throw new Error(`${name}: unsupported compression`);
        const s = new Blob([raw]).stream().pipeThrough(new DecompressionStream('deflate-raw'));
        return new Uint8Array(await new Response(s).arrayBuffer());
      },
    });
  }
  return out;
}

// ---------- Export ----------
const safe = (s) => (s || 'Untitled').replace(/[\\/:*?"<>|\u0000-\u001f]/g, '_').replace(/\s+/g, ' ').trim().slice(0, 80) || 'Untitled';

function download(blob, name) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = name;
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 5000);
}

export async function exportPageMd(p, { lookup, fileUrl }) {
  const { content } = await store.content(p.id);
  const md = `# ${p.title || 'Untitled'}\n\n${blocksToMd(content, { lookup, fileUrl: (k) => location.origin + fileUrl(k) })}`;
  download(new Blob([md], { type: 'text/markdown' }), `${safe(p.title)}.md`);
}

export async function exportAll({ lookup, files = true, onProgress = () => {} }) {
  onProgress('Collecting your pages…');
  const data = await api('GET', '/api/v1/export');
  const byId = new Map(data.pages.map((p) => [p.id, p]));
  const look = (id) => byId.get(id) || lookup(id);
  const paths = new Map();
  const used = new Set();
  const pathOf = (p) => {
    if (paths.has(p.id)) return paths.get(p.id);
    const parent = p.parent_id && byId.get(p.parent_id);
    let base = `${parent ? `${pathOf(parent)}/` : ''}${safe(p.title)}`;
    let name = base; let i = 2;
    while (used.has(name.toLowerCase())) name = `${base} (${i++})`;
    used.add(name.toLowerCase());
    paths.set(p.id, name);
    return name;
  };
  const out = [];
  const fileKeys = new Map();
  for (const p of data.pages) {
    if (p.trashed_at) continue;
    for (const b of p.content || []) if (b.file) fileKeys.set(b.file, b.name || b.file);
    const path = pathOf(p);
    const parent = p.parent_id && byId.get(p.parent_id);
    if (parent && parent.kind === 'db') continue; // rows are in the database's CSV and folder
    if (p.kind === 'db') {
      const schema = schemaOf(p);
      const rows = data.pages.filter((r) => r.parent_id === p.id && !r.trashed_at);
      out.push({ name: `Dogear/${path}.csv`, data: toCsv([['Name', ...schema.props.map((x) => x.name)], ...rows.map((r) => [r.title || '', ...schema.props.map((x) => textOf(r, x))])]) });
      for (const r of rows) if ((r.content || []).length) out.push({ name: `Dogear/${path}/${safe(r.title)}.md`, data: `# ${r.title || 'Untitled'}\n\n${blocksToMd(r.content, { lookup: look, fileUrl: (k, b) => `files/${k}-${safe(b && b.name)}` })}` });
      continue;
    }
    out.push({ name: `Dogear/${path}.md`, data: `# ${p.title || 'Untitled'}\n\n${blocksToMd(p.content || [], { lookup: look, fileUrl: (k, b) => `files/${k}-${safe(b && b.name)}` })}` });
  }
  if (files && fileKeys.size) {
    let n = 0;
    for (const [key, name] of fileKeys) {
      n++;
      onProgress(`Downloading files ${n} of ${fileKeys.size}…`);
      try {
        const res = await fetch(`/api/v1/files/${encodeURIComponent(key)}`, { credentials: 'same-origin' });
        if (res.ok) out.push({ name: `Dogear/files/${key}-${safe(name)}`, data: await res.arrayBuffer() });
      } catch { /* skip a file that fails */ }
    }
  }
  out.push({ name: 'Dogear/dogear-backup.json', data: JSON.stringify(data) });
  onProgress('Making the zip…');
  download(zip(out), `Dogear export ${new Date().toISOString().slice(0, 10)}.zip`);
}

// ---------- Import ----------
// Turns files into pages under a new "Imported" page. Folders in a zip become nested pages;
// a .md and a folder with the same name become one page with pages inside.
export async function importFiles(fileList, { newPage, findByTitle }) {
  const entries = [];
  for (const f of fileList) {
    if (/\.zip$/i.test(f.name)) { for (const e of await unzip(f)) entries.push(e); }
    else entries.push({ name: f.name, bytes: async () => new Uint8Array(await f.arrayBuffer()) });
  }
  const dec = new TextDecoder();
  // A Dogear backup restores as it was (new ids, so it never clashes with what's here).
  const backup = entries.find((e) => /dogear-backup\.json$/i.test(e.name));
  if (backup) return restoreBackup(JSON.parse(dec.decode(await backup.bytes())));
  const usable = entries.filter((e) => /\.(md|markdown|txt|csv)$/i.test(e.name) && !/(^|\/)(__MACOSX|\.)/.test(e.name));
  if (!usable.length) throw new Error('No Markdown or CSV files found');
  if (usable.length > 2000) throw new Error('Too many files at once (2,000 at most)');
  const root = newPage({ title: `Imported ${new Date().toLocaleDateString()}`, icon: '📥', open: false });
  const folders = new Map([['', root.id]]);
  const list = [];
  const clean = (s) => s.replace(/\.(md|markdown|txt|csv)$/i, '').replace(/\s+[0-9a-f]{32}$/i, '').trim(); // exported files often end in an id
  const folderPage = (dir) => {
    if (folders.has(dir)) return folders.get(dir);
    const parts = dir.split('/');
    const parent = folderPage(parts.slice(0, -1).join('/'));
    const own = list.find((x) => x._dir === parts.slice(0, -1).join('/') && x.title === clean(parts[parts.length - 1]) && x.kind !== 'db');
    if (own) { folders.set(dir, own.id); return own.id; }
    const id = newId();
    list.push({ id, parent_id: parent, title: clean(parts[parts.length - 1]), kind: 'page', content: [], pos: `m${list.length}`, _dir: parts.slice(0, -1).join('/') });
    folders.set(dir, id);
    return id;
  };
  // Shorter paths first, so a page exists before the folder of the same name needs it.
  usable.sort((a, b) => a.name.split('/').length - b.name.split('/').length || a.name.localeCompare(b.name));
  const prefix = commonPrefix(usable.map((e) => e.name));
  for (const e of usable) {
    const rel = e.name.slice(prefix.length);
    const dir = rel.split('/').slice(0, -1).join('/');
    const base = rel.split('/').pop();
    const text = dec.decode(await e.bytes());
    const parent = folderPage(dir);
    const id = newId();
    const pos = posBetween('', '') + String(list.length).padStart(4, '0');
    if (/\.csv$/i.test(base)) {
      const rows = parseCsv(text);
      if (!rows.length) continue;
      const [head, ...body] = rows;
      const props = head.slice(1).map((name) => ({ id: newId().slice(0, 8), name: name.slice(0, 100) || 'Column', type: 'text' }));
      list.push({ id, parent_id: parent, kind: 'db', title: clean(base), pos, schema: { props, views: [{ id: newId().slice(0, 8), name: 'Table', type: 'table', filters: [], sorts: [], hidden: [] }] }, _dir: dir });
      body.slice(0, 5000).forEach((r, i) => list.push({ id: newId(), parent_id: id, title: (r[0] || '').slice(0, 500), pos: `m${String(i).padStart(5, '0')}`, props: Object.fromEntries(props.map((p, j) => [p.id, r[j + 1] || '']).filter(([, v]) => v)) }));
      folders.set(dir ? `${dir}/${clean(base)}` : clean(base), id);
      continue;
    }
    let title = clean(base);
    let md = text;
    const h1 = /^\s*#\s+(.+)\n/.exec(md);
    if (h1) { title = h1[1].trim(); md = md.slice(h1[0].length); }
    // A row page inside an imported database folder: Notion-style "Key: value" lines are left as text.
    list.push({ id, parent_id: parent, kind: 'page', title: title.slice(0, 500), pos, content: mdToBlocks(md, { findPage: findByTitle }), _dir: dir });
    folders.set(dir ? `${dir}/${clean(base)}` : clean(base), id);
  }
  // Links like [[Title]] to pages in this import.
  const byTitle = new Map(list.map((p) => [p.title.toLowerCase(), p.id]));
  for (const p of list) {
    if (!p.content) continue;
    const text = JSON.stringify(p.content);
    if (!text.includes('[[')) continue;
    p.content = JSON.parse(text.replace(/\[\[([^\]]+)\]\]/g, (m, t) => { const pid = byTitle.get(t.toLowerCase()); return pid ? `<a data-page=\\"${pid}\\">${t}</a>` : m; }));
  }
  store.createMany(list.map(({ _dir, ...p }) => p));
  return { pages: list.length, root: root.id };
}

function commonPrefix(names) {
  if (names.length < 2) return names[0] ? names[0].split('/').slice(0, -1).join('/') + (names[0].includes('/') ? '/' : '') : '';
  const split = names.map((n) => n.split('/').slice(0, -1));
  const out = [];
  for (let i = 0; ; i++) {
    const seg = split[0][i];
    if (seg === undefined || !split.every((s) => s[i] === seg)) break;
    out.push(seg);
  }
  return out.length ? `${out.join('/')}/` : '';
}

function restoreBackup(data) {
  if (!data || !Array.isArray(data.pages)) throw new Error('That is not a Dogear backup');
  const map = new Map(data.pages.map((p) => [p.id, newId()]));
  const live = data.pages.filter((p) => !p.trashed_at);
  const list = live.map((p) => {
    let text = JSON.stringify(p.content || []);
    for (const [a, b] of map) if (text.includes(a)) text = text.split(a).join(b);
    return {
      id: map.get(p.id), parent_id: p.parent_id && map.has(p.parent_id) ? map.get(p.parent_id) : null,
      kind: p.kind, title: p.title, icon: p.icon, cover: p.cover, pos: p.pos, fav: p.fav, template: p.template,
      props: p.props, schema: p.schema, content: JSON.parse(text),
    };
  });
  const roots = list.filter((p) => !p.parent_id);
  const holder = { id: newId(), title: `Restored ${new Date().toLocaleDateString()}`, icon: '🗄️', kind: 'page', pos: 'zz', content: [] };
  for (const r of roots) r.parent_id = holder.id;
  store.createMany([holder, ...list]);
  return { pages: list.length, root: holder.id };
}
