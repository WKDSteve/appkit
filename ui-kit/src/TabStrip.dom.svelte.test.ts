// @vitest-environment jsdom
// The tab strip in a DOM: the roles, the keys, pinning, closing, moving. jsdom has no layout, so a tab says here where
// it stands; the scrolling and the way it looks are checked in a real browser (`browser/shell.browser.cjs`).
import axe from 'axe-core';
import { flushSync, mount, tick, unmount } from 'svelte';
import { afterEach, expect, it, vi } from 'vitest';
import { fill } from './i18n';
import { PinnedTabs, tabPanel, type Tab } from './pinnedTabs.svelte';
import { shellTexts, type ShellKey } from './shell-words';
import TabGone from './TabGone.svelte';
import TabStrip from './TabStrip.svelte';

const t = (key: ShellKey, params?: Record<string, string>) => fill(shellTexts.en[key], params);
const get = (selector: string) => document.querySelector<HTMLElement>(selector);
const tabOf = (id: string) => get(`[data-tab="${id}"]`)!;
const order = () => [...document.querySelectorAll<HTMLElement>('[data-tab]')].map((el) => el.dataset['tab']);
const focused = () => (document.activeElement as HTMLElement | null)?.dataset['tab'];
const said = () => get('.kit-tabs > [role="status"]')!.textContent!.trim();
const byName = (name: string) => get(`button[aria-label="${name}"]`)!;
const FIXED: Tab[] = ['list', 'board', 'inbox'].map((id) => ({ id, label: id, href: `#view=${id}` }));
const thing = (id: string): Tab => ({ id, label: id, href: `#task=${id}` });

let app: ReturnType<typeof mount> | undefined;
let pinned: PinnedTabs;
let props: { current: string; offer: Tab | null };
const settle = async () => {
  flushSync();
  await tick();
  await tick();
  flushSync();
};
afterEach(async () => {
  if (app) await unmount(app);
  app = undefined;
  document.body.innerHTML = '';
});

function start(things: string[] = ['x', 'y', 'z'], current = 'list', gone: string[] = []): void {
  pinned = new PinnedTabs('app.tabs', null);
  for (const id of things) pinned.pin(thing(id));
  const panel = document.createElement('div');
  for (const [name, value] of Object.entries(tabPanel('views', current))) panel.setAttribute(name, value);
  panel.textContent = 'content';
  document.body.append(panel);
  const reactive = $state({
    label: 'Views of Tasks',
    tabs: FIXED,
    pinned,
    current,
    offer: null,
    panel: 'views',
    t,
    gone: (id: string) => gone.includes(id),
    onselect: (tab: Tab) => (reactive.current = tab.id),
  });
  props = reactive;
  app = mount(TabStrip, { target: document.body, props: props as never });
  flushSync();
}
async function press(key: string, init: KeyboardEventInit = {}): Promise<boolean> {
  const e = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...init });
  document.activeElement!.dispatchEvent(e);
  await settle();
  return e.defaultPrevented;
}

it('is one tab list with one stop, each tab a link, tied to the panel; axe finds nothing', async () => {
  start(['x'], 'board', ['x']);
  expect(get('[role="tablist"]')!.getAttribute('aria-label')).toBe('Views of Tasks');
  expect(order()).toEqual(['list', 'board', 'inbox', 'x']);
  const stops = [...document.querySelectorAll<HTMLElement>('[role="tab"]')].map((el) => el.tabIndex);
  expect(stops).toEqual([-1, 0, -1, -1]);
  expect(tabOf('board').getAttribute('aria-selected')).toBe('true');
  expect(tabOf('list').getAttribute('aria-selected')).toBe('false');
  expect(tabOf('x').getAttribute('href')).toBe('#task=x');
  get('[data-pop="tabs"] button')!.click();
  await settle();
  const { violations } = await axe.run(document.body, { rules: { region: { enabled: false }, 'color-contrast': { enabled: false } } });
  expect(violations.map((v) => v.id)).toEqual([]);
  // The page shows something without a tab: the strip can still be reached.
  props.current = 'elsewhere';
  flushSync();
  expect(tabOf('list').tabIndex).toBe(0);
});

