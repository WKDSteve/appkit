// @vitest-environment jsdom
// The keys of the menu bar, in a DOM: the component is mounted and the keys are sent to it.
import { flushSync, mount, tick, unmount } from 'svelte';

// The focus goes to an item one tick after the menu is drawn (open() waits for it).
const settle = async (): Promise<void> => {
  await tick();
  await tick();
};
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import MenuBar from './MenuBar.svelte';
import type { Menu } from './menu';

const picked: string[] = [];
const menus: Menu[] = [
  {
    id: 'project',
    label: 'Project',
    mnemonic: 'o',
    items: [
      { kind: 'action', label: 'New', onselect: () => picked.push('New'), shortcut: 'Ctrl+N' },
      { kind: 'section', label: 'Vault' },
      { kind: 'action', label: 'Open vault', onselect: () => picked.push('Open vault') },
      { kind: 'action', label: 'Off', onselect: () => {}, disabled: true },
      { kind: 'action', label: 'Options', onselect: () => picked.push('Options') },
    ],
  },
  { id: 'view', label: 'View', mnemonic: 'v', items: [{ kind: 'action', label: 'Zoom', onselect: () => {} }] },
];

let app: ReturnType<typeof mount> | undefined;
beforeEach(() => {
  picked.length = 0;
  document.body.innerHTML = '';
  app = mount(MenuBar, { target: document.body, props: { menus, label: 'Menu' } });
  flushSync();
});
afterEach(async () => {
  if (app) await unmount(app);
  app = undefined;
  vi.restoreAllMocks();
});

const key = (target: EventTarget, k: string, init: KeyboardEventInit = {}): KeyboardEvent => {
  const e = new KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true, ...init });
  target.dispatchEvent(e);
  return e;
};
const popup = (id: string) => document.querySelector(`[data-menu="${id}"]`);
const active = () => (document.activeElement as HTMLElement | null)?.textContent?.trim();
const trigger = (id: string) => document.querySelector<HTMLButtonElement>(`button.mb-trigger[data-for="${id}"]`)!;

describe('MenuBar keys', () => {
  it('opens the menu of an Alt+letter and puts the focus on its first item', async () => {
    const e = key(document.body, 'o', { altKey: true });
    await settle();
    expect(e.defaultPrevented).toBe(true);
    expect(popup('project')).not.toBeNull();
    expect(active()).toContain('New');
  });

  it('finds the mnemonic by the physical key where Alt+letter writes another character', async () => {
    key(document.body, 'å', { altKey: true, code: 'KeyV' });
    await settle();
    expect(popup('view')).not.toBeNull();
  });

  it('leaves Alt+letter alone with another modifier, when it was handled, and behind a modal dialog', async () => {
    key(document.body, 'o', { altKey: true, ctrlKey: true });
    key(document.body, 'o', { altKey: true, shiftKey: true });
    const handled = new KeyboardEvent('keydown', { key: 'o', altKey: true, bubbles: true, cancelable: true });
    handled.preventDefault();
    document.body.dispatchEvent(handled);
    await settle();
    expect(popup('project')).toBeNull();
    const real = document.querySelector.bind(document);
    vi.spyOn(document, 'querySelector').mockImplementation((sel: string) =>
      sel === 'dialog:modal' ? document.createElement('dialog') : real(sel),
    );
    key(document.body, 'o', { altKey: true });
    await settle();
    expect(popup('project')).toBeNull();
  });

  it('goes to the item that starts with the typed letter, skips a disabled one, and wraps', async () => {
    key(document.body, 'o', { altKey: true });
    await settle();
    expect(active()).toContain('New');
    key(document.activeElement!, 'o');
    expect(active()).toContain('Open vault');
    key(document.activeElement!, 'o'); // "Off" is disabled: next is Options
    expect(active()).toContain('Options');
    key(document.activeElement!, 'o');
    expect(active()).toContain('Open vault');
  });

  it('walks the items with the arrows, over the end, and closes with Escape onto the trigger', async () => {
    key(document.body, 'o', { altKey: true });
    await settle();
    key(document.activeElement!, 'ArrowDown');
    expect(active()).toContain('Open vault');
    key(document.activeElement!, 'ArrowUp');
    key(document.activeElement!, 'ArrowUp');
    expect(active()).toContain('Options');
    const esc = key(document.activeElement!, 'Escape');
    await settle();
    expect(esc.defaultPrevented).toBe(true);
    expect(popup('project')).toBeNull();
    expect(document.activeElement).toBe(trigger('project'));
  });

  it('changes to the next menu with Right and chooses with Enter on a click', async () => {
    key(trigger('project'), 'ArrowDown');
    await settle();
    key(document.activeElement!, 'ArrowRight');
    await settle();
    expect(popup('project')).toBeNull();
    expect(active()).toContain('Zoom');
    key(document.activeElement!, 'ArrowLeft');
    await settle();
    (document.activeElement as HTMLElement).click();
    await settle();
    expect(picked).toEqual(['New']);
    expect(popup('project')).toBeNull();
  });
});

