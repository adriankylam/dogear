# Dogear

Adrian's private notes and tasks: pages inside pages, a block editor, databases, Todoist-style
tasks, and lists other people can edit with a link. Web app at `dogear.adrianlam.com`, plus an
iPhone app (`ios/`).

## What it does

- **Pages** inside pages, with a block editor: text, headings, lists, to-dos, toggles, quotes,
  callouts, code, tables, pictures, files, page links (`[[`), dividers. Markdown shortcuts, the
  `/` menu, drag to move, colours, undo, history (a version every 10 minutes, 50 per page), trash
  (30 days), favourites, templates, Find (`Ctrl+K`) with full-text search, "Linked from".
- **Databases**: table, board, list, calendar and gallery views; 12 property types; filters,
  sorts, CSV import and export. Each row is a page.
- **Tasks** (`#/tasks/…`): quick add that reads dates, times, `#project`, `@label`, `p1`–`p4` and
  repeats ("Buy milk tomorrow 5pm #Home @shops p1", "Gym every mon,wed,fri 7am"); Today,
  Upcoming, Inbox, projects, labels, subtasks. Ticking a repeating task moves it to its next date.
- **Rain on outdoor tasks**: a task labelled `@outdoor` (or `@outside`, `@garden`, `@yard`), or
  one whose title sounds like it ("mow the lawn", "clean gutters", "walk the dog"), shows ☔ and
  the chance of rain when its day is 50% or wetter (owner only; `/api/v1/hub/rain`, the Home tab's
  weather, from adrianlam.com).
- **Bookshelf** (`#/books`, owner only, `src/books.js`): a private reading log. Find books on
  Open Library (free, no key) or type one in; Reading / Want to read / Read / Didn't finish,
  1–5 stars, page progress, dates, notes and highlights, a books-a-year goal, Goodreads CSV import
  (skips books already there) and CSV export. Covers go through the picture proxy.
- **Home Heads-up**: a banner above the briefing with line disruptions, nearby emergency
  warnings, Total Fire Ban and poor air, plus an air/UV/fire line in the weather card; all from
  adrianlam.com's `HomeDepartures.headsUp()` / `local()` over the `DEPARTURES` binding
  (`/api/v1/hub/headsup`), hidden when there's nothing to say.
- **Sharing**: a read-only link (`/share/#KEY`) or a **list link** (`/list/#KEY`) where anyone
  can add, tick, change and remove to-do items with no sign-in (shopping lists). Either link
  stops working the moment it's turned off.
- **Offline**: the app shell is cached by the shared service worker; pages, tasks and changes
  are kept in IndexedDB and synced later. Settings › "Keep every page on this device" (on by
  default in the iPhone app) copies every page so all of them open offline.
- **Import and export**: Markdown, CSV, zip of folders, and a full JSON backup.
- **Park and Bone** (through Park's `ParkDogear` RPC entrypoint, service binding `PARK`, see
  `src/park.js`): Share › "Copy to a Park Yap pad" writes a page with others live; Settings ›
  "Import a Leash board" turns a Leash board into a database (Status = its lists, Board view);
  a file or picture's block menu › "Send as a Bone link" makes a 30-day Bone share link and
  copies it. Without the binding these say Park isn't connected.