it('the arrows go round without opening, Enter and Space open', async () => {
  start(['x']);
  tabOf('list').focus();
  await press('ArrowLeft');
  expect(focused()).toBe('x');
  await press('ArrowRight');
  await press('ArrowRight');
  expect(focused()).toBe('board');
  await press('End');
  expect(focused()).toBe('x');
  await press('Home');
  expect(focused()).toBe('list');
  await press('ArrowRight');
  expect(props.current).toBe('list');
  expect(await press(' ')).toBe(true);
  expect(props.current).toBe('board');
  expect(await press('ArrowRight', { altKey: true })).toBe(false);
  // Enter is the browser's click on a link.
  tabOf('inbox').click();
  expect(props.current).toBe('inbox');
  const held = new MouseEvent('click', { bubbles: true, cancelable: true, ctrlKey: true });
  tabOf('list').addEventListener('click', (e) => expect(e.defaultPrevented).toBe(false));
  document.addEventListener('click', (e) => e.preventDefault(), { once: true });
  tabOf('list').dispatchEvent(held);
  expect(props.current).toBe('inbox');
});

it('closes a pinned tab by Delete and by its cross, and shows the neighbour of the open one', async () => {
  start(['x', 'y', 'z'], 'y');
  tabOf('y').focus();
  await press('Delete');
  expect(order()).toEqual(['list', 'board', 'inbox', 'x', 'z']);
  expect(props.current).toBe('z');
  expect(focused()).toBe('z');
  expect(said()).toBe('Closed: y');
  await press('Delete');
  expect([props.current, focused()]).toEqual(['x', 'x']);
  props.current = 'list';
  flushSync();
  get('[data-tab-close="x"]')!.click();
  await settle();
  expect(order()).toEqual(['list', 'board', 'inbox']);
  expect(props.current).toBe('list');
  // A fixed view cannot be closed, and without pinned tabs and with room there is no "More".
  tabOf('list').focus();
  expect(await press('Delete')).toBe(false);
  expect(order()).toHaveLength(3);
  expect(get('[data-pop="tabs"]')).toBeNull();
});

it('shows the neighbour of the open one also in an app that derives the open tab from the pinned ones', async () => {
  pinned = new PinnedTabs('app.tabs', null);
  for (const id of ['x', 'y', 'z']) pinned.pin(thing(id));
  const route = $state({ id: 'y' });
  // What the address names is open while it has a tab, else the first view.
  const current = $derived([...FIXED, ...pinned.list].some((tab) => tab.id === route.id) ? route.id : 'list');
  const chosen: string[] = [];
  app = mount(TabStrip, {
    target: document.body,
    props: {
      label: 'Views of Tasks',
      tabs: FIXED,
      pinned,
      panel: 'views',
      t,
      onselect: (tab: Tab) => {
        chosen.push(tab.id);
        route.id = tab.id;
      },
      get current() {
        return current;
      },
    },
  });
  flushSync();
  tabOf('y').focus();
  await press('Delete');
  expect([chosen, current, focused()]).toEqual([['z'], 'z', 'z']);
  get('[data-tab-close="z"]')!.click();
  await settle();
  expect([chosen, current]).toEqual([['z', 'x'], 'x']);
  // One that is not open goes without a change of the view.
  route.id = 'board';
  flushSync();
  get('[data-tab-close="x"]')!.click();
  await settle();
  expect([chosen, current]).toEqual([['z', 'x'], 'board']);
});

it('moves a pinned tab by the keyboard, says where it is, and keeps the focus', async () => {
  start();
  tabOf('x').focus();
  await press('ArrowRight', { ctrlKey: true, shiftKey: true });
  expect(order().slice(3)).toEqual(['y', 'x', 'z']);
  expect(focused()).toBe('x');
  expect(said()).toBe('x: tab 5 of 6');
  await press('ArrowRight', { ctrlKey: true, shiftKey: true });
  await press('ArrowRight', { ctrlKey: true, shiftKey: true });
  expect(order().slice(3)).toEqual(['y', 'z', 'x']);
  // The second press went nowhere, and says nothing.
  expect(said()).toBe('x: tab 6 of 6');
  await press('ArrowLeft', { ctrlKey: true, shiftKey: true });
  expect(order().slice(3)).toEqual(['y', 'x', 'z']);
  tabOf('list').focus();
  expect(await press('ArrowRight', { ctrlKey: true, shiftKey: true })).toBe(false);
});

it('says the same words again as something new', async () => {
  start(['x']);
  for (const words of ['Closed: x', 'Closed: x\u00a0']) {
    pinned.pin(thing('x'));
    await settle();
    tabOf('x').focus();
    await press('Delete');
    expect(get('.kit-tabs > [role="status"]')!.textContent).toBe(words);
  }
});

