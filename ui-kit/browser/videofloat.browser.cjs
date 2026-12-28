// The player over the page in real browsers (Chromium, Firefox, WebKit): the example page `videofloat/` is built with
// Vite, served with a strict CSP that lets the page play its own blobs, and checked: a place in the text opens the
// player at its second, a key typed on the focused video acts once (the browsers seek on a focused video themselves),
// no key typed in the player reaches the page, Escape closes it and gives the focus back, the address of the blob is
// given back, and axe finds nothing in light and dark, wide and narrow. jsdom plays nothing and has no layout, so
// `VideoFloat.dom.test.ts` cannot show this. Not part of `pnpm test`: it needs Playwright and axe, which the kit does
// not install.
//
//   node ui-kit/browser/videofloat.browser.cjs [--shots=<folder>]     (from the root of appkit, after `pnpm install` in ui-kit)
//
// `require('playwright')` (or `@playwright/test`) and `require('@axe-core/playwright')` must resolve (a global
// install, or NODE_PATH, such as the node_modules of an app's ui: NODE_PATH=../tasks-desktop/ui/node_modules). A
// browser that is not installed is passed over and named; `--shots` writes a picture of each round into the folder.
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
const CSP = "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; media-src 'self' blob:";
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css' };
const shotsArg = process.argv.find((a) => a.startsWith('--shots='));
const SHOTS = shotsArg ? path.resolve(shotsArg.slice('--shots='.length)) : null;

