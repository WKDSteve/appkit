// The panel "Machines" in real browsers (Chromium, Firefox, WebKit): the example page `pool/` is built with Vite,
// served with a strict CSP and checked: one card below the other in a narrow window and several beside each other in a
// wide one, nothing off to the side, the button reached and pressed with the keyboard and keeping the focus, a target
// for a finger, and axe (with the contrast, which jsdom cannot measure) in light and dark. Not part of `pnpm test`: it
// needs Playwright and axe, which the kit does not install.
//
//   node ui-kit/browser/pool.browser.cjs [--shots=<folder>]     (from the root of appkit, after `pnpm install` in ui-kit)
//
// `require('playwright')` (or `@playwright/test`) and `require('@axe-core/playwright')` must resolve (a global
// install, or NODE_PATH, such as the node_modules of an app's ui). A browser that is not installed is passed over and
// named; `--shots` writes a picture of each round into the folder.
'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { AxeBuilder } = require('@axe-core/playwright');

function loadPlaywright() {
  try {
    return require('playwright');
  } catch {
    return require('@playwright/test');
  }
}
const playwright = loadPlaywright();

const KIT = path.join(__dirname, '..');
const CSP = "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:";
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css' };
const shotsArg = process.argv.find((a) => a.startsWith('--shots='));
const SHOTS = shotsArg ? path.resolve(shotsArg.slice('--shots='.length)) : null;

async function buildPage() {
  const vite = await import(pathToFileURL(path.join(KIT, 'node_modules/vite/dist/node/index.js')).href);
  const plugin = await import(
    pathToFileURL(path.join(KIT, 'node_modules/@sveltejs/vite-plugin-svelte/src/index.js')).href
  );
  const out = fs.mkdtempSync(path.join(os.tmpdir(), 'appkit-pool-'));
  await vite.build({
    configFile: false,
    root: path.join(__dirname, 'pool'),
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
    if (name === 'favicon.ico') {
      res.writeHead(204).end();
      return;
    }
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

/** One page: `say` is what the route answers, `touch` a phone. */
async function round(browser, name, base, { scheme, width, lang, say = 'ok', touch = false }) {
  const what = `${name}-${say}-${lang}-${scheme}-${width}`;
  const context = await browser.newContext({
    viewport: { width, height: 800 },
    colorScheme: scheme,
    ...(touch ? { hasTouch: true, isMobile: true } : {}),
  });
  const page = await context.newPage();
  const problems = [];
  page.on('console', (m) => {
    if (m.type() === 'error') problems.push(m.text());
  });
  page.on('pageerror', (e) => problems.push(String(e)));
  await page.addInitScript(() => {
    document.addEventListener('securitypolicyviolation', (e) => console.error(`csp ${e.violatedDirective}`));
  });
  await page.goto(`${base}?lang=${lang}&say=${say}`);
  await page.locator('[data-pool]:not([data-status="loading"])').waitFor();

  const cards = page.locator('[data-machine]');
  assert.equal(await cards.count(), say === 'empty' ? 0 : 5, `${what}: the machines`);
  if (say !== 'empty') {
    const [one, two] = [await cards.nth(0).boundingBox(), await cards.nth(1).boundingBox()];
    if (width < 600) assert.ok(two.y >= one.y + one.height, `${what}: one below the other`);
    else assert.ok(two.x >= one.x + one.width, `${what}: beside each other`);
  }
  assert.ok(
    await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth),
    `${what}: no sideways scroll`,
  );
  const button = page.locator('[data-pool-refresh]');
  const height = (await button.boundingBox()).height;
  assert.ok(height >= (touch ? 44 : 24), `${what}: the button is a target (${height} px)`);

  // The keyboard: the button is the first stop, a press asks once more and leaves the focus there; the next stop is
  // what comes after the panel (nothing else in it takes the focus). WebKit walks no links with Tab by itself.
  if (!touch) {
    await page.keyboard.press('Tab');
    assert.ok(await button.evaluate((b) => b === document.activeElement), `${what}: Tab reaches the button`);
    await page.keyboard.press('Enter');
    await page.waitForFunction(() => window.asked.length === 2);
    assert.deepEqual(await page.evaluate(() => window.asked), [false, true], `${what}: read again`);
    assert.ok(await button.evaluate((b) => b === document.activeElement), `${what}: the focus stays`);
    if (name !== 'webkit') {
      await page.keyboard.press('Tab');
      assert.equal(await page.evaluate(() => document.activeElement?.id), 'after', `${what}: Tab leaves the panel`);
    }
  }
  const result = await new AxeBuilder({ page }).analyze();
  assert.deepEqual(
    result.violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(' ')).join(', ')}`),
    [],
    `${what}: axe`,
  );
  assert.deepEqual(problems, [], `${what}: console`);
  // Last: Playwright puts a style of its own into the page for a picture, which WebKit reports as refused by the CSP.
  if (SHOTS) {
    await page.screenshot({ path: path.join(SHOTS, `pool-${what}.png`), fullPage: true });
    if (!touch && name !== 'webkit') {
      await page.keyboard.press('Shift+Tab');
      await page.screenshot({ path: path.join(SHOTS, `pool-${what}-focus.png`), fullPage: true });
    }
  }
  await context.close();
  console.log(`ok  ${what}`);
}

(async () => {
  if (SHOTS) fs.mkdirSync(SHOTS, { recursive: true });
  const dir = await buildPage();
  const server = await serve(dir);
  const base = `http://127.0.0.1:${server.address().port}/`;
  let ran = 0;
  try {
    for (const name of ['chromium', 'firefox', 'webkit']) {
      let browser;
      try {
        browser = await playwright[name].launch();
      } catch (error) {
        console.log(`n/a ${name}: ${String(error).split('\n')[0]}`);
        continue;
      }
      try {
        for (const scheme of ['light', 'dark']) {
          await round(browser, name, base, { scheme, width: 1000, lang: 'en' });
          await round(browser, name, base, { scheme, width: 360, lang: 'de' });
          await round(browser, name, base, { scheme, width: 1000, lang: 'de', say: 'stale' });
        }
        await round(browser, name, base, { scheme: 'light', width: 360, lang: 'de', say: 'empty' });
        await round(browser, name, base, { scheme: 'light', width: 1000, lang: 'de', say: 'strange' });
        // Firefox has no `isMobile` in Playwright.
        if (name !== 'firefox') await round(browser, name, base, { scheme: 'dark', width: 360, lang: 'de', touch: true, say: 'stale' });
        ran += 1;
      } finally {
        await browser.close();
      }
    }
  } finally {
    server.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
  assert.ok(ran > 0, 'no browser ran');
})().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
