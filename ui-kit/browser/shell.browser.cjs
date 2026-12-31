// The shell in a real browser (Chromium): the example page `shell/` is built with Vite, served with a strict CSP, and
// checked in light and dark in its three forms: which surface stands where, the panels beside or over the content, what
// is remembered over a reload, F6, the focus, the splitters, the tab strip, the status bar, and axe without a finding. jsdom has no layout and no container queries,
// so `Shell.dom.svelte.test.ts` cannot show this. Not part of `pnpm test`: it needs Playwright and axe, which the kit does not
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
  if (off.length === 0) assert.deepEqual(await page.evaluate(checkFrame), [], `${what}: the frame`);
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
  const wider = await page.evaluate(measure.slide, '.kit-shell-aside');
  assert.ok(wider !== null, `${what}: the panel slides in`);
  assert.ok(wider <= 0, `${what}: the page is ${wider} px wider than the window while the panel slides in`);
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

const width = async (page, name) => (await places(page))[name].w;
const attribute = (page, selector, name) => page.locator(selector).getAttribute(name);

/** The width of a panel: dragged, by the keys, by the buttons; inside its limits, kept, and given back. */
async function splitters(page, what) {
  await page.locator('[data-entry="3"]').click();
  for (const [name, sign] of [['side', 1], ['aside', -1]]) {
    const on = `[data-surface="${name}"] [role="separator"]`;
    const before = await width(page, name);
    const at = await page.locator(on).boundingBox();
    const [x, y] = [at.x + at.width / 2, at.y + 300];
    await page.mouse.move(x, y);
    await page.mouse.down();
    await page.mouse.move(x + sign * 20, y, { steps: 3 });
    await page.mouse.move(x + sign * 50, y, { steps: 3 });
    near(await width(page, name), before + 50, `${what}, ${name}: the panel follows the drag`);
    await page.mouse.up();
    near(await width(page, name), before + 50, `${what}, ${name}: and stays`);
    assert.equal(Number(await attribute(page, on, 'aria-valuenow')), Math.round(before + 50), `${what}, ${name}: the value`);
    await page.locator(on).focus();
    await page.keyboard.press(sign === 1 ? 'ArrowLeft' : 'ArrowRight');
    near(await width(page, name), before + 34, `${what}, ${name}: a step back by the keyboard`);
    await page.locator(`[data-shell-size="${name}-wider"]`).click();
    near(await width(page, name), before + 50, `${what}, ${name}: a step by the button`);
    await page.keyboard.press('Escape');
  }
  const kept = await width(page, 'side');
  await page.reload();
  near(await width(page, 'side'), kept, `${what}: the width after a reload`);
  const side = '[data-surface="side"] [role="separator"]';
  // The shell caps a panel below its largest width when the content would get too little: the value is what is seen.
  await page.setViewportSize({ width: 1200, height: 844 });
  await page.locator(side).focus();
  await page.keyboard.press('End');
  near(await width(page, 'side'), 300, `${what}: a quarter of the shell at the most`);
  await page.waitForFunction((s) => document.querySelector(s).getAttribute('aria-valuenow') === '300', side);
  await page.keyboard.press('ArrowLeft');
  near(await width(page, 'side'), 284, `${what}: the next step is seen at once`);
  await page.setViewportSize({ width: FORMS.wide, height: 844 });
  await page.locator(side).dblclick();
  near(await width(page, 'side'), 208, `${what}: a double click gives its own width back`);
  await page.locator(side).focus();
  await page.keyboard.press('Enter');
  await page.waitForFunction(() => document.activeElement?.dataset.shellOpen === 'side');
  await page.keyboard.press('Enter');
  await page.waitForFunction(() => document.activeElement?.dataset.shellClose === 'side');
}

