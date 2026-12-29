// @vitest-environment jsdom
// The bar at the lower edge and the levels in a DOM. The size of the targets and the browser's own way back are checked
// in a real browser (`browser/shell.browser.cjs`).
import axe from 'axe-core';
import { createRawSnippet, flushSync, mount, tick, unmount } from 'svelte';
import { afterEach, expect, it, vi } from 'vitest';
import BottomBar from './BottomBar.svelte';
import { fill } from './i18n';
import { LevelStack, type Level } from './levelStack.svelte';
import Levels from './Levels.svelte';
import { shellTexts, type ShellKey } from './shell-words';
import type { RailItem } from './shellState.svelte';

const html = (text: string) => createRawSnippet(() => ({ render: () => text }));
const get = (selector: string) => document.querySelector<HTMLElement>(selector)!;
const t = (key: ShellKey, params?: Record<string, string>) => fill(shellTexts.en[key], params);
const settle = async () => {
  flushSync();
  await tick();
  await tick();
  flushSync();
};
let app: ReturnType<typeof mount> | undefined;
afterEach(async () => {
  if (app) await unmount(app);
  app = undefined;
  document.body.innerHTML = '';
  history.replaceState(null, '', '/');
});
const chosen = vi.fn();
const items = (n: number, current = 0): RailItem[] =>
  Array.from({ length: n }, (_, i) => ({
    id: `i${i}`,
    label: `Item ${i}`,
    icon: html('<i></i>'),
    ...(i % 2 === 0 ? { href: `#view=${i}` } : {}),
    current: i === current,
    onselect: () => chosen(i),
  }));
const inBar = () => [...document.querySelectorAll<HTMLElement>('.kit-bottom-bar > li')].map((li) => li.textContent!.trim());
function bar(n: number, current = 0): void {
  document.body.innerHTML = '<nav aria-label="Areas"></nav>';
  app = mount(BottomBar, { target: get('nav'), props: { items: items(n, current), t } });
  flushSync();
}

it('has five targets at the most: five entries stand in it, of six the last two are in "More"', async () => {
  bar(5);
  expect(inBar()).toEqual(['Item 0', 'Item 1', 'Item 2', 'Item 3', 'Item 4']);
  await unmount(app!);
  bar(6, 5);
  expect(inBar()).toHaveLength(5);
  const more = get('[data-pop="bottom"] button');
  expect(more.textContent!.trim()).toMatch(/More$/);
  // What is open is behind it: it says so by its look.
  expect(more.classList.contains('on')).toBe(true);
  more.click();
  flushSync();
  expect([...document.querySelectorAll('.kit-bottom-rest li')].map((li) => li.textContent!.trim())).toEqual(['Item 4', 'Item 5']);
  const { violations } = await axe.run(document.body, { rules: { region: { enabled: false }, 'color-contrast': { enabled: false } } });
  expect(violations.map((v) => v.id)).toEqual([]);
  get('[data-rail="i5"]').click();
  await settle();
  expect(chosen).toHaveBeenLastCalledWith(5);
  expect(get('.kit-bottom-rest')).toBeNull();
});

it('a target is a link where it has an address, and says which one is open', () => {
  bar(3, 2);
  expect([get('[data-rail="i0"]').tagName, get('[data-rail="i1"]').tagName]).toEqual(['A', 'BUTTON']);
  expect(get('[aria-current="page"]').dataset['rail']).toBe('i2');
  chosen.mockReset();
  const plain = new MouseEvent('click', { bubbles: true, cancelable: true });
  get('[data-rail="i0"]').dispatchEvent(plain);
  expect([plain.defaultPrevented, chosen.mock.calls]).toEqual([true, [[0]]]);
  const held = new MouseEvent('click', { bubbles: true, cancelable: true, ctrlKey: true });
  // Seen at the window, and stopped there: jsdom would follow the link, into the next test.
  let taken: boolean | undefined;
  window.addEventListener('click', (e) => ((taken = e.defaultPrevented), e.preventDefault()), { once: true });
  get('[data-rail="i0"]').dispatchEvent(held);
  expect([taken, chosen.mock.calls.length]).toEqual([false, 1]);
});

it('a level opens over the last, which comes back scrolled as it was and with the focus on what was opened', async () => {
  const stack = new LevelStack({
    toRoute: (levels) => Object.fromEntries(levels.map((l) => [l.kind, l.id])),
    fromRoute: () => [],
  });
  const level = createRawSnippet<[Level]>((one) => ({ render: () => `<div><button id="in-${one().id}">in ${one().id}</button></div>` }));
  app = mount(Levels, {
    target: document.body,
    props: { stack, title: 'List', t, first: html('<ul><li><button id="a">a</button></li><li><button id="b">b</button></li></ul>'), level },
  });
  await settle();
  const pane = (n: number) => get(`[data-level="${n}"]`);
  expect(get('[data-level-back]')).toBeNull();
  pane(0).scrollTop = 120;
  get('#b').focus();
  stack.open({ kind: 'task', id: 'b', title: 'Task b' });
  await settle();
  expect(pane(0).hidden).toBe(true);
  expect(document.activeElement).toBe(get('h1'));
  expect(get('h1').textContent).toBe('Task b');
  expect(get('[data-level-back]').getAttribute('aria-label')).toBe('Back to: List');
  const { violations } = await axe.run(document.body, { rules: { region: { enabled: false }, 'color-contrast': { enabled: false } } });
  expect(violations.map((v) => v.id)).toEqual([]);

  get('#in-b').focus();
  stack.open({ kind: 'note', id: 'n', title: 'Note' });
  await settle();
  expect([pane(1).hidden, pane(2).hidden]).toEqual([true, false]);
  expect(pane(2).querySelector('[data-level-back]')!.getAttribute('aria-label')).toBe('Back to: Task b');

  // A browser that forgets the place of what is not drawn.
  pane(0).scrollTop = 0;
  const popped = () => new Promise((resolve) => window.addEventListener('popstate', resolve, { once: true }));
  let gone = popped();
  pane(2).querySelector<HTMLElement>('[data-level-back]')!.click();
  await gone;
  await settle();
  expect(document.activeElement).toBe(get('#in-b'));
  gone = popped();
  history.back();
  await gone;
  await settle();
  expect(pane(0).hidden).toBe(false);
  expect(pane(0).scrollTop).toBe(120);
  expect(document.activeElement).toBe(get('#b'));
});
