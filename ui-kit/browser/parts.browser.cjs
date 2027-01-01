// The small parts of the kit in a real browser (Chromium), where a size is a size: the example page `parts/` is built
// with Vite, served with a strict CSP and measured with a mouse and with a finger. jsdom has no layout, so the tests of
// `src/` can only hold the rules. Not part of `pnpm test`: it needs Playwright, which the kit does not install.
//
//   node ui-kit/browser/parts.browser.cjs        (from the root of appkit, after `pnpm install` in ui-kit)
//
// `require('playwright')` (or `@playwright/test`) must resolve (see `shell.browser.cjs`); CHANNEL=chrome takes the
// Chrome of the system. What is measured is in `measure.mjs`.
'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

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
const load = (file) => import(pathToFileURL(file).href);

async function buildPage() {
  const vite = await load(path.join(KIT, 'node_modules/vite/dist/node/index.js'));
  const plugin = await load(path.join(KIT, 'node_modules/@sveltejs/vite-plugin-svelte/src/index.js'));
  const out = fs.mkdtempSync(path.join(os.tmpdir(), 'appkit-parts-'));
  await vite.build({
    configFile: false,
    root: path.join(__dirname, 'parts'),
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

/** The x of a choice (`clearSelect`, `multiSelect`) is a target of its own, and the words of the choice end before it. */
async function clearing(page, look, finger) {
  const x = await page.evaluate(look);
  const least = finger ? 44 : 24;
  assert.equal(x.coarse, finger, 'the pointer the page sees');
  assert.ok(x.width >= least && x.height >= least, `the x is ${x.width} x ${x.height}, not ${least}`);
  assert.ok(x.room >= 0, `the words run ${-x.room} px under the x`);
  assert.ok(x.inside, 'the x lies in its choice');
}

/** A float with something too wide in it: no scroll bar across and no way there, and down it scrolls as before. */
async function wideFloat(page, measure) {
  await page.locator('#open-float').click();
  const before = await page.evaluate(measure.float, '#float');
  assert.ok(before.sideways > 50, 'the example has something too wide in it');
  assert.equal(before.bar, 0, 'no scroll bar across');
  const box = await page.locator('#float').boundingBox();
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.wheel(80, 0);
  await page.mouse.wheel(0, 120);
  await page.waitForFunction(() => document.getElementById('float').scrollTop > 0);
  assert.equal((await page.evaluate(measure.float, '#float')).left, 0, 'it did not go sideways');
  // The grip of the browser is still there.
  assert.equal(await page.locator('#float').evaluate((el) => getComputedStyle(el).resize), 'both');
}

/** The options do not hide a message, and Escape in a dialog that they opened closes that one alone. */
async function options(page, measure) {
  await page.locator('#open-options').click();
  await page.locator('.toast').waitFor();
  const [float, toast] = [await page.locator('dialog.options').boundingBox(), await page.locator('.toast').boundingBox()];
  assert.ok(toast.y < float.y + float.height && toast.x < float.x + float.width, 'the example lets them overlap');
  assert.deepEqual(await page.evaluate(measure.onTop, '.toast'), [true, true, true], 'the message is seen whole');
  await page.locator('#open-picker').click();
  await page.keyboard.press('Escape');
  await page.waitForFunction(() => !document.getElementById('picker').open);
  assert.ok(await page.locator('dialog.options').isVisible(), 'the options stay');
  assert.equal(await page.evaluate(() => document.activeElement.id), 'open-picker', 'the focus is back in them');
  await page.keyboard.press('Escape');
  await page.locator('dialog.options').waitFor({ state: 'hidden' });
}

(async () => {
  const measure = await load(path.join(__dirname, 'measure.mjs'));
  const dir = await buildPage();
  const server = await serve(dir);
  const base = `http://127.0.0.1:${server.address().port}/`;
  // Playwright hides the scroll bars of a headless browser; they are measured here.
  const browser = await chromium.launch({
    ignoreDefaultArgs: ['--hide-scrollbars'],
    ...(process.env.CHANNEL ? { channel: process.env.CHANNEL } : {}),
  });
  try {
    for (const finger of [false, true]) {
      const context = await browser.newContext({ viewport: { width: 1024, height: 768 }, hasTouch: finger, isMobile: finger });
      const page = await context.newPage();
      const wrong = [];
      page.on('pageerror', (e) => wrong.push(e.message));
      page.on('console', (m) => ['error', 'warning'].includes(m.type()) && wrong.push(m.text()));
      await page.goto(base);
      await clearing(page, measure.clearSelect, finger);
      await clearing(page, measure.multiSelect, finger);
      if (!finger) {
        await options(page, measure);
        await wideFloat(page, measure);
      }
      assert.deepEqual(wrong, [], 'no error and nothing the CSP refused');
      await context.close();
    }
    console.log('parts: ok (mouse and finger)');
  } finally {
    await browser.close();
    server.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
