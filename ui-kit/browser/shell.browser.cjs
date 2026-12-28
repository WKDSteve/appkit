// The shell in a real browser (Chromium): the example page `shell/` is built with Vite, served with a strict CSP, and
// checked in light and dark in its three forms: which surface stands where, the panels beside or over the content, what
// is remembered over a reload, F6, the focus, and axe without a finding. jsdom has no layout and no container queries,
// so `Shell.dom.test.ts` cannot show this. Not part of `pnpm test`: it needs Playwright and axe, which the kit does not
// install.
//
//   node ui-kit/browser/shell.browser.cjs        (from the root of appkit, after `pnpm install` in ui-kit)
//
// `require('playwright')` (or `@playwright/test`) and `require('@axe-core/playwright')` must resolve (a global
// install, or NODE_PATH, such as the node_modules of an app's ui: NODE_PATH=../tasks-desktop/ui/node_modules).
// CHANNEL=chrome takes the Chrome of the system; SHOTS=<folder> keeps a picture of every form.
'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { AxeBuilder } = require('@axe-core/playwright');

// `playwright`, or the `@playwright/test` that an app's ui has for its own browser tests.
function loadChromium() {
  try {
    return require('playwright').chromium;
  } catch {
    return require('@playwright/test').chromium;
  }
}
const chromium = loadChromium();

const KIT = path.join(__dirname, '..');
const CSP = "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:";
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css' };

async function buildPage() {
  const vite = await import(pathToFileURL(path.join(KIT, 'node_modules/vite/dist/node/index.js')).href);
  const plugin = await import(
    pathToFileURL(path.join(KIT, 'node_modules/@sveltejs/vite-plugin-svelte/src/index.js')).href
  );
  const out = fs.mkdtempSync(path.join(os.tmpdir(), 'appkit-shell-'));
  await vite.build({
    configFile: false,
    root: path.join(__dirname, 'shell'),
    base: './',
    logLevel: 'warn',
    plugins: [plugin.svelte()],
    resolve: { conditions: ['browser'] },
    build: { outDir: out, emptyOutDir: true },
  });
  return out;
}

function serve(dir) {
  const server = http.createServer((req, res) => {
    const name = decodeURIComponent(new URL(req.url, 'http://x').pathname).replace(/^\/+/, '') || 'index.html';
    const file = path.resolve(dir, name);
    if (!file.startsWith(dir) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) {
      res.writeHead(404).end();
      return;
    }
    res.writeHead(200, {
      'content-type': TYPES[path.extname(file)] ?? 'application/octet-stream',
      'content-security-policy': CSP,
    });
    fs.createReadStream(file).pipe(res);
  });
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve(server)));
}

const FORMS = { wide: 1440, medium: 900, narrow: 390 };

// While a drawer is open the content is inert, and with it the `main` and the heading that these two rules look for.
const UNDER_A_DRAWER = ['landmark-one-main', 'page-has-heading-one'];