async function buildPage() {
  const vite = await import(pathToFileURL(path.join(KIT, 'node_modules/vite/dist/node/index.js')).href);
  const plugin = await import(
    pathToFileURL(path.join(KIT, 'node_modules/@sveltejs/vite-plugin-svelte/src/index.js')).href
  );
  const out = fs.mkdtempSync(path.join(os.tmpdir(), 'appkit-videofloat-'));
  await vite.build({
    configFile: false,
    root: path.join(__dirname, 'videofloat'),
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
    // A whole Chrome asks for the icon of the page by itself; the example has none.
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

async function axe(page, what) {
  const result = await new AxeBuilder({ page }).analyze();
  assert.deepEqual(
    result.violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(' ')).join(', ')}`),
    [],
    `${what}: axe`,
  );
}

const time = (page) => page.locator('[data-video]').evaluate((v) => v.currentTime);
/** The recording paused at `seconds`: what a key does is then read off without the clock running on. */
const pausedAt = (page, seconds) =>
  page.locator('[data-video]').evaluate(async (v, s) => {
    v.pause();
    if (v.currentTime !== s) {
      const seeked = new Promise((r) => v.addEventListener('seeked', r, { once: true }));
      v.currentTime = s;
      await seeked;
    }
  }, seconds);
/** A key pressed, and the place of the recording once the browser has done all it does with it. */
async function after(page, key) {
  await page.keyboard.press(key);
  await page.waitForTimeout(250);
  return time(page);
}

async function round(browser, name, base, scheme, width) {
  const what = `${name}, ${scheme}, ${width} px`;
  const context = await browser.newContext({ viewport: { width, height: 720 }, colorScheme: scheme });
  const page = await context.newPage();
  const problems = [];
  page.on('console', (m) => {
    if (m.type() === 'error') problems.push(m.text());
  });
  page.on('pageerror', (e) => problems.push(String(e)));
  page.on('response', (r) => {
    if (r.status() >= 400) problems.push(`${r.status()} ${new URL(r.url()).pathname}`);
  });
  await page.addInitScript(() => {
    document.addEventListener('securitypolicyviolation', (e) => console.error(`csp ${e.violatedDirective}`));
  });
  await page.goto(base);
  // A place in the text opens the player at its second; the page stays usable.
  const float = page.locator('[data-video-float]');
  await page.locator('#stamp').click();
  await assert.doesNotReject(float.locator('[data-video]').waitFor({ state: 'visible' }), `${what}: the player opens`);
  // The recording loads, or the browser says that it cannot play it (a build without the decoders of the system, as
  // Playwright's WebKit on Windows): that is said and is no round. Anything else that keeps it from loading is red.
  const state = await page
    .waitForFunction(() => {
      const v = document.querySelector('[data-video]');
      if (v.error) return `error ${v.error.code}`;
      return v.readyState >= 1 ? 'loaded' : false;
    })
    .then((h) => h.jsonValue());
  if (state !== 'loaded') {
    await context.close();
    console.log(`n/a ${what}: the browser cannot play the recording (${state})`);
    return false;
  }
  await page.waitForFunction(() => document.querySelector('[data-video]').currentTime >= 312);
  assert.ok((await time(page)) < 320, `${what}: opens at the second of the place`);
  assert.equal(await float.evaluate((d) => d.matches(':modal')), false, `${what}: does not block the page`);
  await page.locator('#notes').fill('still usable');
  assert.equal(await page.locator('#notes').inputValue(), 'still usable');

  // In a narrow window it is a sheet at the lower edge, as wide as the window, with nothing off to the side.
  const box = await float.boundingBox();
  if (width <= 640) {
    assert.equal(Math.round(box.x), 0, `${what}: the sheet begins at the left edge`);
    assert.equal(Math.round(box.width), width, `${what}: the sheet is as wide as the window`);
    assert.equal(Math.round(box.y + box.height), 720, `${what}: the sheet lies at the lower edge`);
  } else {
    assert.ok(box.x >= 0 && box.x + box.width <= width && box.y >= 0 && box.y + box.height <= 720, `${what}: inside the window`);
  }
  assert.ok(
    await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth),
    `${what}: no sideways scroll`,
  );
  await axe(page, what);
  if (SHOTS) await page.screenshot({ path: path.join(SHOTS, `videofloat-${name}-${scheme}-${width}.png`) });

  // A key on the focused video acts once. The browsers seek on a focused video themselves: twice would be 10 s.
  await page.evaluate(() => {
    window.pageKeys.length = 0;
  });
  await float.locator('[data-video]').focus();
  await pausedAt(page, 100);
  assert.equal(await after(page, 'ArrowRight'), 105, `${what}: ArrowRight leads 5 s, once`);
  assert.equal(await after(page, 'ArrowLeft'), 100, `${what}: ArrowLeft leads 5 s back, once`);
  assert.equal(await after(page, 'Shift+ArrowRight'), 130, `${what}: Shift+ArrowRight leads 30 s, once`);
  assert.equal(await after(page, 'PageDown'), 300, `${what}: Page Down leads to the next chapter`);
  assert.equal(await after(page, 'PageUp'), 90, `${what}: Page Up leads to the chapter before`);
  assert.equal(await after(page, 'Home'), 0, `${what}: Home leads to the start`);
  // Space plays and pauses once: twice would leave it as it was.
  assert.equal(await float.locator('[data-video]').evaluate((v) => v.paused), true);
  await page.keyboard.press('Space');
  await page.waitForTimeout(250);
  assert.equal(await float.locator('[data-video]').evaluate((v) => v.paused), false, `${what}: Space plays, once`);
  await page.keyboard.press('Space');
  await page.waitForTimeout(250);
  assert.equal(await float.locator('[data-video]').evaluate((v) => v.paused), true, `${what}: Space pauses, once`);
  // A letter typed in the player is no shortcut of the page.
  await page.keyboard.press('n');
  assert.deepEqual(await page.evaluate(() => window.pageKeys), [], `${what}: no key of the player reaches the page`);

  // The chapters: the running one is marked, a press leads to its start.
  await float.locator('[data-video-chapters] button', { hasText: 'The plan' }).click();
  await page.waitForFunction(() => document.querySelector('[data-video]').currentTime === 90);
  assert.equal(
    await float.locator('[data-video-chapters] button[aria-current="true"]').innerText().then((t) => t.replace(/\s+/g, ' ').trim()),
    '01:30 The plan',
    `${what}: the running chapter`,
  );

  // The second of the recording goes to the page as a link.
  await float.locator('[data-video-stamp]').click();
  assert.equal(await page.locator('#said').innerText(), '[01:30](assets/videos/weekly.webm#t=90)');

  // Another place while it is open leads there; Escape closes it, gives the focus back and the blob with it.
  await page.locator('#late').click();
  await page.waitForFunction(() => document.querySelector('[data-video]').currentTime >= 420);
  assert.notEqual(await page.evaluate(() => window.holder.url), null);
  // The same place once more, after somebody listened on: it leads there again.
  await page.evaluate(() => {
    document.querySelector('[data-video]').currentTime = 500;
  });
  await page.locator('#late').click();
  await page.waitForFunction(() => {
    const at = document.querySelector('[data-video]').currentTime;
    return at >= 420 && at < 440;
  });
  await float.locator('[data-video]').focus();
  await page.keyboard.press('Escape');
  await float.waitFor({ state: 'hidden' });
  assert.equal(await page.evaluate(() => document.activeElement?.id), 'late', `${what}: the focus goes back`);
  // The app hears of the closing with the dialog's `close` event, which comes a moment after the key.
  await assert.doesNotReject(
    page.waitForFunction(() => window.holder.url === null, null, { timeout: 5000 }),
    `${what}: the blob is given back`,
  );
  assert.equal(await page.locator('[data-video]').count(), 0, `${what}: nothing of the recording stays in the page`);

  assert.deepEqual(problems, [], `${what}: console`);
  await context.close();
  console.log(`ok  ${what}`);
  return true;
}

/**
 * The player in a window of its own, where the browser opens one: under the same strict policy, with the look of the
 * page, at the second it was at, and back again. False when the browser has none.
 */
async function ownWindow(browser, name, base, scheme) {
  const what = `${name}, ${scheme}, own window`;
  const context = await browser.newContext({ viewport: { width: 1000, height: 720 }, colorScheme: scheme });
  const page = await context.newPage();
  const problems = [];
  const listen = (p) => {
    p.on('console', (m) => {
      if (m.type() === 'error') problems.push(m.text());
    });
    p.on('pageerror', (e) => problems.push(String(e)));
  };
  listen(page);
  await page.goto(base);
  await page.locator('#stamp').click();
  await page.waitForFunction(() => document.querySelector('[data-video]').currentTime >= 312);
  const button = page.locator('[data-video-own-window]');
  if ((await button.count()) === 0) {
    await context.close();
    console.log(`n/a ${what}: the browser has none, and the player offers none`);
    return false;
  }
  const opened = context.waitForEvent('page', { timeout: 5000 }).catch(() => null);
  await button.click();
  const own = await opened;
  if (!own) {
    await context.close();
    console.log(`n/a ${what}: the browser opened none here`);
    return false;
  }
  listen(own);
  await own.waitForFunction(() => {
    const at = document.querySelector('[data-video]')?.currentTime ?? 0;
    return at >= 312 && at < 330;
  });
  await page.locator('[data-video-away]').waitFor({ state: 'visible' });
  const look = (p, at) => p.locator(at).first().evaluate((e) => ({ color: getComputedStyle(e).color, border: getComputedStyle(e).borderRadius }));
  assert.deepEqual(await look(own, '[data-video-stamp]'), await look(page, '[data-video-back]'), `${what}: the look of the page`);
  await own.locator('[data-video-chapters] button', { hasText: 'Open questions' }).click();
  await own.locator('[data-video-stamp]').click();
  assert.match(await page.locator('#said').innerText(), /#t=30\d\)$/, `${what}: its button reaches the page`);
  if (SHOTS) {
    await own.screenshot({ path: path.join(SHOTS, `videofloat-${name}-${scheme}-own.png`) });
    await page.screenshot({ path: path.join(SHOTS, `videofloat-${name}-${scheme}-away.png`) });
  }
  await axe(page, what);
  await page.locator('[data-video-back]').click();
  await page.waitForFunction(() => {
    const at = document.querySelector('[data-video]')?.currentTime ?? 0;
    return at >= 300 && at < 330;
  });
  assert.equal(own.isClosed() || (await own.waitForEvent('close', { timeout: 5000 }).then(() => true)), true);
  assert.deepEqual(problems, [], `${what}: console`);
  await context.close();
  console.log(`ok  ${what}`);
  return true;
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
        // Chromium: the one Playwright brings, else the Chrome of the machine.
        browser = await playwright[name].launch().catch((e) => {
          if (name !== 'chromium') throw e;
          return playwright.chromium.launch({ channel: 'chrome' });
        });
      } catch (e) {
        console.log(`n/a ${name}: not installed (${String(e).split('\n')[0]})`);
        continue;
      }
      try {
        for (const scheme of ['light', 'dark']) {
          for (const width of [1000, 380]) if (await round(browser, name, base, scheme, width)) ran += 1;
          await ownWindow(browser, name, base, scheme);
        }
      } finally {
        await browser.close();
      }
    }
  } finally {
    server.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
  if (ran === 0) throw new Error('no browser ran');
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