describe('MenuBar in a narrow window', () => {
  const pointer = (target: EventTarget, type: string, pointerType = 'mouse'): void => {
    target.dispatchEvent(new PointerEvent(type, { bubbles: true, pointerType }));
  };

  it('switches the open menu on a move of the pointer, not on an enter without a move (a scroll)', async () => {
    trigger('project').click();
    await settle();
    expect(popup('project')).not.toBeNull();
    // A scroll under the resting pointer: the browser reports an enter, but nothing moved.
    trigger('view').dispatchEvent(new MouseEvent('mouseenter'));
    pointer(trigger('view'), 'pointerenter');
    await settle();
    expect(popup('project')).not.toBeNull();
    expect(popup('view')).toBeNull();
    // A finger that slides over the bar does not switch either.
    pointer(trigger('view'), 'pointermove', 'touch');
    await settle();
    expect(popup('view')).toBeNull();
    pointer(trigger('view'), 'pointermove');
    await settle();
    expect(popup('project')).toBeNull();
    expect(popup('view')).not.toBeNull();
  });

  it('moves a popup that would reach past the right edge into the window', async () => {
    // Where the browser would draw it: View at 173 px, the popup 13rem wide, in a window of 375 px.
    vi.spyOn(window, 'innerWidth', 'get').mockReturnValue(375);
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
      const shifted = this.style.left ? parseFloat(this.style.left) : 0;
      return new DOMRect(173 + shifted, 40, 237, 200);
    });
    trigger('view').click();
    await settle();
    const box = popup('view') as HTMLElement;
    // jsdom has no layout: the popup's own offset is 0, so `left` is the shift.
    expect(box.style.left).toBe('-43px');
    expect(box.style.right).toBe('auto');
    // Never by a transform: that would make the popup the frame of a fixed submenu inside it, clipped by its scroll.
    expect(box.style.translate).toBe('');
    expect(box.style.transform).toBe('');
    // A wider window: it goes back where the bar puts it.
    vi.spyOn(window, 'innerWidth', 'get').mockReturnValue(1024);
    window.dispatchEvent(new Event('resize'));
    expect(box.style.left).toBe('');
    expect(box.style.right).toBe('');
  });
});

