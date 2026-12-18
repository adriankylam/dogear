// D1 schema and migrations. The Worker applies them itself on first use (one cheap read per
// isolate after that), so a deploy never needs a separate migration step.
// Rules: only add numbered migrations at the end, never edit an old one, and keep each one
// backward compatible (add columns/tables; don't drop what running code reads).
//
// Read budget (the D1 free read limit is shared by every app on the account):
//   - Every query reads through an index, never "COUNT(*)" or a scan per request.
//   - Totals (page count, bytes, file bytes) live in one `totals` row kept by triggers.
//   - The page list is synced by "changed since", so a normal load reads only changed rows.

export const MIGRATIONS = [
  // 1: first version
  [
    `CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT)`,
    // One row per page. A database is a page with kind 'db' and a `schema`; its rows are
    // child pages with `props`. Content is a JSON array of blocks (see public/assets/blocks.js).
    `CREATE TABLE IF NOT EXISTS pages (
      id TEXT PRIMARY KEY,
      parent_id TEXT,
      kind TEXT NOT NULL DEFAULT 'page',
      title TEXT NOT NULL DEFAULT '',
      icon TEXT, cover TEXT,
      pos TEXT NOT NULL DEFAULT 'm',
      fav INTEGER NOT NULL DEFAULT 0,
      template INTEGER NOT NULL DEFAULT 0,
      props TEXT, schema TEXT,
      content TEXT NOT NULL DEFAULT '[]',
      search_text TEXT NOT NULL DEFAULT '',
      bytes INTEGER NOT NULL DEFAULT 0,
      share_key TEXT,
      trashed_at INTEGER, trash_root INTEGER NOT NULL DEFAULT 0,
      rev INTEGER NOT NULL DEFAULT 1,
      created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL)`,
    `CREATE INDEX IF NOT EXISTS pages_updated ON pages(updated_at)`,
    `CREATE INDEX IF NOT EXISTS pages_parent ON pages(parent_id)`,
    `CREATE UNIQUE INDEX IF NOT EXISTS pages_share ON pages(share_key) WHERE share_key IS NOT NULL`,
    `CREATE INDEX IF NOT EXISTS pages_trash ON pages(trashed_at) WHERE trashed_at IS NOT NULL`,
    // Full-text search over titles and plain text.
    `CREATE VIRTUAL TABLE IF NOT EXISTS pages_fts USING fts5(
      title, search_text, content='pages', content_rowid='rowid', tokenize='unicode61 remove_diacritics 2')`,
    `CREATE TRIGGER IF NOT EXISTS pages_ai AFTER INSERT ON pages BEGIN
      INSERT INTO pages_fts(rowid, title, search_text) VALUES (new.rowid, new.title, new.search_text);
      UPDATE totals SET pages = pages + 1, bytes = bytes + new.bytes WHERE id = 1; END`,
    `CREATE TRIGGER IF NOT EXISTS pages_ad AFTER DELETE ON pages BEGIN
      INSERT INTO pages_fts(pages_fts, rowid, title, search_text) VALUES ('delete', old.rowid, old.title, old.search_text);
      UPDATE totals SET pages = pages - 1, bytes = bytes - old.bytes WHERE id = 1; END`,
    `CREATE TRIGGER IF NOT EXISTS pages_au AFTER UPDATE OF title, search_text ON pages BEGIN
      INSERT INTO pages_fts(pages_fts, rowid, title, search_text) VALUES ('delete', old.rowid, old.title, old.search_text);
      INSERT INTO pages_fts(rowid, title, search_text) VALUES (new.rowid, new.title, new.search_text); END`,
    `CREATE TRIGGER IF NOT EXISTS pages_bytes AFTER UPDATE OF bytes ON pages BEGIN
      UPDATE totals SET bytes = bytes - old.bytes + new.bytes WHERE id = 1; END`,
    // Page links (inline mentions and link blocks), for backlinks.
    `CREATE TABLE IF NOT EXISTS links (from_id TEXT NOT NULL, to_id TEXT NOT NULL, PRIMARY KEY (from_id, to_id))`,
    `CREATE INDEX IF NOT EXISTS links_to ON links(to_id)`,
    // Earlier versions of a page: at most one every 10 minutes while editing, 50 per page.
    `CREATE TABLE IF NOT EXISTS history (
      id INTEGER PRIMARY KEY, page_id TEXT NOT NULL, at INTEGER NOT NULL,
      title TEXT NOT NULL DEFAULT '', content TEXT NOT NULL, bytes INTEGER NOT NULL DEFAULT 0)`,
    `CREATE INDEX IF NOT EXISTS history_page ON history(page_id, at)`,
    // Pages deleted for good, so other devices drop them on their next sync.
    `CREATE TABLE IF NOT EXISTS gone (id TEXT PRIMARY KEY, at INTEGER NOT NULL)`,
    `CREATE INDEX IF NOT EXISTS gone_at ON gone(at)`,
    // Pictures and files in pages (the bytes are in R2 under files/<key>).
    `CREATE TABLE IF NOT EXISTS files (
      key TEXT PRIMARY KEY, page_id TEXT NOT NULL, name TEXT NOT NULL, type TEXT NOT NULL,
      size INTEGER NOT NULL, created_at INTEGER NOT NULL)`,
    `CREATE INDEX IF NOT EXISTS files_page ON files(page_id)`,
    `CREATE TRIGGER IF NOT EXISTS files_ai AFTER INSERT ON files BEGIN
      UPDATE totals SET files = files + 1, file_bytes = file_bytes + new.size WHERE id = 1; END`,
    `CREATE TRIGGER IF NOT EXISTS files_ad AFTER DELETE ON files BEGIN
      UPDATE totals SET files = files - 1, file_bytes = file_bytes - old.size WHERE id = 1; END`,
    `CREATE TABLE IF NOT EXISTS totals (
      id INTEGER PRIMARY KEY CHECK (id = 1),
      pages INTEGER NOT NULL DEFAULT 0, bytes INTEGER NOT NULL DEFAULT 0,
      files INTEGER NOT NULL DEFAULT 0, file_bytes INTEGER NOT NULL DEFAULT 0)`,
    `INSERT OR IGNORE INTO totals (id) VALUES (1)`,
    `INSERT OR IGNORE INTO meta (key, value) VALUES ('installed_at', CAST(strftime('%s', 'now') AS INTEGER) * 1000)`,
  ],
  // 2: phone and tablet apps. Each device gets its own token; only its SHA-256 hash is kept.
  [
    `CREATE TABLE IF NOT EXISTS devices (
      id TEXT PRIMARY KEY, name TEXT NOT NULL, hash TEXT NOT NULL UNIQUE,
      created_at INTEGER NOT NULL, last_used_at INTEGER)`,
  ],
  // 3: lists other people can edit with a link (shopping lists): a second key, for editing.
  [
    `ALTER TABLE pages ADD COLUMN edit_key TEXT`,
    `CREATE UNIQUE INDEX IF NOT EXISTS pages_edit ON pages(edit_key) WHERE edit_key IS NOT NULL`,
  ],
  // 4: tasks (Inbox, Today, Upcoming, projects, labels, repeats). Synced by "changed since" like pages.
  [
    `CREATE TABLE IF NOT EXISTS projects (
      id TEXT PRIMARY KEY, name TEXT NOT NULL, color TEXT, icon TEXT, pos TEXT NOT NULL,
      archived INTEGER NOT NULL DEFAULT 0, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL)`,
    `CREATE INDEX IF NOT EXISTS projects_updated ON projects(updated_at)`,
    `CREATE TABLE IF NOT EXISTS tasks (
      id TEXT PRIMARY KEY, project_id TEXT, parent_id TEXT, title TEXT NOT NULL DEFAULT '',
      notes TEXT NOT NULL DEFAULT '', due TEXT, time TEXT, repeat TEXT, priority INTEGER NOT NULL DEFAULT 4,
      labels TEXT NOT NULL DEFAULT '[]', pos TEXT NOT NULL, done_at INTEGER, page_id TEXT,
      created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL)`,
    `CREATE INDEX IF NOT EXISTS tasks_updated ON tasks(updated_at)`,
    `ALTER TABLE totals ADD COLUMN tasks INTEGER NOT NULL DEFAULT 0`,
    `CREATE TRIGGER IF NOT EXISTS tasks_ai AFTER INSERT ON tasks BEGIN UPDATE totals SET tasks = tasks + 1 WHERE id = 1; END`,
    `CREATE TRIGGER IF NOT EXISTS tasks_ad AFTER DELETE ON tasks BEGIN UPDATE totals SET tasks = tasks - 1 WHERE id = 1; END`,
  ],
  // 5: task reminders (Web Push). remind_at is worked out on the device, in its own time zone.
  [
    `ALTER TABLE tasks ADD COLUMN remind_at INTEGER`,
    `CREATE INDEX IF NOT EXISTS tasks_remind ON tasks(remind_at) WHERE remind_at IS NOT NULL AND done_at IS NULL`,
    `CREATE TABLE IF NOT EXISTS push_subs (
      id INTEGER PRIMARY KEY AUTOINCREMENT, endpoint TEXT NOT NULL UNIQUE, p256dh TEXT NOT NULL, auth TEXT NOT NULL,
      name TEXT, created_at INTEGER NOT NULL)`,
  ],
  // 6: personal API keys (Shortcuts, Zapier, n8n...) for the tasks API at /api/ext/v1, and an
  // index for "open tasks by date" (Today, Overdue, Upcoming) so those reads stay small.
  [
    `CREATE TABLE IF NOT EXISTS api_keys (
      id TEXT PRIMARY KEY, name TEXT NOT NULL, hash TEXT NOT NULL UNIQUE,
      created_at INTEGER NOT NULL, last_used_at INTEGER)`,
    `CREATE INDEX IF NOT EXISTS tasks_open_due ON tasks(due) WHERE done_at IS NULL`,
  ],
  // 7: spaces. Every page, project and task belongs to one space: each person's private space,
  // or a shared one (Family, Shopping...). Who may use a space comes from src/roles.js (one
  // owner for now; the shared sign-in service later). Existing rows land in the owner's
  // private space through the column default; new rows always name their space.
  [
    `CREATE TABLE IF NOT EXISTS spaces (
      id TEXT PRIMARY KEY, name TEXT NOT NULL, icon TEXT,
      kind TEXT NOT NULL DEFAULT 'shared', owner_user TEXT NOT NULL, pos TEXT NOT NULL DEFAULT 'm',
      created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL)`,
    `INSERT OR IGNORE INTO spaces (id, name, kind, owner_user, pos, created_at, updated_at)
      VALUES ('personal-owner', 'Private', 'personal', 'owner', 'U',
        CAST(strftime('%s', 'now') AS INTEGER) * 1000, CAST(strftime('%s', 'now') AS INTEGER) * 1000)`,
    `ALTER TABLE pages ADD COLUMN space_id TEXT NOT NULL DEFAULT 'personal-owner'`,
    `CREATE INDEX IF NOT EXISTS pages_space ON pages(space_id, updated_at)`,
    `ALTER TABLE projects ADD COLUMN space_id TEXT NOT NULL DEFAULT 'personal-owner'`,
    `CREATE INDEX IF NOT EXISTS projects_space ON projects(space_id, updated_at)`,
    `ALTER TABLE tasks ADD COLUMN space_id TEXT NOT NULL DEFAULT 'personal-owner'`,
    `ALTER TABLE tasks ADD COLUMN assignee TEXT`,
    `CREATE INDEX IF NOT EXISTS tasks_space ON tasks(space_id, updated_at)`,
    `CREATE INDEX IF NOT EXISTS tasks_project ON tasks(project_id) WHERE project_id IS NOT NULL`,
    // Deleted-for-good markers say whose space they were in (older ones have none: everyone).
    `ALTER TABLE gone ADD COLUMN space_id TEXT`,
    `ALTER TABLE history ADD COLUMN user_id TEXT`,
    `ALTER TABLE devices ADD COLUMN user_id TEXT NOT NULL DEFAULT 'owner'`,
    `ALTER TABLE api_keys ADD COLUMN user_id TEXT NOT NULL DEFAULT 'owner'`,
    `ALTER TABLE push_subs ADD COLUMN user_id TEXT NOT NULL DEFAULT 'owner'`,
    // A page inside another page is always in its parent's space; a task in a project is in
    // the project's space. Kept here so every way in (import, Park, quick add) follows it.
    `CREATE TRIGGER IF NOT EXISTS pages_space_ai AFTER INSERT ON pages
      WHEN new.parent_id IS NOT NULL AND EXISTS (SELECT 1 FROM pages WHERE id = new.parent_id AND space_id <> new.space_id) BEGIN
      UPDATE pages SET space_id = (SELECT space_id FROM pages WHERE id = new.parent_id) WHERE id = new.id; END`,
    `CREATE TRIGGER IF NOT EXISTS tasks_space_ai AFTER INSERT ON tasks
      WHEN new.project_id IS NOT NULL AND EXISTS (SELECT 1 FROM projects WHERE id = new.project_id AND space_id <> new.space_id) BEGIN
      UPDATE tasks SET space_id = (SELECT space_id FROM projects WHERE id = new.project_id) WHERE id = new.id; END`,
    `CREATE TRIGGER IF NOT EXISTS tasks_space_au AFTER UPDATE OF project_id ON tasks
      WHEN new.project_id IS NOT NULL AND EXISTS (SELECT 1 FROM projects WHERE id = new.project_id AND space_id <> new.space_id) BEGIN
      UPDATE tasks SET space_id = (SELECT space_id FROM projects WHERE id = new.project_id) WHERE id = new.id; END`,
    `CREATE TRIGGER IF NOT EXISTS projects_space_au AFTER UPDATE OF space_id ON projects
      WHEN new.space_id <> old.space_id BEGIN
      UPDATE tasks SET space_id = new.space_id, updated_at = new.updated_at WHERE project_id = new.id; END`,
  ],
  // 8: collections inside collections. A project (shown as a "collection") can sit inside another;
  // top-level ones sit under the Inbox. Each task keeps its place as `path`: the ids of its
  // collection and every collection above it, top first (JSON), so other apps can read it.
  [
    `ALTER TABLE projects ADD COLUMN parent_id TEXT`,
    `CREATE INDEX IF NOT EXISTS projects_parent ON projects(parent_id) WHERE parent_id IS NOT NULL`,
    `ALTER TABLE tasks ADD COLUMN path TEXT`,
    `UPDATE tasks SET path = json_array(project_id) WHERE project_id IS NOT NULL`,
  ],
  // 9: sections inside a collection (or the Inbox), list or board view per collection, and
  // favourite collections.
  [
    `CREATE TABLE IF NOT EXISTS sections (
      id TEXT PRIMARY KEY, project_id TEXT, name TEXT NOT NULL, pos TEXT NOT NULL,
      space_id TEXT NOT NULL DEFAULT 'personal-owner', created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL)`,
    `CREATE INDEX IF NOT EXISTS sections_space ON sections(space_id, updated_at)`,
    `CREATE INDEX IF NOT EXISTS sections_project ON sections(project_id)`,
    `ALTER TABLE tasks ADD COLUMN section_id TEXT`,
    `CREATE INDEX IF NOT EXISTS tasks_section ON tasks(section_id) WHERE section_id IS NOT NULL`,
    `ALTER TABLE projects ADD COLUMN view TEXT NOT NULL DEFAULT 'list'`,
    `ALTER TABLE projects ADD COLUMN fav INTEGER NOT NULL DEFAULT 0`,
    // A collection's sections move space with it.
    `CREATE TRIGGER IF NOT EXISTS projects_space_sections AFTER UPDATE OF space_id ON projects
      WHEN new.space_id <> old.space_id BEGIN
      UPDATE sections SET space_id = new.space_id, updated_at = new.updated_at WHERE project_id = new.id; END`,
  ],
  // 10: deadlines (apart from the do date), durations, several reminders per task (minutes before
  // the time; remind_times are the moments, worked out where the task was saved), and comments.
  [
    `ALTER TABLE tasks ADD COLUMN deadline TEXT`,
    `ALTER TABLE tasks ADD COLUMN duration INTEGER`,
    `ALTER TABLE tasks ADD COLUMN reminders TEXT`,
    `ALTER TABLE tasks ADD COLUMN remind_times TEXT`,
    `CREATE TABLE IF NOT EXISTS task_comments (
      id TEXT PRIMARY KEY, task_id TEXT NOT NULL, space_id TEXT NOT NULL DEFAULT 'personal-owner',
      user_id TEXT NOT NULL DEFAULT 'owner', author TEXT, body TEXT NOT NULL,
      created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL)`,
    `CREATE INDEX IF NOT EXISTS task_comments_space ON task_comments(space_id, updated_at)`,
    `CREATE INDEX IF NOT EXISTS task_comments_task ON task_comments(task_id)`,
    // Comments go where their task goes.
    `CREATE TRIGGER IF NOT EXISTS tasks_space_comments AFTER UPDATE OF space_id ON tasks
      WHEN new.space_id <> old.space_id BEGIN
      UPDATE task_comments SET space_id = new.space_id, updated_at = new.updated_at WHERE task_id = new.id; END`,
    `CREATE TRIGGER IF NOT EXISTS tasks_comments_ad AFTER DELETE ON tasks BEGIN
      DELETE FROM task_comments WHERE task_id = old.id; END`,
  ],
  // 11: saved filters and task goals (each person's own), and a log of finished tasks (also for
  // repeating ones, which move on instead of staying done) for the history and progress charts.
  [
    `CREATE TABLE IF NOT EXISTS task_filters (
      id TEXT PRIMARY KEY, user_id TEXT NOT NULL DEFAULT 'owner', name TEXT NOT NULL, query TEXT NOT NULL,
      color TEXT, pos TEXT NOT NULL, fav INTEGER NOT NULL DEFAULT 0, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL)`,
    `CREATE INDEX IF NOT EXISTS task_filters_user ON task_filters(user_id, updated_at)`,
    `CREATE TABLE IF NOT EXISTS task_done (
      id TEXT PRIMARY KEY, task_id TEXT NOT NULL, user_id TEXT NOT NULL DEFAULT 'owner', space_id TEXT NOT NULL DEFAULT 'personal-owner',
      title TEXT NOT NULL DEFAULT '', project_id TEXT, at INTEGER NOT NULL, logged_at INTEGER NOT NULL DEFAULT 0)`,
    `CREATE INDEX IF NOT EXISTS task_done_user ON task_done(user_id, at)`,
    // Synced by when the server got it (a phone offline for a day sends older times later).
    `CREATE INDEX IF NOT EXISTS task_done_logged ON task_done(user_id, logged_at)`,
    `CREATE TABLE IF NOT EXISTS task_prefs (user_id TEXT PRIMARY KEY, prefs TEXT NOT NULL, updated_at INTEGER NOT NULL)`,
  ],
  // 12: Bookshelf (owner only, src/books.js): one row per book, Open Library ids where known.
  [
    `CREATE TABLE IF NOT EXISTS books (
      id TEXT PRIMARY KEY,
      ol_key TEXT,
      title TEXT NOT NULL,
      authors TEXT NOT NULL DEFAULT '',
      cover_id INTEGER,
      isbn TEXT,
      year INTEGER,
      pages INTEGER,
      status TEXT NOT NULL DEFAULT 'want',
      rating INTEGER,
      progress INTEGER,
      started TEXT,
      finished TEXT,
      notes TEXT NOT NULL DEFAULT '',
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL
    )`,
  ],
];

let ready = null; // per isolate: the schema check runs once

export function resetSchemaCache() { ready = null; }

export async function ensureSchema(db) {
  if (!db) throw new Error('The DB binding is missing');
  if (!ready) {
    ready = (async () => {
      let version = 0;
      try {
        const row = await db.prepare(`SELECT value FROM meta WHERE key = 'schema'`).first();
        version = row ? Number(row.value) : 0;
      } catch { version = 0; }
      for (let i = version; i < MIGRATIONS.length; i++) {
        const stmts = MIGRATIONS[i].map((sql) => db.prepare(sql));
        // meta must exist before the version row is written (first migration creates it).
        stmts.push(db.prepare(`INSERT INTO meta (key, value) VALUES ('schema', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value`).bind(String(i + 1)));
        await db.batch(stmts);
      }
    })().catch((err) => { ready = null; throw err; });
  }
  return ready;
}
