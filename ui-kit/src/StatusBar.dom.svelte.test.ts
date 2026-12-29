// @vitest-environment jsdom
// The status bar in a DOM: what is told and what not, the popover of a field (jsdom has no Popover API, so this is the
// way without it; the native one is checked in `browser/shell.browser.cjs`), and a field that renews itself.
import axe from 'axe-core';
import { createRawSnippet, flushSync, mount, tick, unmount } from 'svelte';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import StatusBar from './StatusBar.svelte';
import type { StatusField } from './statusField';

const html = (text: string) => createRawSnippet<[() => void]>(() => ({ render: () => text }));
const get = (selector: string) => document.querySelector<HTMLElement>(selector);
let app: ReturnType<typeof mount> | undefined;
let props: { fields: StatusField[] };
let hidden = false;

function start(fields: StatusField[]): void {
  const reactive = $state({ fields });
  props = reactive;
  app = mount(StatusBar, { target: document.body, props });
  flushSync();
}
const settle = async () => {
  flushSync();
  await tick();
  await tick();
  flushSync();
};
beforeEach(() => {
  hidden = false;
  Object.defineProperty(document, 'hidden', { configurable: true, get: () => hidden });
});
afterEach(async () => {
  if (app) await unmount(app);
  app = undefined;
  document.body.innerHTML = '';
  vi.useRealTimers();
  Reflect.deleteProperty(document, 'hidden');
});

const HUB: StatusField = { id: 'hub', label: 'Hub', text: '12 s ago', tone: 'ok', popover: html('<button id="again">again</button>') };

it('shows its fields in two groups, a press works, and axe finds nothing', async () => {
  const help = vi.fn();
  start([{ id: 'help', label: 'Help', text: 'F1', end: true, onselect: help }, { id: 'vault', label: 'Vault', text: 'example' }, HUB]);
  const groups = [...document.querySelectorAll('ul')].map((ul) => [...ul.children].map((li) => (li as HTMLElement).dataset['status']));
  expect(groups).toEqual([['vault', 'hub'], ['help']]);
  expect(get('[data-status="hub"] button')!.textContent).toBe('Hub: 12 s ago');
  get('[data-status="help"] button')!.click();
  expect(help).toHaveBeenCalledOnce();
  get('[data-status="hub"] button')!.click();
  flushSync();
  const { violations } = await axe.run(document.body, { rules: { region: { enabled: false }, 'color-contrast': { enabled: false } } });
  expect(violations.map((v) => v.id)).toEqual([]);
});

it('opens a field, and closes it by Escape (with the focus back), by a press elsewhere and when the focus leaves', async () => {
  start([HUB, { id: 'vault', label: 'Vault', text: 'example', onselect: () => {} }]);
  const button = get('[data-status="hub"] button')!;
  expect(get('#again')).toBeNull();
  button.click();
  flushSync();
  expect(button.getAttribute('aria-expanded')).toBe('true');
  const box = document.getElementById(button.getAttribute('aria-controls')!)!;
  expect([box.getAttribute('role'), box.getAttribute('aria-label')]).toEqual(['group', 'Hub']);
  get('#again')!.focus();
  const e = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true });
  get('#again')!.dispatchEvent(e);
  await settle();
  expect(get('#again')).toBeNull();
  expect(document.activeElement).toBe(button);
  // Taken: what is around it (a drawer of the shell, a dialog) stays open.
  expect(e.defaultPrevented).toBe(true);

  button.click();
  flushSync();
  document.body.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true }));
  flushSync();
  expect(button.getAttribute('aria-expanded')).toBe('false');

  button.click();
  flushSync();
  get('#again')!.focus();
  get('[data-status="vault"] button')!.focus();
  await settle();
  expect(get('#again')).toBeNull();
  expect(document.activeElement).toBe(get('[data-status="vault"] button'));
});

it('a popover stays open while the text of its field counts on', () => {
  start([HUB]);
  get('[data-status="hub"] button')!.click();
  flushSync();
  props.fields = [{ ...HUB, text: '13 s ago' }];
  flushSync();
  expect(get('#again')).not.toBeNull();
  expect(get('[data-status="hub"] button')!.textContent).toBe('Hub: 13 s ago');
});

it('tells what has to be known once, and nothing of a text that counts on', () => {
  const said = () => get('[role="status"]')!.textContent;
  start([{ ...HUB, text: '1 s ago' }]);
  expect(document.querySelectorAll('[role="status"], [aria-live]')).toHaveLength(1);
  props.fields = [{ ...HUB, text: '2 s ago' }];
  flushSync();
  expect(said()).toBe('');
  const lost: StatusField = { ...HUB, text: 'gone', say: 'The hub does not answer' };
  props.fields = [lost];
  flushSync();
  expect(said()).toBe('The hub does not answer');
  const node = get('[role="status"]')!.firstChild!;
  const changes = vi.fn();
  const seen = new MutationObserver(changes);
  seen.observe(get('[role="status"]')!, { subtree: true, childList: true, characterData: true });
  props.fields = [{ ...lost, text: 'gone for 2 s' }];
  flushSync();
  expect(seen.takeRecords()).toEqual([]);
  props.fields = [HUB];
  flushSync();
  props.fields = [lost];
  flushSync();
  expect(seen.takeRecords().length).toBeGreaterThan(0);
  // A plain space at the end would be collapsed, and the change with it.
  expect(said()).toBe('The hub does not answer\u00a0');
  expect(node.isConnected).toBe(true);
});

it('a field that renews itself asks at its own pace, beside a faster one, and not while the page is hidden', async () => {
  vi.useFakeTimers();
  const slow = vi.fn();
  const field: StatusField = { id: 'claims', label: 'Claims', text: '3', refresh: { every: 10_000, ask: slow } };
  start([HUB, field]);
  // The fields are made anew every second, as by a counter beside it.
  const pass = async (seconds: number) => {
    for (let i = 0; i < seconds; i++) {
      await vi.advanceTimersByTimeAsync(1000);
      props.fields = [{ ...HUB, text: `${i} s ago` }, { ...field, refresh: { every: 10_000, ask: slow } }];
      flushSync();
    }
  };
  await pass(9);
  expect(slow).not.toHaveBeenCalled();
  await pass(12);
  expect(slow).toHaveBeenCalledTimes(2);
  hidden = true;
  document.dispatchEvent(new Event('visibilitychange'));
  await pass(60);
  expect(slow).toHaveBeenCalledTimes(2);
  hidden = false;
  document.dispatchEvent(new Event('visibilitychange'));
  await pass(1);
  expect(slow).toHaveBeenCalledTimes(3);
  // Another pace, then none, then the field is gone.
  props.fields = [{ ...field, refresh: { every: 2000, ask: slow } }];
  flushSync();
  await vi.advanceTimersByTimeAsync(2100);
  expect(slow).toHaveBeenCalledTimes(4);
  props.fields = [];
  flushSync();
  await vi.advanceTimersByTimeAsync(60_000);
  expect(slow).toHaveBeenCalledTimes(4);
});