- **Kennel**: health check, Usage rows, weekly backup of the database and a mirror of the
  pictures and files (Kennel's Backups tab), and its cost guard: near a free limit, new
  uploads pause (503 `paused`) while writing and syncing carry on. Binding `GUARD` →
  `kennel#KennelGuard`; Dogear works normally if Kennel can't be reached.
- **iPhone app**: see [ios/README.md](ios/README.md).

## How it works

- Cloudflare Worker (Workers Free) with static assets: `public/` is the web app, `/api/*` goes to
  `src/worker.js`. D1 database `dogear`, R2 bucket `dogear-files` for pictures and files.
- No cron and no queues: old trash is emptied on the first page-list load of the day.
- Reads stay small: the page list and tasks sync by "changed since" (`updated_at` index); totals
  come from a one-row `totals` table kept by triggers; public links read one indexed row.
- Signed in through Cloudflare Access (same policy as Kennel and Paws). Phones and tablets use a
  per-device key instead (`/api/app/v1/*`, `src/devices.js`), made in Settings and shown as a QR
  code; only its SHA-256 hash is stored.

### Limits

20,000 pages, 1 MB a page, 400 MB of page text; 20 MB a file, 5 GB of files; 20,000 tasks,
300 projects; 20 linked devices; shared lists up to 1,000 items. Rate limits: 600 requests a
minute signed in, 60 a minute per visitor on public links.

## Setup (Adrian)

Done: repo, D1 `dogear` (id in `wrangler.jsonc`), R2 bucket `dogear-files`.

1. **Worker**: Cloudflare dashboard › Workers & Pages › Create › Import a repository ›
   `adriankylam/dogear`, production branch `main`. Workers Builds deploys every merge to main.
   The rate-limit namespaces (4601, 4602) need nothing else.
2. **Domain**: the `dogear` Worker › Settings › Domains & Routes › Add › Custom domain ›
   `dogear.adrianlam.com`.
3. **Access**: Zero Trust › Access › Applications › Add › Self-hosted, domain
   `dogear.adrianlam.com`, the same Allow policy as Kennel and Paws. Then add a second
   application on the same domain with a **Bypass** policy (Everyone) for these paths:
   `share/*`, `list/*`, `api/public/*`, `api/app/*`, `api/ext/*`, `icons/*`, `about/*`. (The Worker checks
   the device key on `api/app/*` and the API key on `api/ext/*` itself; public links only reach
   the one shared page; `about/*` is the App Store privacy policy and support page.)
4. **Secrets** (the `dogear` Worker › Settings › Variables and Secrets, as Secret):
   `ACCESS_TEAM` (your team name, the part before `.cloudflareaccess.com`), `ACCESS_AUD` (the
   Application Audience tag of the main Access app), `ALLOWED_EMAIL` (your email).
   Optional: `SERVICE_TOKEN_ID` (Kennel's service token, read-only health).
5. Open `https://dogear.adrianlam.com`. `GET /api/v1/health` shows `ok: true`.
6. **Home, Feeds and Shopping tabs** (owner only, `src/hub.js`): Home reads Kennel (`KENNEL`,
   KennelHome) and the homepage's briefing (`HOME` KV, read only); Shopping reads Chow's lists
   (`CHOW`, ChowShop: chow must have that entrypoint deployed first). Feeds talks only to Paws,
   through its Google Reader API (the one Reeder uses) over Paws' `PawsReader` entrypoint (`PAWS`,
   no password: service bindings are private to the account). Try them locally with
   `HUB=1 node --import ./tests/cf-shim.mjs .github/serve.mjs` (stand-ins in `.github/hub-fakes.mjs`).

## Tasks API for other apps

- **API keys** (Settings › API keys): `Authorization: Bearer dgk_…` on `/api/ext/v1/*`, which
  reaches only the tasks API in `src/taskapi.js` (list today/overdue/upcoming/inbox/open, add
  in words or fields, complete, reopen, projects). For Shortcuts, Zapier, IFTTT, n8n, scripts.
- **Other Workers** bind the `DogearTasks` entrypoint (`src/entry.js`) instead, with no key:
  `{ "binding": "DOGEAR", "service": "dogear", "entrypoint": "DogearTasks" }`.
- **Vikunja**: Settings › Import tasks from Vikunja takes the "Export your data" zip.

## Working on it

```sh
npm test                       # unit and API tests (Node's test runner, D1 faked over node:sqlite)
node --import ./tests/cf-shim.mjs .github/serve.mjs # the app with an in-memory database at http://localhost:8787
node --import ./tests/cf-shim.mjs .github/smoke.mjs # browser test (needs Playwright's Chromium)
node .github/mini-style-check.mjs
```

CI runs all of these on every push, and builds the iPhone app on a macOS runner when `ios/` or
`public/` changes.