const order = (page) => page.evaluate(() => [...document.querySelectorAll('[data-tab]')].map((el) => el.dataset.tab));
/** Pin, drag, scroll, close, and a tab whose thing is gone. */
async function tabs(page, what, shot) {
  for (const n of [1, 2, 4]) {
    await page.locator(`[data-entry="${n}"]`).click();
    await page.locator(`[data-tab-pin="entry-${n}"]`).click();
    await page.waitForFunction((id) => document.activeElement?.dataset.tab === id, `entry-${n}`);
    await page.locator('[data-tab="list"]').click();
  }
  assert.deepEqual(await order(page), ['list', 'board', 'inbox', 'entry-1', 'entry-2', 'entry-4'], `${what}: pinned`);
  const from = await page.locator('[data-tab="entry-4"]').boundingBox();
  const to = await page.locator('[data-tab="entry-1"]').boundingBox();
  await page.mouse.move(from.x + 15, from.y + 12);
  await page.mouse.down();
  await page.mouse.move(from.x - 10, from.y + 12, { steps: 3 });
  await page.mouse.move(to.x + 5, to.y + 12, { steps: 5 });
  await page.mouse.up();
  const dragged = ['list', 'board', 'inbox', 'entry-4', 'entry-1', 'entry-2'];
  assert.deepEqual(await order(page), dragged, `${what}: dragged`);
  assert.equal(await attribute(page, '[data-tab="list"]', 'aria-selected'), 'true', `${what}: the drag opened nothing`);
  await page.reload();
  assert.deepEqual(await order(page), dragged, `${what}: after a reload`);
  await page.locator('[data-tab="entry-1"]').click();
  await page.locator('.kit-tab-gone').waitFor();
  await axe(page, `${what}, a thing that is gone`);
  await shot('tabs');

  // Too narrow for the strip: one line that scrolls, the open tab seen, "More" and the buttons of the view beside it.
  await page.evaluate(() => (document.getElementById('app').dataset.box = 'narrow'));
  await page.waitForFunction(() => window.shell.width === 'narrow');
  await page.locator('[data-tab="list"]').focus();
  await page.keyboard.press('End');
  await page.keyboard.press('Enter');
  const seen = async (id) => {
    const list = await page.locator('[role="tablist"]').boundingBox();
    const tab = await page.locator(`[data-tab="${id}"]`).boundingBox();
    return tab.x >= list.x - 1 && tab.x + tab.width <= list.x + list.width + 1;
  };
  assert.ok(await seen('entry-2'), `${what}: the open tab is seen`);
  assert.ok(!(await seen('list')), `${what}: and the strip scrolled for it`);
  assert.ok(await page.getByRole('button', { name: 'Export' }).isVisible(), `${what}: the buttons of the view stay`);
  await page.keyboard.press('Home');
  assert.ok(await seen('list'), `${what}: the tab with the focus is seen`);
  await page.locator('[data-pop="tabs"] button').first().click();
  await page.locator('.kit-pop-box.placed').waitFor();
  await axe(page, `${what}, more`);
  await shot('tabs-more');
  await page.getByRole('button', { name: 'Move right: Entry 4' }).click();
  assert.deepEqual((await order(page)).slice(3), ['entry-1', 'entry-4', 'entry-2'], `${what}: moved by a press`);
  assert.ok(await page.locator('.kit-pop-box.placed').isVisible(), `${what}: and the list stays open`);
  await page.getByRole('button', { name: 'Close tab: Entry 1' }).click();
  assert.deepEqual((await order(page)).slice(3), ['entry-4', 'entry-2'], `${what}: closed by a press`);
  await page.waitForFunction(() => document.activeElement?.dataset.tab === 'entry-4');
  await page.evaluate(() => delete document.getElementById('app').dataset.box);
  await page.waitForFunction(() => window.shell.width === 'wide');
}

