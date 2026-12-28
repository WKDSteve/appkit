// @vitest-environment jsdom
// The splitter in a DOM: the value a screen reader hears, the keys, the drag. jsdom has no layout, so the panel's width
// is what the page last set, capped as a stylesheet would; the place of the splitter is checked in a real browser with
// the shell (`browser/shell.browser.cjs`).
import axe from 'axe-core';
import { flushSync, mount, tick, unmount } from 'svelte';
import { afterEach, expect, it, vi } from 'vitest';
import Splitter from './Splitter.svelte';

let app: (ReturnType<typeof mount> & { step?: (way: 1 | -1, large?: boolean) => void }) | undefined;
afterEach(async () => {
  if (app) await unmount(app);
  app = undefined;
  document.body.innerHTML = '';
});

const FIRST = 208;
let width: number;
let kept: (number | null)[];
const fold = vi.fn();
const splitter = () => document.querySelector<HTMLElement>('[role="separator"]')!;
const settle = async () => {
  flushSync();
  await tick();
  await tick();
  flushSync();
};

function start(edge: 'start' | 'end' = 'end', cap = 1000): void {
  width = FIRST;
  kept = [];
  fold.mockReset();
  const panel = document.createElement('div');
  panel.id = 'panel';
  panel.getBoundingClientRect = () => ({ width }) as DOMRect;
  document.body.append(panel);
  app = mount(Splitter, {
    target: panel,
    props: {
      panel,
      edge,
      label: 'Width: In Tasks',
      min: 160,
      max: 480,
      onsize: (px: number | null, done: boolean) => {
        width = Math.min(cap, px ?? FIRST);
        if (done) kept.push(px);
      },
      onfold: fold,
    },
  });
  flushSync();
}
async function press(key: string, init: KeyboardEventInit = {}): Promise<boolean> {
  const e = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...init });
  splitter().dispatchEvent(e);
  await settle();
  return e.defaultPrevented;
}
async function pointer(type: string, x: number, init: PointerEventInit = {}): Promise<void> {
  const e = new MouseEvent(type, { bubbles: true, cancelable: true, clientX: x, button: 0, ...init });
  Object.defineProperty(e, 'pointerId', { value: init.pointerId ?? 1 });
  splitter().dispatchEvent(e);
  await settle();
}

it('is a separator with a name, a value and its limits', async () => {
  start();
  const el = splitter();
  expect(el.tabIndex).toBe(0);
  const attributes = ['aria-orientation', 'aria-label', 'aria-controls', 'aria-valuenow', 'aria-valuemin', 'aria-valuemax'];
  expect(attributes.map((a) => el.getAttribute(a))).toEqual(['vertical', 'Width: In Tasks', 'panel', '208', '160', '480']);
  const { violations } = await axe.run(document.body, { rules: { region: { enabled: false } } });
  expect(violations.map((v) => v.id)).toEqual([]);
});

it('goes by the arrows to its limits and not over them, and back with Delete', async () => {
  start();
  expect(await press('ArrowRight')).toBe(true);
  expect(width).toBe(224);
  expect(splitter().getAttribute('aria-valuenow')).toBe('224');
  await press('ArrowLeft', { shiftKey: true });
  expect(width).toBe(160);
  await press('ArrowLeft');
  expect(width).toBe(160);
  await press('End');
  expect(width).toBe(480);
  await press('ArrowRight');
  expect(width).toBe(480);
  await press('Home');
  expect(width).toBe(160);
  await press('Delete');
  expect(width).toBe(FIRST);
  expect(kept.at(-1)).toBeNull();
  expect(splitter().getAttribute('aria-valuenow')).toBe('208');
  await press('Enter');
  expect(fold).toHaveBeenCalledOnce();
  expect(await press('ArrowRight', { ctrlKey: true })).toBe(false);
  expect(await press('a')).toBe(false);
});

it('on a panel at the right the arrows turn round: the splitter goes where the arrow points', async () => {
  start('start');
  await press('ArrowLeft');
  expect(width).toBe(224);
  await press('ArrowRight');
  expect(width).toBe(208);
  app!.step!(1);
  await settle();
  expect(width).toBe(224);
});

it('keeps the width that is seen, not one the page caps', async () => {
  start('end', 300);
  await press('End');
  expect(kept).toEqual([300]);
  await press('ArrowLeft');
  expect(width).toBe(284);
});

it('follows a drag, and keeps the width once, at its end', async () => {
  start();
  await pointer('pointerdown', 500);
  expect(document.activeElement).toBe(splitter());
  await pointer('pointermove', 540);
  expect(width).toBe(248);
  await pointer('pointermove', 900, { pointerId: 2 });
  expect(width).toBe(248);
  await pointer('pointermove', 5000);
  expect(width).toBe(480);
  expect(kept).toEqual([]);
  await pointer('pointerup', 550);
  expect(kept).toEqual([258]);
  await pointer('pointermove', 600);
  expect(width).toBe(258);
});

it('goes back with Escape or a drag the system took, and a press alone changes nothing', async () => {
  start();
  await pointer('pointerdown', 500);
  await pointer('pointermove', 560);
  expect(await press('Escape')).toBe(true);
  expect(width).toBe(FIRST);
  await pointer('pointermove', 600);
  expect(width).toBe(FIRST);
  await pointer('pointerdown', 500);
  await pointer('pointermove', 560);
  await pointer('pointercancel', 560);
  expect(width).toBe(FIRST);
  kept = [];
  await pointer('pointerdown', 500);
  await pointer('pointerup', 500);
  await pointer('pointerdown', 500, { button: 2 });
  await pointer('pointermove', 560);
  expect(width).toBe(FIRST);
  expect(kept).toEqual([]);
  // Without a drag Escape is the page's.
  expect(await press('Escape')).toBe(false);
});

it('a double click gives the width back it came with', async () => {
  start();
  await press('End');
  splitter().dispatchEvent(new MouseEvent('dblclick', { bubbles: true }));
  await settle();
  expect(width).toBe(FIRST);
  expect(kept.at(-1)).toBeNull();
});
