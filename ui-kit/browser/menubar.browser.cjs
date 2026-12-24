// The submenu of the menu bar in a real browser (Chromium): the example page `menubar/` is built with Vite, served
// with a strict CSP, and checked in light and dark: beside the menu on the right, flipped to the left at the last
// menu, the pointer's corridor, folded open in a narrow window without a sideways scroll, and axe without a finding.
// A second round takes the Popover API away (the fallback where a browser lacks it): the submenu is then a fixed box
// of the page. jsdom has no layout, so `MenuBar.submenu.dom.test.ts` cannot show this. Not part of `pnpm test`: it
// needs Playwright and axe, which the kit does not install.
//
//   node ui-kit/browser/menubar.browser.cjs        (from the root of appkit, after `pnpm install` in ui-kit)
//
// `require('playwright')` (or `@playwright/test`) and `require('@axe-core/playwright')` must resolve (a global
// install, or NODE_PATH, such as the node_modules of an app's ui: NODE_PATH=../tasks-desktop/ui/node_modules).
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
  const out = fs.mkdtempSync(path.join(os.tmpdir(), 'appkit-menubar-'));
  await vite.build({
    configFile: false,
    root: path.join(__dirname, 'menubar'),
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

const box = (page, selector) =>
  page.locator(selector).first().evaluate((el) => {
    const r = el.getBoundingClientRect();
    return { left: r.left, right: r.right, top: r.top, bottom: r.bottom };
  });
const noSideScroll = (page) =>
  page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth);
const activeText = (page) => page.evaluate(() => document.activeElement?.querySelector('.mb-text')?.textContent);

async function axe(page, what) {
  const result = await new AxeBuilder({ page }).analyze();
  assert.deepEqual(
    result.violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(' ')).join(', ')}`),
    [],
    `${what}: axe`,
  );
  // axe 4.14 only calls a scroll box whose items have tabindex -1 "incomplete"; axe 4.13 (an app's) calls it a
  // violation. Either way the box needs a tab stop of its own.
  assert.deepEqual(
    result.incomplete.filter((v) => v.id === 'scrollable-region-focusable').map((v) => v.nodes.length),
    [],
    `${what}: axe scrollable-region-focusable`,
  );
}

/** The menu View open, the focus on its item Lernpläne. */
async function toPlans(page) {
  await page.locator('button.mb-trigger[data-for="view"]').focus();
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('End');
  await page.keyboard.press('ArrowUp');
  assert.equal(await activeText(page), 'Lernpläne');
}

async function round(browser, base, scheme, popover) {
  const what = `${scheme}${popover ? '' : ', no popover'}`;
  // A context of its own: axe opens frames through it.
  const context = await browser.newContext({ viewport: { width: 1000, height: 700 }, colorScheme: scheme });
  const page = await context.newPage();
  const violations = [];
  page.on('console', (m) => {
    if (m.type() === 'error') violations.push(m.text());
  });
  await page.addInitScript(() => {
    document.addEventListener('securitypolicyviolation', (e) => console.error(`csp ${e.violatedDirective}`));
  });
  if (!popover) {
    await page.addInitScript(() => {
      delete HTMLElement.prototype.showPopover;
      delete HTMLElement.prototype.hidePopover;
    });
  }
  await page.goto(base);

  // Beside the menu, on the right; its name says which item inside is checked.
  await toPlans(page);
  const parent = page.getByRole('menuitem', { name: 'Lernpläne, aktuell: Kompetenzkarte' });
  assert.equal(await parent.getAttribute('aria-expanded'), 'false');
  await page.keyboard.press('ArrowRight');
  assert.equal(await activeText(page), 'Kompetenzkarte');
  assert.equal(await parent.getAttribute('aria-expanded'), 'true');
  const sub = page.getByRole('menu', { name: 'Lernpläne' });
  assert.equal(await sub.getAttribute('data-side'), 'right');
  const p = await box(page, '[data-sub-for]:is([aria-expanded="true"])');
  const s = await box(page, '[data-sub]');
  assert.ok(s.left >= p.right - 2, `${what}: beside its item (${s.left} / ${p.right})`);
  assert.ok(Math.abs(s.top - p.top) < 12, `${what}: level with its item (${s.top} / ${p.top})`);
  assert.ok(await sub.isVisible(), `${what}: the submenu is seen`);
  assert.ok(await noSideScroll(page), `${what}: no sideways scroll`);
  await axe(page, `${what}, submenu beside`);
  await page.keyboard.press('ArrowDown');
  assert.equal(await activeText(page), 'Lernpfade');
  await page.keyboard.press('Escape');
  assert.equal(await activeText(page), 'Lernpläne');
  assert.equal(await page.locator('[data-sub]').count(), 0);
  await page.keyboard.press('Escape');
  assert.equal(await page.locator('[data-menu]').count(), 0);

  // The last menu: no room on the right, so on the left.
  await page.setViewportSize({ width: 700, height: 700 });
  await page.locator('#bar').evaluate((el) => el.classList.add('end'));
  await page.locator('button.mb-trigger[data-for="options"]').focus();
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('End');
  await page.keyboard.press('ArrowRight');
  assert.equal(await activeText(page), 'Deutsch');
  const left = page.getByRole('menu', { name: 'Sprache' });
  assert.equal(await left.getAttribute('data-side'), 'left');
  const lp = await box(page, '[data-sub-for]:is([aria-expanded="true"])');
  const ls = await box(page, '[data-sub]');
  assert.ok(ls.right <= lp.left + 2, `${what}: left of its item (${ls.right} / ${lp.left})`);
  assert.ok(ls.left >= 0, `${what}: inside the window`);
  assert.ok(await noSideScroll(page), `${what}: no sideways scroll on the left`);
  // Not clipped by the menu it belongs to: its first item is what the window shows at its place.
  const seen = await page.evaluate(() => {
    const first = document.querySelector('[data-sub] .mb-item');
    const r = first.getBoundingClientRect();
    return document.elementFromPoint(r.left + 6, r.top + r.height / 2)?.closest('.mb-item') === first;
  });
  assert.ok(seen, `${what}: the submenu on the left is not clipped`);
  await axe(page, `${what}, submenu on the left`);
  await page.keyboard.press('Escape');
  await page.keyboard.press('Escape');
  await page.locator('#bar').evaluate((el) => el.classList.remove('end'));

  // The pointer: a rest opens; on the way there over a neighbour it stays; straight down to a neighbour it closes.
  await page.setViewportSize({ width: 1000, height: 700 });
  await page.locator('button.mb-trigger[data-for="view"]').click();
  const pb = await box(page, '[data-sub-for]');
  const cx = (pb.left + pb.right) / 2;
  const cy = (pb.top + pb.bottom) / 2;
  await page.mouse.move(cx, cy - 4);
  await page.mouse.move(cx, cy);
  await page.waitForTimeout(400);
  assert.equal(await page.locator('[data-sub]').count(), 1, `${what}: a rest opens it`);
  const sb = await box(page, '[data-sub]');
  const nb = await box(page, '.mb-item >> text=Als Markdown');
  const below = Math.min(nb.top + 2, (pb.bottom + nb.bottom) / 2);
  // Toward the bottom of the submenu, over the gap and the next item.
  const steps = 12;
  const tx = sb.left + 4;
  const ty = Math.max(sb.bottom - 4, below + 4);
  for (let i = 1; i <= steps; i++) {
    await page.mouse.move(pb.right - 20 + ((tx - pb.right + 20) * i) / steps, cy + ((ty - cy) * i) / steps);
  }
  await page.mouse.move(sb.left + 20, sb.top + 10);
  await page.waitForTimeout(500);
  assert.equal(await page.locator('[data-sub]').count(), 1, `${what}: on its way it stays`);
  await page.mouse.move(cx, cy);
  await page.mouse.move(cx - 30, nb.top + 4, { steps: 4 });
  await page.waitForTimeout(50);
  assert.equal(await page.locator('[data-sub]').count(), 0, `${what}: straight to a neighbour it closes`);
  await page.keyboard.press('Escape');

  // A narrow window: folded open inside the menu, no sideways scroll, in the window.
  await page.setViewportSize({ width: 380, height: 700 });
  await toPlans(page);
  await page.keyboard.press('ArrowRight');
  assert.equal(await activeText(page), 'Kompetenzkarte');
  const fold = page.locator('[data-menu="view"] [data-sub]');
  assert.equal(await fold.count(), 1, `${what}: folded inside the menu`);
  assert.equal(await page.locator('[data-sub-for] .mb-arrow').first().textContent(), '▾');
  assert.ok(await noSideScroll(page), `${what}: no sideways scroll when narrow`);
  const inside = await page.locator('[data-menu="view"]').evaluate((el) => el.scrollWidth <= el.clientWidth);
  assert.ok(inside, `${what}: the menu does not scroll sideways`);
  const fb = await box(page, '[data-menu="view"] [data-sub]');
  assert.ok(fb.right <= 380 && fb.left >= 0, `${what}: the folded list is in the window`);
  await axe(page, `${what}, folded`);
  await page.keyboard.press('ArrowLeft');
  assert.equal(await activeText(page), 'Lernpläne');

  assert.deepEqual(violations, [], `${what}: console errors or CSP violations`);
  await context.close();
  console.log(`ok  ${what}`);
}

/**
 * A menu taller than the window scrolls inside its popup. The scrolling box must be reachable by keyboard (axe
 * `scrollable-region-focusable`), and the arrow keys must scroll the item with the focus into view, down to the last.
 */
async function longMenu(browser, base, scheme, popover) {
  const what = `${scheme}${popover ? '' : ', no popover'}, long menu`;
  const context = await browser.newContext({ viewport: { width: 1000, height: 300 }, colorScheme: scheme });
  const page = await context.newPage();
  if (!popover) {
    await page.addInitScript(() => {
      delete HTMLElement.prototype.showPopover;
      delete HTMLElement.prototype.hidePopover;
    });
  }
  await page.goto(base);
  // Opened by a click, as in an app: the focus stays on the title, no item has it yet.
  await page.locator('button.mb-trigger[data-for="long"]').click();
  const popup = page.locator('[data-menu="long"]');
  const scrolls = await popup.evaluate((el) => el.scrollHeight > el.clientHeight);
  assert.ok(scrolls, `${what}: the popup scrolls in a low window`);
  await axe(page, `${what}, open`);
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('End');
  assert.equal(await activeText(page), 'Eintrag 30');
  const inView = await page.evaluate(() => {
    const item = document.activeElement.getBoundingClientRect();
    const box = document.activeElement.closest('[data-menu]').getBoundingClientRect();
    return item.top >= box.top - 1 && item.bottom <= box.bottom + 1;
  });
  assert.ok(inView, `${what}: the last item is scrolled into view`);
  await axe(page, `${what}, at the end`);
  await context.close();
  console.log(`ok  ${what}`);
}

/**
 * Other items come while the menu and its submenu are open: the submenu stays open beside its item and on top, the
 * focus stays in it, and once its item is gone the focus goes to the title and the menu stays open.
 */
async function changes(browser, base, popover) {
  const what = `items change${popover ? '' : ', no popover'}`;
  const context = await browser.newContext({ viewport: { width: 1000, height: 700 } });
  const page = await context.newPage();
  if (!popover) {
    await page.addInitScript(() => {
      delete HTMLElement.prototype.showPopover;
      delete HTMLElement.prototype.hidePopover;
    });
  }
  await page.goto(base);
  await toPlans(page);
  await page.keyboard.press('ArrowRight');
  await page.keyboard.press('ArrowDown');
  assert.equal(await activeText(page), 'Lernpfade');
  const before = await box(page, '[data-sub-for]');
  for (const how of ['more', 'moved']) {
    await page.evaluate((h) => window.changeView(h), how);
    const p = await box(page, '[data-sub-for]');
    const s = await box(page, '[data-sub]');
    assert.ok(Math.abs(p.top - before.top) > 20, `${what}, ${how}: the item stands elsewhere`);
    assert.ok(Math.abs(s.top - p.top) < 12, `${what}, ${how}: the submenu is level with its item (${s.top} / ${p.top})`);
    assert.equal(await activeText(page), 'Lernpfade', `${what}, ${how}: the focus`);
    const seen = await page.evaluate(() => {
      const first = document.querySelector('[data-sub] .mb-item');
      const r = first.getBoundingClientRect();
      return document.elementFromPoint(r.left + 6, r.top + r.height / 2)?.closest('.mb-item') === first;
    });
    assert.ok(seen, `${what}, ${how}: the submenu is on top`);
  }
  await page.evaluate(() => window.changeView('less'));
  assert.equal(await page.locator('[data-sub]').count(), 0, `${what}: the submenu goes with its item`);
  assert.equal(await page.locator('[data-menu="view"]').count(), 1, `${what}: the menu stays open`);
  assert.equal(await page.evaluate(() => document.activeElement?.dataset.for), 'view', `${what}: the focus on the title`);
  await page.keyboard.press('ArrowDown');
  assert.equal(await activeText(page), 'Heute');
  await context.close();
  console.log(`ok  ${what}`);
}

/**
 * The hint of an entry of an open menu: read whole (every corner and the middle is the hint, not the menu or a
 * submenu), in the window, and over no entry of an open menu; with the keyboard and with the pointer.
 */
async function hints(browser, base, popover) {
  const context = await browser.newContext({ viewport: { width: 1100, height: 640 } });
  const page = await context.newPage();
  if (!popover) {
    await page.addInitScript(() => {
      delete HTMLElement.prototype.showPopover;
      delete HTMLElement.prototype.hidePopover;
    });
  }
  await page.goto(base);
  // The page around the menu is full of controls, as in tasks-desktop: they are no reason to stay on the menu.
  await page.evaluate(() => {
    const field = document.createElement('textarea');
    field.setAttribute('aria-label', 'Suche');
    Object.assign(field.style, { position: 'fixed', left: '0', top: '60px', width: '100vw', height: '70vh' });
    document.querySelector('main').append(field);
  });
  const readable = async (name, side) => {
    const what = `hint${popover ? '' : ', no popover'}, ${name}`;
    const r = await page.evaluate(() => {
      const tip = document.getElementById('hint-tip');
      // A hint that lets the pointer through is not found by a hit test: for the look at it, it is not let through.
      const through = tip.style.pointerEvents;
      tip.style.pointerEvents = 'auto';
      const t = tip.getBoundingClientRect();
      const m = 8;
      const spots = [
        [t.left + m, t.top + m],
        [t.right - m, t.top + m],
        [t.left + m, t.bottom - m],
        [t.right - m, t.bottom - m],
        [(t.left + t.right) / 2, (t.top + t.bottom) / 2],
      ];
      const under = spots
        .map(([x, y]) => document.elementFromPoint(x, y))
        .filter((e) => !tip.contains(e))
        .map((e) => `${e?.tagName}.${e?.className}`);
      tip.style.pointerEvents = through;
      const covered = [...document.querySelectorAll('[role="menu"] .mb-item')]
        .filter((el) => {
          const b = el.getBoundingClientRect();
          return b.left < t.right && t.left < b.right && b.top < t.bottom && t.top < b.bottom;
        })
        .map((el) => el.textContent.trim());
      const box = document.activeElement?.closest('[role="menu"]')?.getBoundingClientRect();
      const inside = t.left >= 0 && t.top >= 0 && t.right <= innerWidth && t.bottom <= innerHeight;
      return { hidden: tip.hidden, text: tip.textContent, under, covered, inside, left: t.left, right: t.right, top: t.top, box };
    });
    assert.equal(r.hidden, false, `${what}: shown`);
    assert.deepEqual(r.under, [], `${what}: something lies over it`);
    if (side === 'over') assert.ok(r.covered.length > 0, `${what}: there is no other room`);
    else assert.deepEqual(r.covered, [], `${what}: it covers entries`);
    assert.ok(r.inside, `${what}: in the window`);
    if (side === 'right') assert.ok(r.left >= r.box.right, `${what}: right of the menu`);
    if (side === 'left') assert.ok(r.right <= r.box.left, `${what}: left of the menu`);
    if (side === 'below') assert.ok(r.top >= r.box.bottom, `${what}: below the menu`);
    return r.text;
  };
  const gone = async () => assert.equal(await page.locator('#hint-tip').isVisible(), false);

  // The keyboard: the first entry, one in the middle, one of the submenu.
  await page.locator('button.mb-trigger[data-for="view"]').focus();
  await page.keyboard.press('ArrowDown');
  assert.match(await readable('Heute, keyboard', 'right'), /g h$/);
  await page.keyboard.press('ArrowDown');
  await gone();
  await page.keyboard.press('ArrowDown');
  assert.match(await readable('Board, keyboard', 'right'), /g b$/);
  await axe(page, `hint of an entry${popover ? '' : ', no popover'}`);
  // Escape closes the menu, and the hint goes with its entry.
  await page.keyboard.press('Escape');
  await gone();
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('End');
  await page.keyboard.press('ArrowUp');
  await readable('Lernpläne, keyboard', 'right');
  await page.keyboard.press('ArrowRight');
  assert.equal(await activeText(page), 'Kompetenzkarte');
  assert.match(await readable('Kompetenzkarte, keyboard', 'right'), /g m$/);
  await page.keyboard.press('ArrowLeft');
  await page.keyboard.press('Escape');
  await page.keyboard.press('Escape');
  assert.equal(await page.locator('[data-menu]').count(), 0);
  await gone();

  // The pointer, and on it into the hint: it stays.
  await page.locator('button.mb-trigger[data-for="view"]').click();
  const board = await box(page, '.mb-item >> text=Board');
  await page.mouse.move(board.left + 10, board.top + 6);
  await page.mouse.move(board.left + 12, board.top + 8);
  await page.waitForTimeout(450);
  await readable('Board, pointer', null);
  await page.keyboard.press('Escape');
  await page.keyboard.press('Escape');

  // The submenu flies to the left: so does its hint, not over the menu it came from.
  await page.setViewportSize({ width: 1000, height: 640 });
  await page.locator('#bar').evaluate((el) => el.classList.add('end'));
  await page.locator('button.mb-trigger[data-for="options"]').focus();
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('End');
  await page.keyboard.press('ArrowRight');
  await page.keyboard.press('ArrowDown');
  assert.equal(await activeText(page), 'English');
  await readable('English, keyboard', 'left');
  await page.locator('#bar').evaluate((el) => el.classList.remove('end'));
  await page.keyboard.press('Escape');
  await page.keyboard.press('Escape');
  await page.keyboard.press('Escape');

  // A phone: no room at the side, so below the whole menu.
  await page.setViewportSize({ width: 380, height: 700 });
  await page.locator('button.mb-trigger[data-for="view"]').focus();
  await page.keyboard.press('ArrowDown');
  await readable('Heute, phone', 'below');
  await page.keyboard.press('Escape');

  // The menu fills the window: the hint has to lie on it, on top, and lets the pointer through to the entries.
  await page.setViewportSize({ width: 380, height: 240 });
  await page.locator('button.mb-trigger[data-for="view"]').focus();
  await page.keyboard.press('ArrowDown');
  await readable('Heute, no room', 'over');
  assert.equal(await page.locator('#hint-tip').evaluate((el) => el.style.pointerEvents), 'none');
  await context.close();
  console.log(`ok  hint of an entry${popover ? '' : ', no popover'}`);
}

(async () => {
  const dir = await buildPage();
  const server = await serve(dir);
  const base = `http://127.0.0.1:${server.address().port}/`;
  const browser = await chromium.launch();
  try {
    for (const popover of [true, false]) {
      await hints(browser, base, popover);
      await changes(browser, base, popover);
      for (const scheme of ['light', 'dark']) {
        await round(browser, base, scheme, popover);
        await longMenu(browser, base, scheme, popover);
      }
    }
  } finally {
    await browser.close();
    server.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