/** The popover of a field: over the bar, inside the window, closed by Escape alone. */
async function status(page, what, shot) {
  const hub = page.locator('[data-status="hub"] button').first();
  const text = await hub.textContent();
  await page.waitForFunction((was) => document.querySelector('[data-status="hub"] button').textContent !== was, text);
  await hub.click();
  await page.locator('[data-status="hub"] .kit-pop-box.placed').waitFor();
  const [bar, box] = [(await places(page)).status, await page.locator('[data-status="hub"] .kit-pop-box').boundingBox()];
  assert.ok(box.y + box.height <= bar.t + 6 && box.y >= 0 && box.x >= 0, `${what}: over its field`);
  await axe(page, what);
  await shot('status');
  await page.keyboard.press('Tab');
  assert.equal(await page.evaluate(() => document.activeElement.id), 'again', `${what}: Tab goes into it`);
  await page.keyboard.press('Escape');
  await page.waitForFunction(() => document.activeElement?.closest('[data-status="hub"]') && document.activeElement.tagName === 'BUTTON');
  assert.equal(await attribute(page, '[data-status="hub"] button', 'aria-expanded'), 'false', `${what}: Escape closes it`);
  await hub.click();
  await page.locator('[data-status="hub"] .kit-pop-box.placed').waitFor();
  await hub.click();
  await page.waitForFunction(() => document.querySelector('[data-status="hub"] button').getAttribute('aria-expanded') === 'false');
  await page.locator('[data-status="help"] button').first().click();
  await page.locator('[data-status="help"] .kit-pop-box.placed').waitFor();
  const right = await page.locator('[data-status="help"] .kit-pop-box').boundingBox();
  assert.ok(right.x + right.width <= FORMS.wide, `${what}: inside the window`);
  await page.mouse.click(700, 400);
  await page.waitForFunction(() => document.querySelector('[data-status="help"] button').getAttribute('aria-expanded') === 'false');

  // Over a drawer: Escape closes the popover and leaves the drawer, the next one closes that.
  await page.evaluate(() => (document.getElementById('app').dataset.box = 'medium'));
  await page.waitForFunction(() => window.shell.width === 'medium');
  await page.evaluate(() => window.shell.set('side', true));
  await hub.click();
  await page.locator('[data-status="hub"] .kit-pop-box.placed').waitFor();
  await page.keyboard.press('Escape');
  assert.equal(await page.evaluate(() => window.shell.drawer), 'side', `${what}: the drawer stays`);
  await page.keyboard.press('Escape');
  assert.equal(await page.evaluate(() => window.shell.drawer), null, `${what}: and goes with the next`);
  await page.evaluate(() => delete document.getElementById('app').dataset.box);
  await page.waitForFunction(() => window.shell.width === 'wide');
}

/** The options: a float as wide as its content, beside which the page goes on; moved, kept, and a sheet when narrow. */
async function options(page, what, shot) {
  const float = page.locator('dialog.options');
  const box = () => float.boundingBox();
  const openIt = async () => {
    await page.locator('[data-rail="options"]').click();
    await page.waitForFunction(() => document.activeElement?.dataset.optionsTab === 'appearance');
  };
  await openIt();
  const first = await box();
  assert.ok(first.width < 480, `${what}: as wide as its content, ${first.width}`);
  await axe(page, what);
  await shot('options');
  await page.locator('#large').check();
  assert.equal(await page.evaluate(() => getComputedStyle(document.getElementById('view')).fontSize), '24px', `${what}: at once`);
  await page.locator('[data-entry="2"]').click();
  assert.equal(await page.evaluate(() => document.activeElement.dataset.entry), '2', `${what}: the page is in use meanwhile`);
  assert.ok(await float.isVisible(), `${what}: and the float stays`);

  await page.mouse.move(first.x + 60, first.y + 15);
  await page.mouse.down();
  await page.mouse.move(first.x + 260, first.y + 95, { steps: 4 });
  await page.mouse.up();
  let now = await box();
  near(now.x, first.x + 200, `${what}: moved by its head`);
  near(now.y, first.y + 80, `${what}: moved by its head`);
  await page.locator('[data-float-move]').focus();
  await page.keyboard.press('ArrowLeft');
  near((await box()).x, now.x - 16, `${what}: moved by the keyboard`);
  now = await box();
  await page.keyboard.press('Escape');
  assert.ok(!(await float.isVisible()), `${what}: Escape closes it`);
  assert.equal(await page.evaluate(() => document.activeElement.dataset.rail), 'options', `${what}: back to its opener`);
  await page.reload();
  await openIt();
  near((await box()).x, now.x, `${what}: the place after a reload`);
  await page.keyboard.press('End');
  await page.waitForFunction(() => document.activeElement?.dataset.optionsTab === 'hub');

  await page.setViewportSize({ width: FORMS.narrow, height: 844 });
  await page.waitForFunction(() => document.querySelector('.options [role="tablist"]').getAttribute('aria-orientation') === 'horizontal');
  now = await box();
  near(now.x, 0, `${what}: a sheet`);
  near(now.width, FORMS.narrow, `${what}: as wide as the window`);
  near(now.y + now.height, 844, `${what}: at its lower edge`);
  await axe(page, `${what}, narrow`);
  await shot('options-narrow');
  await page.keyboard.press('Escape');

  // The options of the view, at the right edge of a window that has little room.
  await page.getByRole('button', { name: 'View options' }).click();
  await page.locator('[data-pop="view-options"] .kit-pop-box.placed').waitFor();
  const pop = await page.locator('[data-pop="view-options"] .kit-pop-box').boundingBox();
  assert.ok(pop.x >= 0 && pop.x + pop.width <= FORMS.narrow && pop.y + pop.height <= 844, `${what}: the view options are seen whole`);
  await page.keyboard.press('Tab');
  assert.equal(await page.evaluate(() => document.activeElement.id), 'zebra', `${what}: and reached by Tab`);
  await axe(page, `${what}, of the view`);
  await page.keyboard.press('Escape');
  await page.setViewportSize({ width: FORMS.wide, height: 844 });
  await page.waitForFunction(() => window.shell.width === 'wide');
}