describe('MenuBar opens an item apart', () => {
  const opened: string[] = [];
  const apartMenus: Menu[] = [
    {
      id: 'view',
      label: 'View',
      items: [
        {
          kind: 'radio',
          label: 'Plan',
          checked: false,
          onselect: () => picked.push('Plan'),
          onopennew: () => opened.push('Plan'),
        },
        { kind: 'radio', label: 'Board', checked: true, onselect: () => picked.push('Board') },
        {
          kind: 'action',
          label: 'Off',
          disabled: true,
          onselect: () => picked.push('Off'),
          onopennew: () => opened.push('Off'),
        },
      ],
    },
  ];
  const item = (label: string) =>
    [...document.querySelectorAll<HTMLButtonElement>('button.mb-item')].find((b) => b.textContent?.includes(label))!;
  const mouse = (target: EventTarget, type: string, init: MouseEventInit): MouseEvent => {
    const e = new MouseEvent(type, { bubbles: true, cancelable: true, ...init });
    target.dispatchEvent(e);
    return e;
  };

  beforeEach(async () => {
    opened.length = 0;
    if (app) await unmount(app);
    document.body.innerHTML = '';
    app = mount(MenuBar, { target: document.body, props: { menus: apartMenus, label: 'Menu', initialOpen: 'view' } });
    flushSync();
  });

  it('a middle click opens it apart and closes the menu; its press starts no autoscroll', async () => {
    expect(mouse(item('Plan'), 'mousedown', { button: 1 }).defaultPrevented).toBe(true);
    expect(mouse(item('Plan'), 'auxclick', { button: 1 }).defaultPrevented).toBe(true);
    await settle();
    expect(opened).toEqual(['Plan']);
    expect(picked).toEqual([]);
    expect(popup('view')).toBeNull();
  });

  it('Ctrl+click and Cmd+click open it apart, a plain click chooses it', async () => {
    mouse(item('Plan'), 'click', { button: 0, ctrlKey: true });
    await settle();
    await trigger('view').click();
    await settle();
    mouse(item('Plan'), 'click', { button: 0, metaKey: true });
    await settle();
    trigger('view').click();
    await settle();
    item('Plan').click();
    expect(opened).toEqual(['Plan', 'Plan']);
    expect(picked).toEqual(['Plan']);
  });

  it('Ctrl+Enter opens it apart from the keyboard', async () => {
    const e = key(item('Plan'), 'Enter', { ctrlKey: true });
    await settle();
    expect(e.defaultPrevented).toBe(true);
    expect(opened).toEqual(['Plan']);
    expect(picked).toEqual([]);
  });

  it('an item without the way apart, and a disabled one, do nothing on a middle click; Ctrl+click chooses it', async () => {
    expect(mouse(item('Board'), 'mousedown', { button: 1 }).defaultPrevented).toBe(false);
    mouse(item('Board'), 'auxclick', { button: 1 });
    mouse(item('Off'), 'auxclick', { button: 1 });
    await settle();
    expect(opened).toEqual([]);
    expect(picked).toEqual([]);
    expect(popup('view')).not.toBeNull();
    mouse(item('Board'), 'click', { button: 0, ctrlKey: true });
    expect(picked).toEqual(['Board']);
  });
});