it('moves, closes and opens by single presses in "More"', async () => {
  start(['x', 'y'], 'list', ['y']);
  get('[data-pop="tabs"] button')!.click();
  await settle();
  const right = byName('Move right: x');
  right.focus();
  right.click();
  await settle();
  expect(order().slice(3)).toEqual(['y', 'x']);
  expect(document.activeElement).toBe(byName('Move right: x'));
  expect(right.getAttribute('aria-disabled')).toBe('true');
  right.click();
  await settle();
  expect(order().slice(3)).toEqual(['y', 'x']);
  expect(get('.all')!.textContent).toContain('y (no longer there)');
  byName('Close tab: y').click();
  await settle();
  expect(order()).toEqual(['list', 'board', 'inbox', 'x']);
  expect(get('.all')).toBeNull();
  expect(focused()).toBe('x');
  get('[data-pop="tabs"] button')!.click();
  await settle();
  get('.all a[href="#view=inbox"]')!.click();
  await settle();
  expect([props.current, focused()]).toEqual(['inbox', 'inbox']);
});

it('offers the thing that is shown until it is pinned', async () => {
  start([]);
  props.offer = thing('x');
  flushSync();
  byName('Pin as a tab: x').click();
  await settle();
  expect(order()).toEqual(['list', 'board', 'inbox', 'x']);
  expect([props.current, focused()]).toEqual(['x', 'x']);
  expect(get('[data-tab-pin]')).toBeNull();
});

it('a mouse drags a pinned tab, a finger does not, and the click at the end opens nothing', async () => {
  start();
  // Every tab is 100 wide, in the order of the page.
  const place = () =>
    order().forEach((id, i) => (tabOf(id!).getBoundingClientRect = () => ({ left: i * 100, right: i * 100 + 100, width: 100 }) as DOMRect));
  const point = async (target: EventTarget, type: string, x: number, pointerType = 'mouse') => {
    const e = new MouseEvent(type, { bubbles: true, cancelable: true, clientX: x, button: 0 });
    Object.defineProperties(e, { pointerId: { value: 1 }, pointerType: { value: pointerType } });
    target.dispatchEvent(e);
    await settle();
    place();
  };
  place();
  await point(tabOf('x'), 'pointerdown', 350, 'touch');
  await point(window, 'pointermove', 590, 'touch');
  expect(order().slice(3)).toEqual(['x', 'y', 'z']);

  await point(tabOf('x'), 'pointerdown', 350);
  await point(window, 'pointermove', 353);
  expect(get('.dragged')).toBeNull();
  await point(window, 'pointermove', 460);
  expect(order().slice(3)).toEqual(['y', 'x', 'z']);
  await point(window, 'pointermove', 5000);
  expect(order().slice(3)).toEqual(['y', 'z', 'x']);
  await point(window, 'pointerup', 5000);
  expect(said()).toBe('x: tab 6 of 6');
  tabOf('x').click();
  expect(props.current).toBe('list');
  tabOf('x').click();
  expect(props.current).toBe('x');

  // Escape puts it back, and so does a drag the system took. Over the fixed tabs it stays the first of its own.
  await point(tabOf('x'), 'pointerdown', 550);
  await point(window, 'pointermove', 10);
  expect(order()).toEqual(['list', 'board', 'inbox', 'x', 'y', 'z']);
  tabOf('x').focus();
  expect(await press('Escape')).toBe(true);
  expect(order().slice(3)).toEqual(['y', 'z', 'x']);
  place();
  await point(window, 'pointermove', 10);
  expect(order().slice(3)).toEqual(['y', 'z', 'x']);
  await point(tabOf('x'), 'pointerdown', 550);
  await point(window, 'pointermove', 10);
  await point(window, 'pointercancel', 10);
  expect(order().slice(3)).toEqual(['y', 'z', 'x']);
});

it('says that a thing is gone, on its tab and in its place', () => {
  start(['x'], 'x', ['x']);
  expect(tabOf('x').textContent).toContain('no longer there');
  expect(tabOf('list').textContent).not.toContain('no longer there');
  const close = vi.fn();
  const place = document.createElement('div');
  document.body.append(place);
  const note = mount(TabGone, { target: place, props: { label: 'x', t, onclose: close } });
  flushSync();
  expect(place.textContent).toContain('x is no longer there');
  place.querySelector('button')!.click();
  expect(close).toHaveBeenCalledOnce();
  void unmount(note);
});