/** The page of a phone: the bar at the lower edge, and the levels with the way back of the browser. */
async function phone(browser, base, scheme) {
  const context = await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true, colorScheme: scheme });
  const page = await context.newPage();
  const what = `${scheme}, phone`;
  const seen = () => page.evaluate(() => [...document.querySelectorAll('.kit-level')].filter((el) => !el.hidden).map((el) => el.dataset.level).join());
  const at = () => new URL(page.url()).hash;
  await page.goto(`${base}?phone`);
  assert.equal(await page.locator('.kit-bottom-bar > li').count(), 5, `${what}: five targets`);
  for (const target of await page.locator('.kit-bottom-bar .kit-bottom-target:visible').all()) {
    const box = await target.boundingBox();
    assert.ok(box.height >= 48 && box.width >= 48, `${what}: a target for a thumb, ${box.width} x ${box.height}`);
    assert.ok(box.y + box.height <= 844, `${what}: inside the window`);
  }
  await fits(page, what);
  await new AxeBuilder({ page }).analyze().then((r) => assert.deepEqual(r.violations.map((v) => v.id), [], `${what}: axe`));
  const picture = async (name) => {
    if (process.env.SHOTS) await page.screenshot({ path: path.join(process.env.SHOTS, `shell-${name}-${scheme}.png`) });
  };
  await picture('phone');
  await page.locator('[data-pop="bottom"] button').first().tap();
  await page.locator('[data-pop="bottom"] .kit-pop-box.placed').waitFor();
  await picture('phone-more');
  await page.locator('[data-rail="device"]').tap();
  await page.locator('[data-pop="bottom"] .kit-pop-box.placed').waitFor({ state: 'detached' });

  await page.locator('[data-entry="40"]').scrollIntoViewIfNeeded();
  const scrolled = await page.evaluate(() => document.querySelector('[data-level="0"]').scrollTop);
  assert.ok(scrolled > 100, `${what}: the list is scrolled`);
  await page.locator('[data-entry="40"]').tap();
  await page.waitForFunction(() => document.activeElement?.className.includes('kit-level-title'));
  assert.deepEqual([await seen(), at()], ['1', '#entry=40'], `${what}: one level in`);
  const back = await page.locator('[data-level="1"] [data-level-back]').boundingBox();
  assert.ok(back.width >= 48 && back.height >= 48, `${what}: the way back is a target`);
  await page.locator('#note').tap();
  await page.waitForFunction(() => location.hash === '#entry=40&note=1');
  await new AxeBuilder({ page }).analyze().then((r) => assert.deepEqual(r.violations.map((v) => v.id), [], `${what}: axe, two levels in`));
  await picture('phone-level');
  await page.goBack();
  await page.waitForFunction(() => document.activeElement?.id === 'note');
  assert.deepEqual([await seen(), at()], ['1', '#entry=40'], `${what}: the browser goes back`);
  await page.locator('[data-level="1"] [data-level-back]').tap();
  await page.waitForFunction(() => document.activeElement?.dataset.entry === '40');
  assert.deepEqual([await seen(), at()], ['0', ''], `${what}: the button does`);
  near(await page.evaluate(() => document.querySelector('[data-level="0"]').scrollTop), scrolled, `${what}: the list is where it was`);
  await page.goForward();
  await page.waitForFunction(() => location.hash === '#entry=40');
  await page.reload();
  assert.equal(await seen(), '1', `${what}: a reload opens the same level`);

  // Opened by a link, deep: the button leads up, not out of the page.
  const linked = await context.newPage();
  await linked.goto(`${base}?phone#entry=7&note=1`);
  await linked.locator('[data-level="2"] [data-level-back]').tap();
  await linked.waitForFunction(() => location.hash === '#entry=7');
  await linked.locator('[data-level="1"] [data-level-back]').tap();
  await linked.waitForFunction(() => location.hash === '' && !document.querySelector('[data-level="0"]').hidden);
  await context.close();
}