describe('MenuBar shows an item with an address as a link', () => {
  const opened: string[] = [];
  const linkMenus: Menu[] = [
    {
      id: 'view',
      label: 'View',
      items: [
        {
          kind: 'radio',
          label: 'Plan',
          checked: false,
          href: '/#view=plan',
          onselect: () => picked.push('Plan'),
          onopennew: () => opened.push('Plan'),
        },
        { kind: 'radio', label: 'Board', checked: true, href: '/#view=board', onselect: () => picked.push('Board') },
        { kind: 'action', label: 'Off', disabled: true, href: '/#view=off', onselect: () => picked.push('Off') },
        { kind: 'action', label: 'Zoom', onselect: () => picked.push('Zoom') },
      ],
    },
  ];
  const item = (label: string) =>
    [...document.querySelectorAll<HTMLElement>('.mb-item')].find((b) => b.textContent?.includes(label))!;
  const mouse = (target: EventTarget, type: string, init: MouseEventInit): MouseEvent => {
    const e = new MouseEvent(type, { bubbles: true, cancelable: true, ...init });
    target.dispatchEvent(e);
    return e;
  };

  beforeEach(async () => {
    opened.length = 0;
    if (app) await unmount(app);
    document.body.innerHTML = '';
    app = mount(MenuBar, { target: document.body, props: { menus: linkMenus, label: 'Menu', initialOpen: 'view' } });
    flushSync();
  });

  it('is an <a> with the address and the role of its kind; a disabled one and one without stay buttons', () => {
    const plan = item('Plan');
    expect(plan.tagName).toBe('A');
    expect(plan.getAttribute('href')).toBe('/#view=plan');
    expect(plan.getAttribute('role')).toBe('menuitemradio');
    expect(plan.getAttribute('type')).toBeNull();
    expect(item('Off').tagName).toBe('BUTTON');
    expect((item('Off') as HTMLButtonElement).disabled).toBe(true);
    expect(item('Zoom').tagName).toBe('BUTTON');
  });

  it('a plain click chooses it in the page and does not follow the link', () => {
    const e = mouse(item('Board'), 'click', { button: 0 });
    expect(e.defaultPrevented).toBe(true);
    expect(picked).toEqual(['Board']);
  });

  it("Ctrl+click and Shift+click of a link without the way apart are the browser's", () => {
    expect(mouse(item('Board'), 'click', { button: 0, ctrlKey: true }).defaultPrevented).toBe(false);
    expect(mouse(item('Board'), 'click', { button: 0, shiftKey: true }).defaultPrevented).toBe(false);
    expect(picked).toEqual([]);
  });

  it('Ctrl+click of a link with the way apart takes that way (the session goes with it)', async () => {
    const e = mouse(item('Plan'), 'click', { button: 0, ctrlKey: true });
    await settle();
    expect(e.defaultPrevented).toBe(true);
    expect(opened).toEqual(['Plan']);
    expect(picked).toEqual([]);
  });

  it('Alt+click does not save the link: it chooses the item', () => {
    expect(mouse(item('Board'), 'click', { button: 0, altKey: true }).defaultPrevented).toBe(true);
    expect(picked).toEqual(['Board']);
  });

  it('a middle click of a link without the way apart is left to the browser', () => {
    expect(mouse(item('Board'), 'mousedown', { button: 1 }).defaultPrevented).toBe(false);
    expect(mouse(item('Board'), 'auxclick', { button: 1 }).defaultPrevented).toBe(false);
    expect(picked).toEqual([]);
  });

  it('Space chooses a link as it does a button, and the arrows walk links and buttons alike', async () => {
    item('Plan').focus();
    key(item('Plan'), 'ArrowDown');
    expect(document.activeElement).toBe(item('Board'));
    key(item('Board'), 'ArrowDown');
    expect(document.activeElement).toBe(item('Zoom'));
    const e = key(item('Board'), ' ');
    await settle();
    expect(e.defaultPrevented).toBe(true);
    expect(picked).toEqual(['Board']);
  });
});

describe('MenuBar tells a menu that it opens', () => {
  const opened: string[] = [];
  const told: Menu[] = [
    { id: 'project', label: 'Project', mnemonic: 'o', onopen: () => opened.push('project'), items: [{ kind: 'action', label: 'New', onselect: () => {} }, { kind: 'action', label: 'Old', onselect: () => {} }] },
    {
      id: 'view',
      label: 'View',
      onopen: () => {
        opened.push('view');
        throw new Error('a hook that fails');
      },
      items: [{ kind: 'action', label: 'Zoom', onselect: () => {} }],
    },
  ];

  beforeEach(async () => {
    if (app) await unmount(app);
    opened.length = 0;
    document.body.innerHTML = '';
    app = mount(MenuBar, { target: document.body, props: { menus: told, label: 'Menu' } });
    flushSync();
  });

  it('once per opening, not for the keys inside it, and again when it opens again', async () => {
    trigger('project').click();
    await settle();
    expect(opened).toEqual(['project']);
    key(trigger('project'), 'ArrowDown');
    await settle();
    key(document.activeElement!, 'ArrowDown');
    await settle();
    expect(opened).toEqual(['project']);
    trigger('project').click();
    await settle();
    expect(popup('project')).toBeNull();
    trigger('project').click();
    await settle();
    expect(opened).toEqual(['project', 'project']);
  });

  it('a hook that throws does not keep the menu shut', async () => {
    trigger('view').click();
    await settle();
    expect(opened).toEqual(['view']);
    expect(popup('view')).not.toBeNull();
  });

  it('a menu open from the start (initialOpen) is told once, and again only when it opens again', async () => {
    if (app) await unmount(app);
    opened.length = 0;
    document.body.innerHTML = '';
    app = mount(MenuBar, { target: document.body, props: { menus: told, label: 'Menu', initialOpen: 'project' } });
    flushSync();
    await settle();
    expect(popup('project')).not.toBeNull();
    expect(opened).toEqual(['project']);
    key(trigger('project'), 'ArrowDown');
    await settle();
    expect(opened).toEqual(['project']);
    trigger('project').click();
    await settle();
    trigger('project').click();
    await settle();
    expect(opened).toEqual(['project', 'project']);
  });

  it('a bar with no menu open from the start tells none', async () => {
    await settle();
    expect(opened).toEqual([]);
  });
});