async function axe(page, what, off = []) {
  const result = await new AxeBuilder({ page }).disableRules(off).analyze();
  assert.deepEqual(
    result.violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(' ')).join(', ')}`),
    [],
    `${what}: axe`,
  );
}

/** Where each surface is; null for one that is not seen. */
const places = (page) =>
  page.evaluate(() =>
    Object.fromEntries(
      [...document.querySelectorAll('[data-surface]')].map((el) => {
        const r = el.getBoundingClientRect();
        return [el.dataset.surface, r.width > 0 ? { l: r.left, r: r.right, t: r.top, b: r.bottom, w: r.width } : null];
      }),
    ),
  );
const surface = (page) => page.evaluate(() => document.activeElement?.closest('[data-surface]')?.dataset.surface ?? null);
const form = (page) => page.evaluate(() => window.shell.width);
const near = (a, b, what) => assert.ok(Math.abs(a - b) <= 1, `${what}: ${a} is not ${b}`);
/** Nothing of the page is cut off or scrolls sideways, and the shell is as high as the window. */
async function fits(page, what) {
  const [side, high] = await page.evaluate(() => {
    const d = document.documentElement;
    return [d.scrollWidth - d.clientWidth, d.scrollHeight - d.clientHeight];
  });
  assert.equal(side, 0, `${what}: no sideways scroll`);
  assert.equal(high, 0, `${what}: the page itself does not scroll`);
}

/** The wide form: everything beside each other, the panels fold on their own, and it is there again after a reload. */
async function wide(page, what, shot) {
  assert.equal(await form(page), 'wide', what);
  let p = await places(page);
  assert.ok(p.side && !p.aside, `${what}: the side bar is open, no panel is announced`);
  await page.locator('[data-entry="3"]').click();
  await page.locator('[data-surface="aside"]').waitFor();
  assert.equal(await page.evaluate(() => document.activeElement.dataset.entry), '3', `${what}: the focus stays in the list`);
  p = await places(page);
  near(p.rail.r, p.side.l, `${what}: rail, then side bar`);
  near(p.side.r, p.main.l, `${what}: side bar, then content`);
  near(p.main.r, p.aside.l, `${what}: content, then panel`);
  near(p.tabs.b, p.main.t, `${what}: tabs over content`);
  near(p.aside.r, FORMS.wide, `${what}: the panel at the edge`);
  near(p.main.b, p.status.t, `${what}: content, then status bar`);
  await fits(page, what);
  await axe(page, what);
  await shot('wide');

  const named = p.rail.w;
  await page.locator('.kit-shell-rail-fold button').click();
  assert.ok((await places(page)).rail.w < named - 15, `${what}: the rail got narrower`);
  assert.equal(await page.getByRole('link', { name: 'Documents' }).count(), 1, `${what}: the icon keeps its name`);
  await page.locator('[data-shell-close="side"]').click();
  assert.equal(await page.evaluate(() => document.activeElement.dataset.shellOpen), 'side', `${what}: the focus is on the opener`);
  p = await places(page);
  assert.ok(!p.side && p.aside, `${what}: the side bar folded alone`);
  near(p.rail.r, p.main.l, `${what}: the content took its place`);
  await axe(page, `${what}, folded`);
  await shot('wide-folded');

  await page.evaluate(() => window.shell.setSize('aside', 420));
  near((await places(page)).aside.w, 420, `${what}: the width that was chosen`);
  await page.reload();
  await page.locator('[data-entry="3"]').click();
  p = await places(page);
  assert.ok(!p.side, `${what}: still folded after a reload`);
  near(p.aside.w, 420, `${what}: the width after a reload`);
  await page.locator('[data-rail="documents"]').click();
  p = await places(page);
  assert.ok(p.aside && !p.side, `${what}: another view starts as it says, without a side bar`);
  assert.equal(await page.locator('[data-shell-open="side"]').count(), 0, `${what}: and offers none`);
  near(p.aside.w, 344, `${what}: with the width of its own`);
  await page.locator('[data-rail="tasks"]').click();
}

/** Medium and narrow: a panel lies over the content, which cannot be used meanwhile. */
async function drawers(page, what, name, shot) {
  assert.equal(await form(page), name, what);
  let p = await places(page);
  const content = p.main;
  assert.ok(!p.side && !p.aside, `${what}: no drawer at the start`);
  if (name === 'medium') near(p.rail.r, p.main.l, `${what}: the rail stays at the side`);
  else {
    near(p.rail.b, 844, `${what}: the rail is the bar at the lower edge`);
    near(p.main.w, 390, `${what}: one column`);
    for (const item of await page.locator('.kit-shell-rail-item:visible').all()) {
      const box = await item.boundingBox();
      assert.ok(box.height >= 44 && box.width >= 44, `${what}: a target for a finger, ${box.width} x ${box.height}`);
    }
  }
  await fits(page, what);
  await axe(page, what);
  await shot(name);

  await page.locator('[data-shell-open="side"]').click();
  await page.waitForFunction(() => document.activeElement?.dataset.shellClose === 'side');
  await page.evaluate(() => Promise.all(document.getAnimations().map((a) => a.finished)));
  p = await places(page);
  near(p.main.w, content.w, `${what}: the drawer takes no width from the content`);
  near(p.side.l, content.l, `${what}: the drawer stands over the content`);
  assert.ok(await page.evaluate(() => document.querySelector('main').inert), `${what}: the content is inert`);
  assert.ok(!(await page.evaluate(() => document.querySelector('nav').inert)), `${what}: the rail is not`);
  await fits(page, `${what}, drawer`);
  await axe(page, `${what}, drawer`, UNDER_A_DRAWER);
  await shot(`${name}-side`);
  await page.keyboard.press('Escape');
  await page.waitForFunction(() => document.activeElement?.dataset.shellOpen === 'side');

  await page.locator('[data-entry="2"]').click();
  await page.waitForFunction(() => document.activeElement?.dataset.shellClose === 'aside');
  await page.evaluate(() => Promise.all(document.getAnimations().map((a) => a.finished)));
  p = await places(page);
  near(p.aside.r, content.r, `${what}: the panel at the edge`);
  if (name === 'narrow') near(p.aside.w, content.w, `${what}: the panel is the next level`);
  await axe(page, `${what}, panel`, UNDER_A_DRAWER);
  await shot(`${name}-aside`);
  if (name === 'medium') await page.mouse.click(content.l + 20, content.t + 200);
  else await page.locator('[data-shell-close="aside"]').click();
  await page.waitForFunction(() => document.activeElement?.dataset.entry === '2');
  await page.reload();
  assert.ok(!(await places(page)).side, `${what}: no drawer after a reload`);
}

/** F6 through every surface that is seen, and back; each keeps its place. */
async function keys(page, what) {
  await page.locator('[data-entry="1"]').click();
  await page.locator('[data-surface="aside"]').waitFor();
  const seen = [];
  for (let i = 0; i < 7; i++) {
    await page.keyboard.press('F6');
    seen.push(await surface(page));
  }
  assert.deepEqual(seen, ['aside', 'status', 'bar', 'rail', 'side', 'tabs', 'main'], `${what}: F6`);
  assert.equal(await page.evaluate(() => document.activeElement.dataset.entry), '1', `${what}: back where it was`);
  await page.keyboard.press('Shift+F6');
  assert.equal(await surface(page), 'tabs', `${what}: Shift+F6`);
}

async function round(browser, base, scheme) {
  const context = await browser.newContext({ viewport: { width: FORMS.wide, height: 844 }, colorScheme: scheme });
  const page = await context.newPage();
  const wrong = [];
  page.on('pageerror', (e) => wrong.push(e.message));
  page.on('console', (m) => ['error', 'warning'].includes(m.type()) && wrong.push(m.text()));
  const shot = async (name) => {
    if (process.env.SHOTS) await page.screenshot({ path: path.join(process.env.SHOTS, `shell-${name}-${scheme}.png`) });
  };
  await page.goto(base);
  await keys(page, `${scheme}, keys`);
  await page.evaluate(() => localStorage.clear());
  await page.reload();
  await wide(page, `${scheme}, wide`, shot);
  for (const name of ['medium', 'narrow']) {
    await page.setViewportSize({ width: FORMS[name], height: 844 });
    await page.waitForFunction((want) => window.shell.width === want, name);
    await drawers(page, `${scheme}, ${name}`, name, shot);
  }
  // The form follows the shell, not the window: a wide window with a narrow box around the shell.
  await page.setViewportSize({ width: FORMS.wide, height: 844 });
  for (const name of ['medium', 'narrow', 'wide']) {
    await page.evaluate((n) => (document.getElementById('app').dataset.box = n), name);
    await page.waitForFunction((want) => window.shell.width === want, name);
  }
  assert.deepEqual(wrong, [], `${scheme}: no error and nothing the CSP refused`);
  await context.close();
}

(async () => {
  const dir = await buildPage();
  const server = await serve(dir);
  const base = `http://127.0.0.1:${server.address().port}/`;
  const browser = await chromium.launch(process.env.CHANNEL ? { channel: process.env.CHANNEL } : {});
  try {
    for (const scheme of ['light', 'dark']) await round(browser, base, scheme);
    console.log('shell: ok (wide, medium, narrow; light and dark)');
  } finally {
    await browser.close();
    server.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
