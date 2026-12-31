// @vitest-environment jsdom
// The options float and the popover of the view options in a DOM. jsdom knows `<dialog>` but not `show()`, so the open
// state is set here as the browser does; the place, the drag and the narrow form are checked in a real browser
// (`browser/shell.browser.cjs`).
import axe from 'axe-core';
import { createRawSnippet, flushSync, mount, tick, unmount } from 'svelte';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { floatingIn } from './floating';
import { fill } from './i18n';
import OptionsFloat, { type OptionsPage } from './OptionsFloat.svelte';
import { optionsTexts, type OptionsKey } from './options-words';
import optionsWords from './options-words?raw';
import { shellTexts } from './shell-words';
import ViewOptions from './ViewOptions.svelte';

const html = (text: string) => createRawSnippet(() => ({ render: () => text }));
const get = (selector: string) => document.querySelector<HTMLElement>(selector)!;
const t = (key: OptionsKey, params?: Record<string, string>) => fill(optionsTexts.en[key], params);
const PAGES: OptionsPage[] = [
  { id: 'language', label: 'Language', content: html('<label>Language <input id="lang"></label>') },
  { id: 'look', label: 'Appearance', content: html('<p id="look">Colours</p>') },
  { id: 'hub', label: 'Hub', apart: true, content: html('<p id="hub">Hub</p>') },
];
let app: ReturnType<typeof mount> | undefined;
let props: { open: boolean; current: string | undefined };
let narrow = false;
const settle = async () => {
  flushSync();
  await tick();
  await tick();
  flushSync();
};

beforeEach(() => {
  narrow = false;
  vi.stubGlobal('matchMedia', () => ({ matches: narrow, addEventListener: () => {}, removeEventListener: () => {} }));
  HTMLDialogElement.prototype.show = function () {
    this.setAttribute('open', '');
  };
  HTMLDialogElement.prototype.close = function () {
    this.removeAttribute('open');
  };
});
afterEach(async () => {
  if (app) await unmount(app);
  app = undefined;
  document.body.innerHTML = '';
  vi.unstubAllGlobals();
});

async function start(): Promise<void> {
  document.body.innerHTML = '<button id="opener">Options</button><button id="other">page</button><div id="host"></div>';
  get('#opener').focus();
  const reactive = $state({ open: true, current: undefined as string | undefined });
  props = reactive;
  app = mount(OptionsFloat, {
    target: get('#host'),
    props: {
      title: 'Options',
      pages: PAGES,
      t,
      float: floatingIn('app.floats'),
      onclose: () => (reactive.open = false),
      get open() {
        return reactive.open;
      },
      get current() {
        return reactive.current;
      },
      set current(id) {
        reactive.current = id;
      },
    },
  });
  await settle();
}
async function press(key: string): Promise<KeyboardEvent> {
  const e = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true });
  document.activeElement!.dispatchEvent(e);
  await settle();
  return e;
}
const openTab = () => get('[role="tab"][aria-selected="true"]').dataset['optionsTab'];

it('opens at its first tab, does not block the page, and axe finds nothing', async () => {
  const modal = (HTMLDialogElement.prototype.showModal = vi.fn());
  await start();
  expect(modal).not.toHaveBeenCalled();
  expect(document.activeElement).toBe(get('[data-options-tab="language"]'));
  expect(get('[role="tablist"]').getAttribute('aria-orientation')).toBe('vertical');
  expect(get('[role="tabpanel"]').getAttribute('aria-labelledby')).toBe(get('[data-options-tab="language"]').id);
  const { violations } = await axe.run(get('dialog'), { rules: { region: { enabled: false }, 'color-contrast': { enabled: false } } });
  expect(violations.map((v) => v.id)).toEqual([]);
});

it('has its words on their own, the same as among those of the shell, and loads nothing else with them', () => {
  for (const language of ['en', 'de'] as const) {
    const ofShell = Object.entries(shellTexts[language]).filter(([key]) => key.startsWith('kit.options.'));
    expect(Object.fromEntries(ofShell)).toEqual(optionsTexts[language]);
  }
  expect(optionsWords).not.toMatch(/^import (?!type )/m);
});

it('the arrows open the tabs, round and round, and only one of them is a stop', async () => {
  await start();
  await press('ArrowDown');
  expect([openTab(), props.current]).toEqual(['look', 'look']);
  expect(document.activeElement).toBe(get('[data-options-tab="look"]'));
  expect(get('#look')).not.toBeNull();
  expect(get('#lang')).toBeNull();
  await press('End');
  expect(openTab()).toBe('hub');
  await press('ArrowDown');
  expect(openTab()).toBe('language');
  await press('ArrowUp');
  expect(openTab()).toBe('hub');
  await press('Home');
  expect(openTab()).toBe('language');
  // Across is not its way here: the key stays the page's.
  expect((await press('ArrowRight')).defaultPrevented).toBe(false);
  expect([...document.querySelectorAll<HTMLElement>('[role="tab"]')].map((el) => el.tabIndex)).toEqual([0, -1, -1]);
  props.current = 'gone';
  await settle();
  expect(openTab()).toBe('language');
});

it('in a narrow window the tabs are a row, and the arrows go across', async () => {
  narrow = true;
  await start();
  expect(get('[role="tablist"]').getAttribute('aria-orientation')).toBe('horizontal');
  await press('ArrowRight');
  expect(openTab()).toBe('look');
});

it('Escape closes it and gives the focus back, unless something inside took the key', async () => {
  await start();
  get('#lang').focus();
  get('#lang').addEventListener('keydown', (e) => e.preventDefault(), { once: true });
  await press('Escape');
  expect(props.open).toBe(true);
  expect((await press('Escape')).defaultPrevented).toBe(true);
  expect(props.open).toBe(false);
  expect((get('dialog') as HTMLDialogElement).open).toBe(false);
  expect(document.activeElement).toBe(get('#opener'));
});

it('Escape in a dialog that a page of the options opened is the key of that dialog alone', async () => {
  await start();
  const inner = document.createElement('dialog');
  inner.setAttribute('open', '');
  inner.innerHTML = '<input id="search">';
  get('[role="tabpanel"]').append(inner);
  get('#search').focus();
  // Left to the browser, which closes a modal dialog with it.
  expect((await press('Escape')).defaultPrevented).toBe(false);
  expect(props.open).toBe(true);
  inner.remove();
  get('#lang').focus();
  await press('Escape');
  expect(props.open).toBe(false);
});

it('closed while the person works in the page, it leaves the focus there; opened again it takes it', async () => {
  await start();
  get('#other').focus();
  get('[data-options-close]').click();
  await settle();
  expect(document.activeElement).toBe(get('#other'));
  props.open = true;
  await settle();
  expect(document.activeElement).toBe(get('[data-options-tab="language"]'));
  get('[data-options-close]').focus();
  get('[data-options-close]').click();
  await settle();
  expect(document.activeElement).toBe(get('#other'));
});

it('the options of a view open at their button and close by Escape', async () => {
  document.body.innerHTML = '';
  app = mount(ViewOptions, { target: document.body, props: { label: 'View options', children: html('<label><input id="zebra" type="checkbox"> Zebra</label>') as never } });
  flushSync();
  const button = get('.kit-view-options');
  expect(button.textContent!.trim()).toBe('View options');
  button.click();
  flushSync();
  get('#zebra').focus();
  await press('Escape');
  expect(get('#zebra')).toBeNull();
  expect(document.activeElement).toBe(button);
});
