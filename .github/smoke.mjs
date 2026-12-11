// Browser smoke test: serves public/ and the real Worker (src/worker.js) on an in-memory
// database (.github/serve.mjs), then uses Dogear in headless Chrome on desktop and phone sizes:
// example pages, writing, the slash menu, a database board, sharing a list, tasks, and offline.
//   node .github/smoke.mjs            (SHOTS=dir also saves screenshots)
import { mkdir } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { serve, makeEnv } from './serve.mjs';

let chromium;
try { ({ chromium } = await import('playwright-core')); } catch { ({ chromium } = createRequire(import.meta.url)('playwright')); }
const server = await serve(makeEnv(), 0);
const base = `http://localhost:${server.address().port}`;
const shots = process.env.SHOTS;
if (shots) await mkdir(shots, { recursive: true });
let failed = 0;
const fail = (msg) => { console.error(`FAIL: ${msg}`); failed++; };
const ok = (msg) => console.log(`ok: ${msg}`);

const browser = await chromium.launch(process.env.CHROME ? { executablePath: process.env.CHROME } : {});

async function newPage(viewport, extra = {}) {
  const ctx = await browser.newContext({ viewport, deviceScaleFactor: shots ? 2 : 1, ...extra });
  // The real switcher frame and shared stylesheet are on adrianlam.com: keep the test offline-safe.
  await ctx.route('https://adrianlam.com/apps/**', (r) => r.fulfill({ status: 200, contentType: 'text/html', body: '' }));
  const page = await ctx.newPage();
  page.errors = [];
  page.on('pageerror', (e) => page.errors.push(e.message));
  page.on('console', (m) => { if (m.type() === 'error' && !/adrianlam\.com|Failed to load resource/.test(m.text())) page.errors.push(m.text()); });
  page.on('dialog', (d) => d.dismiss());
  return { ctx, page };
}

// ---------- Desktop ----------
{
  const { ctx, page } = await newPage({ width: 1366, height: 860 });
  await page.goto(base + '/');
  await page.getByText('Start with a few example pages').click();
  await page.waitForSelector('.de-ti-link', { timeout: 5000 }).catch(() => fail('example pages not made'));
  const n = await page.locator('.de-ti-link').count();
  if (n < 3) fail(`expected 3+ pages in the sidebar, got ${n}`); else ok('example pages');

  // Write on a new page with Markdown shortcuts and the slash menu.
  await page.keyboard.press('Alt+KeyN');
  await page.waitForSelector('.de-title');
  await page.locator('.de-title').fill('Smoke page');
  await page.keyboard.press('Enter');
  await page.keyboard.type('# Heading');
  await page.keyboard.press('Enter');
  await page.keyboard.type('[] a to-do');
  await page.keyboard.press('Enter');
  await page.keyboard.press('Enter');
  await page.keyboard.type('/quote');
  await page.waitForSelector('.de-slash', { timeout: 3000 }).catch(() => fail('slash menu did not open'));
  await page.keyboard.press('Enter');
  await page.keyboard.type('Said someone');
  await page.waitForTimeout(1500);
  const types = await page.locator('.ed .blk').evaluateAll((els) => els.map((e) => [...e.classList].find((c) => c.startsWith('blk-') && c !== 'blk-gutter')));
  for (const t of ['blk-h1', 'blk-todo', 'blk-quote']) if (!types.includes(t)) fail(`no ${t} block (got ${types.join(', ')})`);
  ok('editor blocks');
  await page.waitForFunction(() => document.querySelector('#status')?.textContent === 'Saved', null, { timeout: 8000 }).catch(() => fail('page not saved'));
  if (shots) await page.screenshot({ path: `${shots}/desktop-page.png` });

  // A database board from the examples.
  await page.locator('.de-ti-link', { hasText: 'Tasks' }).first().click();
  await page.waitForSelector('.db-board .db-card', { timeout: 5000 }).catch(() => fail('database board not shown'));
  if (shots) await page.screenshot({ path: `${shots}/desktop-board.png` });
  ok('database board');

  // Find.
  await page.keyboard.press('Control+KeyK');
  await page.keyboard.type('smoke');
  await page.waitForSelector('.de-find .de-mi', { timeout: 3000 }).catch(() => fail('find shows nothing'));
  await page.keyboard.press('Escape');
  ok('find');

  // Tasks with quick add.
  await page.goto(base + '/#/tasks/today');
  await page.fill('.tk-quick-input', 'Buy milk today 5pm #Home @shops p1');
  await page.press('.tk-quick-input', 'Enter');
  await page.waitForSelector('.tk-item', { timeout: 3000 }).catch(() => fail('task not added'));
  const meta = await page.locator('.tk-item .tk-meta').first().innerText().catch(() => '');
  if (!/Today/.test(meta) || !/@shops/.test(meta) || !/Home/.test(meta)) fail(`quick add didn't read the task: "${meta}"`); else ok('tasks quick add');
  if (shots) await page.screenshot({ path: `${shots}/desktop-tasks.png` });
  await page.locator('.tk-item [data-act="check"]').first().click();
  await page.waitForTimeout(400);
  if (await page.locator('.tk-item').count()) fail('completed task still in Today'); else ok('task completed');

  // Share a list for editing, and use it from a phone.
  await page.goto(base + '/');
  await page.locator('.de-ti-link', { hasText: 'Getting started' }).first().click();
  await page.locator('[data-act="share"]').click();
  await page.locator('[data-mode="edit"] input[type="checkbox"]').check();
  await page.waitForFunction(() => document.querySelector('[data-mode="edit"] .de-share-link input')?.value, null, { timeout: 5000 }).catch(() => fail('no list link'));
  const listUrl = await page.locator('[data-mode="edit"] .de-share-link input').inputValue();
  const phone = await newPage({ width: 390, height: 844 }, { isMobile: true, hasTouch: true });
  await phone.page.goto(listUrl);
  await phone.page.waitForSelector('.ls-item', { timeout: 5000 }).catch(() => fail('shared list not shown'));
  await phone.page.fill('#new', 'Smoke item');
  await phone.page.press('#new', 'Enter');
  await phone.page.waitForFunction(() => document.querySelector('#status')?.textContent === 'Saved.', null, { timeout: 5000 }).catch(() => fail('list item not saved'));
  if (shots) await phone.page.screenshot({ path: `${shots}/phone-list.png` });
  const r = await page.evaluate(async () => (await fetch('/api/v1/search?q=smoke%20item', { headers: { 'x-dogear': '1' } })).json());
  if (!r.results || !r.results.length) fail('owner does not find the visitor\'s item'); else ok('shared list');
  if (phone.page.errors.length) fail(`list page errors: ${phone.page.errors.join(' | ')}`);
  await phone.ctx.close();

  if (page.errors.length) fail(`desktop errors: ${page.errors.join(' | ')}`);
  await ctx.close();
}