/** An app with one area: no rail in any form, the rest takes its room, and the options are in the header. */
async function oneArea(page, base, what, shot) {
  await page.evaluate(() => localStorage.clear());
  await page.goto(`${base}?areas=one`);
  for (const name of ['wide', 'medium', 'narrow']) {
    await page.setViewportSize({ width: FORMS[name], height: 844 });
    await page.waitForFunction((want) => window.shell.width === want, name);
    const p = await places(page);
    assert.equal(p.rail, undefined, `${what}, ${name}: no rail`);
    near(name === 'wide' ? p.side.l : p.main.l, 0, `${what}, ${name}: its column takes no room`);
    near(p.status.b, 844, `${what}, ${name}: the status bar is the lowest`);
    near(p.main.b, p.status.t, `${what}, ${name}: content, then status bar`);
    await fits(page, `${what}, ${name}`);
    await axe(page, `${what}, ${name}`);
    await shot(`one-area-${name}`);
  }
  await page.setViewportSize({ width: FORMS.wide, height: 844 });
  await page.locator('#open-options').click();
  await page.getByRole('tab', { name: 'Hub and engine' }).click();
  await page.locator('[data-versions-copy]').waitFor();
  await axe(page, `${what}, versions`);
  await shot('one-area-versions');
}

let checkFrame;
let measure;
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
  await splitters(page, `${scheme}, width`);
  await tabs(page, `${scheme}, tabs`, shot);
  await status(page, `${scheme}, status`, shot);
  await options(page, `${scheme}, options`, shot);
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
  await oneArea(page, base, `${scheme}, one area`, shot);
  assert.deepEqual(wrong, [], `${scheme}: no error and nothing the CSP refused`);
  await context.close();
}

(async () => {
  ({ checkFrame } = await import(pathToFileURL(path.join(__dirname, '../src/shell-check.js')).href));
  measure = await import(pathToFileURL(path.join(__dirname, 'measure.mjs')).href);
  const dir = await buildPage();
  const server = await serve(dir);
  const base = `http://127.0.0.1:${server.address().port}/`;
  const browser = await chromium.launch(process.env.CHANNEL ? { channel: process.env.CHANNEL } : {});
  try {
    for (const scheme of ['light', 'dark']) {
      await round(browser, base, scheme);
      await phone(browser, base, scheme);
    }
    console.log('shell: ok (wide, medium, narrow, phone; light and dark)');
  } finally {
    await browser.close();
    server.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