describe('MenuBar keeps a scrolling menu reachable by the keyboard', () => {
  // jsdom has no layout: a popup "scrolls" when its content is taller than its box.
  const heights = (scroll: number, client: number): void => {
    vi.spyOn(HTMLElement.prototype, 'scrollHeight', 'get').mockImplementation(function (this: HTMLElement) {
      return this.classList.contains('mb-popup') ? scroll : 0;
    });
    vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockImplementation(function (this: HTMLElement) {
      return this.classList.contains('mb-popup') ? client : 0;
    });
  };

  it('makes a popup that scrolls a tab stop of its own (axe scrollable-region-focusable)', async () => {
    heights(900, 300);
    trigger('project').click();
    await settle();
    expect(popup('project')?.getAttribute('tabindex')).toBe('0');
  });

  it('leaves a popup that fits without a tab stop', async () => {
    heights(200, 200);
    trigger('project').click();
    await settle();
    expect(popup('project')?.hasAttribute('tabindex')).toBe(false);
  });

  it('takes the tab stop away when the window grows and the popup fits', async () => {
    heights(900, 300);
    trigger('project').click();
    await settle();
    heights(900, 900);
    window.dispatchEvent(new Event('resize'));
    expect(popup('project')?.hasAttribute('tabindex')).toBe(false);
  });
});

describe('MenuBar keys on the right of an item', () => {
  const mountWith = async (items: Menu['items']): Promise<void> => {
    if (app) await unmount(app);
    document.body.innerHTML = '';
    app = mount(MenuBar, { target: document.body, props: { menus: [{ id: 'go', label: 'Go', items }], label: 'Menu' } });
    flushSync();
    trigger('go').click();
    await settle();
  };
  const item = (label: string) => [...document.querySelectorAll<HTMLElement>('.mb-item')].find((b) => b.textContent?.includes(label))!;

  it('shows a sequence on the right, not translated, and hides it from a screen reader', async () => {
    await mountWith([{ kind: 'action', label: 'Projects', onselect: () => {}, keys: 'g p', hint: 'Press g, then p' }]);
    const span = item('Projects').querySelector<HTMLElement>('.mb-keys')!;
    expect(span.textContent).toBe('g p');
    expect(span.getAttribute('translate')).toBe('no');
    expect(span.getAttribute('aria-hidden')).toBe('true');
  });

  it('is no aria-keyshortcuts: that stays with a real shortcut', async () => {
    await mountWith([
      { kind: 'action', label: 'Projects', onselect: () => {}, keys: 'g p' },
      { kind: 'action', label: 'New', onselect: () => {}, shortcut: 'Ctrl+N', keys: 'g n' },
    ]);
    expect(item('Projects').hasAttribute('aria-keyshortcuts')).toBe(false);
    expect(item('New').getAttribute('aria-keyshortcuts')).toBe('Control+N');
    expect(item('New').querySelector('.mb-keys')?.textContent).toBe('g n');
    expect(item('New').querySelector('.mb-shortcut')?.textContent).toBe('Ctrl+N');
  });

  it('leaves an item without keys as it was', async () => {
    await mountWith([{ kind: 'check', label: 'Compact', checked: true, onselect: () => {} }]);
    expect(item('Compact').querySelector('.mb-keys')).toBeNull();
  });
});
