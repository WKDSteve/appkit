// @vitest-environment jsdom
// A reference of the app drawn by Blocks/Inlines: a real link to the app's route with `data-ref-kind`; a plain click goes
// to `onref` and does not navigate, a click with a modifier or another button stays the browser's (a new tab); axe finds
// nothing in both themes.
import axe from 'axe-core';
import { flushSync, mount, unmount } from 'svelte';
import { afterEach, describe, expect, it, vi } from 'vitest';
import Blocks from './Blocks.svelte';
import { parseMarkdown, type RefInline } from './markdown';

let app: ReturnType<typeof mount> | undefined;
afterEach(async () => {
  if (app) await unmount(app);
  app = undefined;
  document.body.innerHTML = '';
  document.documentElement.removeAttribute('data-theme');
});

function show(onref?: (ref: RefInline, event: MouseEvent) => void): HTMLAnchorElement {
  const blocks = parseMarkdown('Task `ALL/x` and rule ABC-12.', {
    refs: (raw) =>
      raw === 'ALL/x' ? { kind: 'task', href: '#task=ALL/x' } : raw === 'ABC-12' ? { kind: 'rule', href: '#rule=ABC-12' } : null,
  });
  app = mount(Blocks, { target: document.body, props: { blocks, onref } });
  flushSync();
  return document.querySelector<HTMLAnchorElement>('a[data-ref-kind="task"]')!;
}

function click(a: HTMLElement, init: MouseEventInit = {}): MouseEvent {
  const event = new MouseEvent('click', { bubbles: true, cancelable: true, button: 0, ...init });
  a.dispatchEvent(event);
  return event;
}

describe('a reference drawn', () => {
  it('is a link to the route of the app, its code kept as code', () => {
    const a = show();
    expect(a.getAttribute('href')).toBe('#task=ALL/x');
    expect(a.querySelector('code')?.textContent).toBe('ALL/x');
    expect(a.hasAttribute('target')).toBe(false);
    const rule = document.querySelector<HTMLAnchorElement>('a[data-ref-kind="rule"]')!;
    expect(rule.getAttribute('href')).toBe('#rule=ABC-12');
    expect(rule.textContent).toBe('ABC-12');
  });

  it('hands a plain click to the app and keeps the page where it is', () => {
    const onref = vi.fn();
    const a = show(onref);
    const event = click(a);
    expect(onref).toHaveBeenCalledTimes(1);
    expect(onref.mock.calls[0]?.[0]).toMatchObject({ t: 'ref', kind: 'task', href: '#task=ALL/x' });
    expect(event.defaultPrevented).toBe(true);
  });

  it('leaves a click with a modifier or another button to the browser (a new tab)', () => {
    const onref = vi.fn();
    const a = show(onref);
    for (const init of [{ ctrlKey: true }, { metaKey: true }, { shiftKey: true }, { altKey: true }, { button: 1 }]) {
      const event = click(a, init);
      expect(event.defaultPrevented, JSON.stringify(init)).toBe(false);
    }
    expect(onref).not.toHaveBeenCalled();
  });

  it('without onref is a plain link the browser follows', () => {
    const event = click(show());
    expect(event.defaultPrevented).toBe(false);
  });

  it('draws an external reference as a link to a new tab that the app is not asked about', () => {
    const onref = vi.fn();
    const href = 'https://github.com/octo-org/tasks.nvim/commit/abcdef1';
    const blocks = parseMarkdown('Landed in tasks.nvim@abcdef1.', {
      refs: (raw) => (raw === 'tasks.nvim@abcdef1' ? { kind: 'commit', href, external: true } : null),
    });
    app = mount(Blocks, { target: document.body, props: { blocks, onref } });
    flushSync();
    const a = document.querySelector<HTMLAnchorElement>('a[data-ref-kind="commit"]')!;
    expect(a.getAttribute('href')).toBe(href);
    expect(a.getAttribute('target')).toBe('_blank');
    expect(a.getAttribute('rel')).toBe('noopener noreferrer nofollow');
    expect(a.textContent).toBe('tasks.nvim@abcdef1');
    const event = click(a);
    expect(onref).not.toHaveBeenCalled();
    expect(event.defaultPrevented).toBe(false);
  });

  it('has nothing axe finds, in the light and the dark theme', async () => {
    show(() => {});
    for (const theme of ['light', 'dark'] as const) {
      document.documentElement.setAttribute('data-theme', theme);
      const result = await axe.run(document.body, {
        rules: { 'color-contrast': { enabled: false }, region: { enabled: false } },
      });
      expect(result.violations.map((v) => v.id), theme).toEqual([]);
    }
  });
});
