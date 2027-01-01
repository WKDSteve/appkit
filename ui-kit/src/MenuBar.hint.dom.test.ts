// @vitest-environment jsdom
// The hint of a menu in the bar: shown on its trigger, and gone while the menu is open (the popup would lie over the
// first items of the menu).
import { flushSync, mount, tick, unmount } from 'svelte';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import MenuBar from './MenuBar.svelte';
import type { Menu } from './menu';
import { installTooltips, SHOW_DELAY_MS } from './tooltip';

const noop = () => {};
const menus: Menu[] = [
  { id: 'project', label: 'Project', hint: 'The project', items: [{ kind: 'action', label: 'New', onselect: noop }] },
  {
    id: 'view',
    label: 'View',
    items: [
      { kind: 'action', label: 'Zoom', onselect: noop },
      { kind: 'radio', label: 'Plan', checked: true, onselect: noop, hint: 'The plan of the tasks' },
      { kind: 'check', label: 'Short', checked: false, onselect: noop, hint: 'Short names' },
    ],
  },
  {
    id: 'more',
    label: 'More',
    items: [
      { kind: 'submenu', label: 'Plans', items: [{ kind: 'action', label: 'Map', onselect: noop, hint: 'The map' }] },
    ],
  },
];

let app: ReturnType<typeof mount> | undefined;
let uninstall: (() => void) | undefined;
beforeEach(() => {
  document.body.innerHTML = '';
  app = mount(MenuBar, { target: document.body, props: { menus, label: 'Menu' } });
  flushSync();
  uninstall = installTooltips(document, window, { regionLabel: () => 'Hints' });
});
afterEach(async () => {
  uninstall?.();
  if (app) await unmount(app);
  app = undefined;
});

const trigger = (id: string) => document.querySelector<HTMLButtonElement>(`button.mb-trigger[data-for="${id}"]`)!;
const tip = () => document.getElementById('hint-tip')!;
const settle = async () => {
  await tick();
  await tick();
};

describe('the hint of a menu', () => {
  it('is on the trigger of the menu that has one, and on no other', () => {
    expect(trigger('project').getAttribute('data-hint')).toBe('The project');
    expect(trigger('view').hasAttribute('data-hint')).toBe(false);
  });

  it('shows on focus, and is gone from the trigger and from the screen while the menu is open', async () => {
    trigger('project').dispatchEvent(new FocusEvent('focusin', { bubbles: true }));
    expect(tip().hidden).toBe(false);
    expect(tip().textContent).toBe('The project');
    trigger('project').click();
    await settle();
    expect(document.querySelector('[data-menu="project"]')).not.toBeNull();
    expect(trigger('project').hasAttribute('data-hint')).toBe(false);
    expect(tip().hidden).toBe(true);
  });

  it('is back on the trigger once the menu is closed', async () => {
    trigger('project').click();
    await settle();
    trigger('project').click();
    await settle();
    expect(document.querySelector('[data-menu="project"]')).toBeNull();
    expect(trigger('project').getAttribute('data-hint')).toBe('The project');
  });
});

describe('the hint of an item', () => {
  it('is on the items that have one and on no other, and shows on focus', async () => {
    trigger('view').click();
    await settle();
    const items = [...document.querySelectorAll<HTMLButtonElement>('[data-menu="view"] button.mb-item')];
    expect(items.map((i) => i.getAttribute('data-hint'))).toEqual([null, 'The plan of the tasks', 'Short names']);
    items[1]!.dispatchEvent(new FocusEvent('focusin', { bubbles: true }));
    expect(tip().hidden).toBe(false);
    expect(tip().textContent).toBe('The plan of the tasks');
  });
});

describe('Escape over an open hint of an item', () => {
  const escape = (on: Element): KeyboardEvent => {
    const e = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true });
    on.dispatchEvent(e);
    return e;
  };
  const item = (text: string) =>
    [...document.querySelectorAll<HTMLButtonElement>('button.mb-item')].find((b) => b.textContent?.includes(text))!;
  const menu = (id: string) => document.querySelector(`[data-menu="${id}"]`);

  it('closes the hint alone; the next one closes the menu and gives the focus back', async () => {
    trigger('view').click();
    await settle();
    item('Plan').focus();
    expect(tip().hidden).toBe(false);
    let above = 0;
    const count = (): void => void (above += 1);
    window.addEventListener('keydown', count);
    expect(escape(item('Plan')).defaultPrevented).toBe(true);
    window.removeEventListener('keydown', count);
    await settle();
    expect(above, 'nothing around the menu sees it').toBe(0);
    expect(tip().hidden).toBe(true);
    expect(menu('view')).not.toBeNull();
    expect(document.activeElement).toBe(item('Plan'));
    escape(item('Plan'));
    await settle();
    expect(menu('view')).toBeNull();
    expect(document.activeElement).toBe(trigger('view'));
  });

  it('closes the menu at once from an item without a hint', async () => {
    trigger('view').click();
    await settle();
    item('Zoom').focus();
    expect(tip().hidden).toBe(true);
    escape(item('Zoom'));
    await settle();
    expect(menu('view')).toBeNull();
  });

  it('closes the hint first also when only the resting pointer opened it, with the focus on the title', async () => {
    vi.useFakeTimers();
    try {
      trigger('view').focus();
      trigger('view').click();
      await settle();
      item('Short').dispatchEvent(new MouseEvent('mouseover', { bubbles: true }));
      item('Short').dispatchEvent(new MouseEvent('mousemove', { bubbles: true }));
      vi.advanceTimersByTime(SHOW_DELAY_MS + 1);
      expect(tip().hidden).toBe(false);
      escape(trigger('view'));
      await settle();
      expect(tip().hidden).toBe(true);
      expect(menu('view')).not.toBeNull();
      escape(trigger('view'));
      await settle();
      expect(menu('view')).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

  it('goes hint, submenu, menu from an item of a submenu', async () => {
    trigger('more').click();
    await settle();
    item('Plans').focus();
    item('Plans').dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true, cancelable: true }));
    await settle();
    const sub = () => document.querySelector('[data-sub]');
    expect(document.activeElement).toBe(item('Map'));
    expect(tip().textContent).toBe('The map');
    escape(item('Map'));
    await settle();
    expect(tip().hidden).toBe(true);
    expect(sub()).not.toBeNull();
    expect(document.activeElement).toBe(item('Map'));
    escape(item('Map'));
    await settle();
    expect(sub()).toBeNull();
    expect(menu('more')).not.toBeNull();
    escape(item('Plans'));
    await settle();
    expect(menu('more')).toBeNull();
  });
});