// ---------- Phone, then offline ----------
{
  const { ctx, page } = await newPage({ width: 390, height: 844 }, { isMobile: true, hasTouch: true });
  await page.goto(base + '/');
  await page.waitForSelector('.de-menu-btn, .de-welcome', { timeout: 5000 });
  await page.locator('.de-menu-btn').first().tap().catch(() => {});
  await page.waitForTimeout(300);
  const first = page.locator('.de-ti-link').first();
  await first.tap();
  await page.waitForSelector('.ed .blk', { timeout: 5000 }).catch(() => fail('phone: page did not open'));
  if (shots) await page.screenshot({ path: `${shots}/phone-page.png` });
  ok('phone page');
  // Turn on the full offline copy, wait for it, then go offline and reload.
  await page.goto(base + '/#/settings');
  await page.locator('[data-set="offline"]').check();
  await page.waitForFunction(() => /Every page is on this device/.test(document.querySelector('[data-offline-status]')?.textContent || ''), null, { timeout: 10000 }).catch(() => fail('offline copy did not finish'));
  await page.waitForTimeout(1500); // the service worker caches the app shell
  await page.reload(); // a second visit, so the worker also keeps the live shared stylesheet
  await page.waitForTimeout(1000);
  const pages = await page.evaluate(async () => (await (await fetch('/api/v1/tree', { headers: { 'x-dogear': '1' } })).json()).pages.filter((p) => p.kind === 'page' && !p.trashed_at).map((p) => p.id));
  await ctx.setOffline(true);
  await page.goto(base + '/').catch(() => {});
  await page.waitForSelector('.de-side', { timeout: 5000 }).catch(() => fail('offline: app did not open'));
  let opened = 0;
  for (const id of pages.slice(0, 4)) {
    await page.goto(`${base}/#/p/${id}`).catch(() => {});
    await page.waitForSelector('.ed .blk, .db', { timeout: 4000 }).then(() => opened++).catch(() => fail(`offline: page ${id} did not open`));
  }
  // An edit while offline waits, then syncs.
  const status = await page.locator('#status').innerText().catch(() => '');
  if (!/Offline/.test(status)) fail(`offline status says "${status}"`);
  const styled = await page.evaluate(() => getComputedStyle(document.body).fontFamily);
  if (/Times|serif$/.test(styled) && !/sans/.test(styled)) fail(`offline: shared stylesheet missing (font ${styled})`);
  if (shots) await page.screenshot({ path: `${shots}/phone-offline.png` });
  await ctx.setOffline(false);
  if (opened) ok(`offline: ${opened} page(s) opened`);
  await ctx.close();
}

await browser.close();
server.close();
if (failed) { console.error(`${failed} problem(s)`); process.exit(1); }
console.log('Smoke test passed');
