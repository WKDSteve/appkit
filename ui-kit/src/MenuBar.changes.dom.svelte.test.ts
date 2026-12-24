// @vitest-environment jsdom
// The items of an open menu change: an entry stays the button it was (its focus, its open submenu), whatever comes or
// goes around it, so a click that is on its way never chooses the neighbour.
import { flushSync, mount, tick, unmount } from 'svelte';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import MenuBar from './MenuBar.svelte';
import type { Menu, MenuItem } from './menu';

const picked: string[] = [];
const action = (label: string, extra: Record<string, unknown> = {}): MenuItem => ({
  kind: 'action',
  label,
  onselect: () => picked.push(label),
  ...extra,
});
const sub = (label: string, items: MenuItem[]): MenuItem => ({ kind: 'submenu', label, items });

let app: ReturnType<typeof mount> | undefined;
let props: { menus: Menu[]; label: string };
const menuOf = (items: MenuItem[]): Menu[] => [
  { id: 'project', label: 'Project', items },
  { id: 'help', label: 'Help', items: [action('About')] },
];
const start = async (items: MenuItem[]): Promise<void> => {
  document.body.innerHTML = '';
  const live = $state({ menus: menuOf(items), label: 'Menu' });
  props = live;
  app = mount(MenuBar, { target: document.body, props });
  flushSync();
  trigger().click();
  await settle();
};
const settle = async (): Promise<void> => {
  await tick();
  await tick();
};
const change = async (items: MenuItem[]): Promise<void> => {
  props.menus = menuOf(items);
  await settle();
};
const trigger = () => document.querySelector<HTMLButtonElement>('button.mb-trigger[data-for="project"]')!;
const entries = () => [...document.querySelectorAll<HTMLElement>('.mb-item')];
const item = (label: string) => entries().find((el) => el.querySelector('.mb-text')?.textContent === label)!;
const labels = () => entries().map((el) => el.querySelector('.mb-text')?.textContent);
const key = (target: EventTarget, k: string): void => {
  target.dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true }));
};
let errors: ReturnType<typeof vi.spyOn>;
beforeEach(() => {
  picked.length = 0;
  Object.defineProperty(window, 'innerWidth', { configurable: true, value: 1024 });
  errors = vi.spyOn(console, 'error');
});
afterEach(async () => {
  if (app) await unmount(app);
  app = undefined;
  expect(errors).not.toHaveBeenCalled();
  vi.restoreAllMocks();
});

describe('the items of an open menu change', () => {
  it('an entry keeps its button when rows come above it, and a click on it chooses it', async () => {
    await start([action('Manage'), action('Show folder')]);
    const manage = item('Manage');
    const folder = item('Show folder');
    await change([{ kind: 'info', label: '2 areas, 3 tasks' }, action('Reload'), action('Manage'), action('Show folder')]);
    expect(item('Manage')).toBe(manage);
    expect(item('Show folder')).toBe(folder);
    manage.click();
    expect(picked).toEqual(['Manage']);
  });

  it('and when rows above it go, or a section or a line comes', async () => {
    await start([action('Reload'), action('Manage'), { kind: 'section', label: 'More' }, action('Export')]);
    const manage = item('Manage');
    const exported = item('Export');
    await change([action('Manage'), { kind: 'section', label: 'More' }, action('Export')]);
    await change([
      { kind: 'section', label: 'Vaults' },
      action('Notes'),
      { kind: 'separator' },
      action('Manage'),
      { kind: 'section', label: 'More' },
      action('Import'),
      action('Export'),
    ]);
    expect(labels()).toEqual(['Notes', 'Manage', 'Import', 'Export']);
    expect(item('Manage')).toBe(manage);
    expect(item('Export')).toBe(exported);
  });

  it('the focus stays on its entry', async () => {
    await start([action('Manage'), action('Show folder')]);
    item('Manage').focus();
    await change([action('Reload'), action('Manage'), action('Show folder')]);
    expect(document.activeElement).toBe(item('Manage'));
    // Also when the entries change places, which moves the button in the page.
    await change([action('Show folder'), action('Reload'), action('Manage')]);
    expect(document.activeElement).toBe(item('Manage'));
    await change([action('Manage'), action('Show folder'), action('Reload')]);
    expect(document.activeElement).toBe(item('Manage'));
    expect(trigger().getAttribute('aria-expanded')).toBe('true');
  });

  it('an open submenu stays open at its entry, with its own entries', async () => {
    await start([sub('Vaults', [action('Notes'), action('Work')]), action('Manage')]);
    key(item('Vaults'), 'ArrowRight');
    await settle();
    const work = item('Work');
    work.focus();
    await change([action('Reload'), sub('Recent', [action('Old')]), sub('Vaults', [action('Home'), action('Notes'), action('Work')])]);
    expect(item('Vaults').getAttribute('aria-expanded')).toBe('true');
    expect(item('Recent').getAttribute('aria-expanded')).toBe('false');
    expect(item('Work')).toBe(work);
    expect(document.activeElement).toBe(work);
    key(work, 'ArrowLeft');
    expect(document.activeElement).toBe(item('Vaults'));
  });

  it('an entry that goes gives the focus to the title of its menu, never to its neighbour', async () => {
    await start([action('Manage'), action('Show folder')]);
    item('Manage').focus();
    await change([action('Show folder')]);
    expect(trigger().getAttribute('aria-expanded')).toBe('true');
    expect(document.activeElement).toBe(trigger());
  });

  it('an entry that goes from a submenu gives the focus to the entry of the submenu; that one gone, to the title', async () => {
    await start([sub('Vaults', [action('Notes'), action('Work')]), action('Manage')]);
    key(item('Vaults'), 'ArrowRight');
    await settle();
    expect(document.activeElement).toBe(item('Notes'));
    await change([sub('Vaults', [action('Work')]), action('Manage')]);
    expect(document.activeElement).toBe(item('Vaults'));
    item('Work').focus();
    // Nothing left to choose in it: its entry is disabled and takes no focus.
    await change([sub('Vaults', []), action('Manage')]);
    expect(document.activeElement).toBe(trigger());
    await change([sub('Vaults', [action('Work')]), action('Manage')]);
    item('Work').focus();
    await change([action('Manage')]);
    expect(document.activeElement).toBe(trigger());
    // Nothing is left open: the first Escape closes the menu.
    key(item('Manage'), 'Escape');
    await settle();
    expect(trigger().getAttribute('aria-expanded')).toBe('false');
  });

  it('entries of the same name do not break the menu, and an id tells them apart', async () => {
    await start([action('Notes'), action('Notes'), { kind: 'info', label: 'x' }, { kind: 'info', label: 'x' }]);
    expect(labels()).toEqual(['Notes', 'Notes']);
    await change([action('Notes', { id: 'b' })]);
    const b = item('Notes');
    await change([action('Notes', { id: 'a' }), action('Notes', { id: 'b' }), action('Notes', { id: 'b' })]);
    expect(entries()).toHaveLength(3);
    expect(entries()[1]).toBe(b);
  });

  it('an entry with an id keeps its button when its text changes', async () => {
    await start([action('Show 3 tasks', { id: 'show' })]);
    const show = entries()[0]!;
    show.focus();
    await change([action('Reload'), action('Show 4 tasks', { id: 'show' })]);
    expect(item('Show 4 tasks')).toBe(show);
    expect(document.activeElement).toBe(show);
  });

  it('a change of the items takes no focus from the page', async () => {
    await start([action('Manage')]);
    const field = document.body.appendChild(document.createElement('input'));
    field.focus();
    await change([action('Reload')]);
    expect(document.activeElement).toBe(field);
  });
});
