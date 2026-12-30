// @vitest-environment jsdom
// The shell in a DOM: the landmarks, what a view announces, what is remembered, the drawers and the focus, F6. jsdom has
// no layout and no container queries, so the form is set here as the stylesheet would (`--shell-form`); where the
// surfaces stand is checked in a real browser (`browser/shell.browser.cjs`).
import axe from 'axe-core';
import { createRawSnippet, flushSync, mount, tick, unmount } from 'svelte';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import Shell from './Shell.svelte';
import { fill } from './i18n';
import { checkFrame } from './shell-check';
import { shellTexts, ShellState, type RailItem, type ShellStore, type ShellView, type ShellWidth } from './shellState.svelte';

const html = (text: string) => createRawSnippet(() => ({ render: () => text }));
const get = (selector: string) => document.querySelector<HTMLElement>(selector);
const surface = (name: string) => get(`[data-surface="${name}"]`);
const focusIn = () => document.activeElement?.closest<HTMLElement>('[data-surface]')?.dataset['surface'];
const settle = async () => {
  flushSync();
  await tick();
  await tick();
};

class Memory implements ShellStore {
  kept = new Map<string, string>();
  getItem = (key: string) => this.kept.get(key) ?? null;
  setItem(key: string, value: string): void {
    this.kept.set(key, value);
  }
}

const LIST: ShellView = {
  id: 'list',
  label: 'List',
  side: {
    label: 'In Tasks',
    sections: [
      { id: 'views', label: 'Saved views', count: 2, content: html('<button id="mine">mine</button>') },
      { id: 'tags', label: 'Tags', open: false, content: html('<p>export</p>') },
    ],
  },
  aside: { label: 'Entry 7', content: html('<button id="finish">Finish</button>') },
};

let app: ReturnType<typeof mount> | undefined;
const observers = new Set<() => void>();
let store: Memory;
let shell: ShellState;
const areas = vi.fn();

beforeEach(() => {
  store = new Memory();
  vi.stubGlobal(
    'ResizeObserver',
    class {
      constructor(readonly callback: () => void) {}
      observe(): void {
        observers.add(this.callback);
      }
      disconnect(): void {
        observers.delete(this.callback);
      }
    },
  );
});
afterEach(async () => {
  if (app) await unmount(app);
  app = undefined;
  document.body.innerHTML = '';
  areas.mockReset();
  vi.unstubAllGlobals();
});

function start(view: ShellView | null = LIST, rail?: RailItem[]): void {
  shell = new ShellState('app.shell', store);
  if (view) shell.show(view);
  app = mount(Shell, {
    target: document.body,
    props: {
      shell,
      t: (key, params) => fill(shellTexts.en[key], params),
      rail: rail ?? [
        { id: 'tasks', label: 'Tasks', icon: html('<i>T</i>'), href: '#view=list', current: true, onselect: () => areas('tasks') },
        { id: 'plan', label: 'Plan', icon: html('<i>P</i>'), onselect: () => areas('plan') },
      ],
      bar: html('<button id="work">Work</button>'),
      tabs: html('<button id="tab">List</button>'),
      status: html('<span>saved</span>'),
      children: html('<div><button id="entry">Entry 7</button></div>'),
    },
  });
  flushSync();
}
/** What the container query of `shell.css` does. */
function form(width: ShellWidth): void {
  get('.kit-shell-frame')!.style.setProperty('--shell-form', width);
  for (const tell of [...observers]) tell();
  flushSync();
}
function press(key: string, init: KeyboardEventInit = {}): KeyboardEvent {
  const e = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...init });
  (document.activeElement ?? document.body).dispatchEvent(e);
  flushSync();
  return e;
}

it('has seven landmarks, each with a name, and axe finds nothing in any form', async () => {
  start();
  shell.set('aside', true);
  flushSync();
  const names = [...document.querySelectorAll('[data-surface]')].map((el) => `${el.tagName} ${el.getAttribute('aria-label')}`);
  expect(names).toEqual([
    'HEADER Header',
    'NAV Areas',
    'ASIDE In Tasks',
    'SECTION Views',
    'MAIN List',
    'ASIDE Entry 7',
    'FOOTER Status',
  ]);
  for (const width of ['wide', 'medium', 'narrow'] as const) {
    form(width);
    const { violations } = await axe.run(document.body, { rules: { 'color-contrast': { enabled: false } } });
    expect(violations.map((v) => v.id), width).toEqual([]);
  }
});

it('draws what the view announces, and nothing of a view that is gone', () => {
  start(null);
  expect(surface('side')).toBeNull();
  expect(surface('aside')).toBeNull();
  expect(document.querySelectorAll('[data-shell-open]')).toHaveLength(0);
  const leave = shell.show(LIST);
  flushSync();
  expect(surface('side')!.hidden).toBe(false);
  expect(surface('aside')!.hidden).toBe(true);
  expect(get('[data-section="views"] .kit-shell-count')!.textContent).toBe('2');
  // The next view came before the last one left (the order of two effects): it stays.
  shell.show({ id: 'document', aside: { label: 'Outline', content: html('<p>One</p>') }, start: { aside: true } });
  leave();
  flushSync();
  expect(surface('side')).toBeNull();
  expect(surface('aside')!.hidden).toBe(false);
  expect(surface('main')!.getAttribute('aria-label')).toBe('Content');
});

it('remembers per view what is open, how wide and what is folded, and per app the form of the rail', async () => {
  start();
  get('[data-shell-close="side"]')!.click();
  get('[data-shell-open="aside"]')!.click();
  await settle();
  shell.setSize('aside', 420);
  shell.setIcons(true);
  const tags = get('[data-section="tags"]') as HTMLDetailsElement;
  expect(tags.open).toBe(false);
  tags.open = true;
  tags.dispatchEvent(new Event('toggle'));
  await unmount(app!);
  document.body.innerHTML = '';

  start();
  expect(surface('side')!.hidden).toBe(true);
  expect(surface('aside')!.hidden).toBe(false);
  expect(get('.kit-shell-frame')!.style.getPropertyValue('--shell-aside-size')).toBe('420px');
  expect(get('.kit-shell-frame')!.style.getPropertyValue('--shell-side-size')).toBe('');
  expect(surface('rail')!.classList.contains('icons')).toBe(true);
  expect((get('[data-section="tags"]') as HTMLDetailsElement).open).toBe(true);
  expect((get('[data-section="views"]') as HTMLDetailsElement).open).toBe(true);
  // Another view of the same app begins as it says.
  shell.show({ ...LIST, id: 'board' });
  flushSync();
  expect(surface('side')!.hidden).toBe(false);
  expect(surface('aside')!.hidden).toBe(true);
  expect(shell.size('aside')).toBeNull();
  shell.show(LIST);
  shell.setSize('aside', null);
  expect(shell.size('aside')).toBeNull();
});

it('keeps what another tab wrote, and works on when the storage refuses', () => {
  start();
  const other = new ShellState('app.shell', store);
  other.show({ ...LIST, id: 'board' });
  other.set('side', false);
  shell.set('side', false);
  const again = new ShellState('app.shell', store);
  again.show({ ...LIST, id: 'board' });
  expect(again.isOpen('side')).toBe(false);
  again.show(LIST);
  expect(again.isOpen('side')).toBe(false);

  store.setItem = () => {
    throw new Error('full');
  };
  shell.set('side', true);
  shell.setIcons(true);
  expect(shell.isOpen('side')).toBe(true);
  store.getItem = () => {
    throw new Error('blocked');
  };
  expect(new ShellState('app.shell', store).icons).toBe(false);
  const none = new ShellState('app.shell', null);
  none.show(LIST);
  none.set('side', false);
  expect(none.isOpen('side')).toBe(false);
});

it('a button that folds a panel hands the focus to the one that opens it, and back', async () => {
  start();
  get('[data-shell-close="side"]')!.focus();
  get('[data-shell-close="side"]')!.click();
  await settle();
  expect(document.activeElement).toBe(get('[data-shell-open="side"]'));
  get('[data-shell-open="side"]')!.click();
  await settle();
  expect(document.activeElement).toBe(get('[data-shell-close="side"]'));
  // Opened by the app (an entry was chosen), the panel beside the content takes no focus.
  get('#entry')!.focus();
  shell.set('aside', true);
  await settle();
  expect(document.activeElement).toBe(get('#entry'));
});

it.each(['medium', 'narrow'] as const)('%s: a panel is a drawer over the inert content, with the focus, and gives it back', async (width) => {
  start();
  form(width);
  expect(surface('side')!.hidden).toBe(true);
  get('#entry')!.focus();
  shell.set('aside', true);
  await settle();
  expect(surface('aside')!.hidden).toBe(false);
  expect(surface('main')!.inert).toBe(true);
  expect(surface('tabs')!.inert).toBe(true);
  expect(surface('rail')!.inert ?? false).toBe(false);
  expect(document.activeElement).toBe(get('[data-shell-close="aside"]'));

  get('#finish')!.focus();
  expect(press('Escape').defaultPrevented).toBe(true);
  await settle();
  expect(surface('aside')!.hidden).toBe(true);
  expect(surface('main')!.inert).toBe(false);
  expect(document.activeElement).toBe(get('#entry'));

  // The other one after it: the place to go back to stays the entry.
  shell.set('aside', true);
  await settle();
  shell.set('side', true);
  await settle();
  expect(surface('aside')!.hidden).toBe(true);
  expect(document.activeElement).toBe(get('[data-shell-close="side"]'));
  get('.kit-shell-shade')!.click();
  await settle();
  expect(shell.drawer).toBeNull();
  expect(document.activeElement).toBe(get('#entry'));
  // A drawer is for now: nothing of it was kept.
  expect(store.kept.size).toBe(0);
});

it('a drawer leaves an Escape alone that something inside took, and a focus that went to the header', async () => {
  start();
  form('medium');
  shell.set('side', true);
  await settle();
  get('#mine')!.addEventListener('keydown', (e) => e.preventDefault(), { once: true });
  get('#mine')!.focus();
  press('Escape');
  expect(shell.drawer).toBe('side');
  get('#work')!.focus();
  shell.set('side', false);
  await settle();
  expect(document.activeElement).toBe(get('#work'));
});

it('a drawer stays while its view announces itself anew, and goes with the view', () => {
  start();
  form('medium');
  shell.set('aside', true);
  shell.show({ ...LIST, aside: { ...LIST.aside!, label: 'Entry 8' } });
  flushSync();
  expect(shell.drawer).toBe('aside');
  expect(surface('aside')!.getAttribute('aria-label')).toBe('Entry 8');
  shell.show({ ...LIST, id: 'board' });
  expect(shell.drawer).toBeNull();
});

it('opened with its choice, a panel is seen as soon as the view announces it', () => {
  start({ ...LIST, aside: undefined });
  shell.toggle('aside');
  shell.show(LIST);
  flushSync();
  expect(surface('aside')!.hidden).toBe(true);
  shell.show({ ...LIST, aside: undefined });
  shell.set('aside', true);
  flushSync();
  expect(surface('aside')).toBeNull();
  shell.show(LIST);
  flushSync();
  expect(surface('aside')!.hidden).toBe(false);
});

it('gives the content the focus of a panel that the new form does not show', async () => {
  start();
  get('#mine')!.focus();
  form('medium');
  await settle();
  expect(document.activeElement).toBe(surface('main'));
  shell.set('side', true);
  await settle();
  form('wide');
  expect(shell.drawer).toBeNull();
  expect(surface('side')!.hidden).toBe(false);
});

it('the splitter and its buttons set the width of a panel: seen at once, kept at the end', async () => {
  start();
  shell.set('aside', true);
  flushSync();
  const wide = { side: 208, aside: 344 };
  for (const part of ['side', 'aside'] as const) {
    const seen = () => get('.kit-shell-frame')!.style.getPropertyValue(`--shell-${part}-size`);
    surface(part)!.getBoundingClientRect = () => ({ width: parseInt(seen() || String(wide[part]), 10) }) as DOMRect;
    const splitter = surface(part)!.querySelector<HTMLElement>('[role="separator"]')!;
    expect(splitter.getAttribute('aria-label')).toBe(`Width: ${part === 'side' ? 'In Tasks' : 'Entry 7'}`);
    get(`[data-shell-size="${part}-wider"]`)!.click();
    await settle();
    expect(seen()).toBe(`${wide[part] + 16}px`);
    expect(shell.size(part)).toBe(wide[part] + 16);
    for (let i = 0; i < 2; i++) {
      get(`[data-shell-size="${part}-narrower"]`)!.click();
      await settle();
    }
    expect(shell.size(part)).toBeLessThan(wide[part]);
    // The way of a drag is only drawn: the storage hears of its end alone.
    const kept = store.kept.get('app.shell');
    const point = async (type: string, x: number) => {
      const e = new MouseEvent(type, { bubbles: true, cancelable: true, clientX: x, button: 0 });
      Object.defineProperty(e, 'pointerId', { value: 1 });
      splitter.dispatchEvent(e);
      await settle();
    };
    await point('pointerdown', 500);
    await point('pointermove', part === 'side' ? 560 : 440);
    expect(seen()).toBe(`${wide[part] - 16 + 60}px`);
    expect(store.kept.get('app.shell')).toBe(kept);
    await point('pointerup', part === 'side' ? 560 : 440);
    expect(shell.size(part)).toBe(wide[part] - 16 + 60);
    press('Delete');
    await settle();
    expect(shell.size(part)).toBeNull();
    expect(seen()).toBe('');
  }
  surface('side')!.querySelector<HTMLElement>('[role="separator"]')!.focus();
  press('Enter');
  await settle();
  expect(surface('side')!.hidden).toBe(true);
  expect(document.activeElement).toBe(get('[data-shell-open="side"]'));
  form('narrow');
  shell.set('aside', true);
  await settle();
  expect(document.querySelectorAll('[role="separator"], [data-shell-size]')).toHaveLength(0);
});

it('F6 goes through the surfaces that are seen, to where the focus was, and Shift+F6 back', () => {
  start();
  get('#entry')!.focus();
  const seen: (string | undefined)[] = [];
  for (let i = 0; i < 6; i++) {
    expect(press('F6').defaultPrevented).toBe(true);
    seen.push(focusIn());
  }
  // The panel on the right is closed; the status bar has no control, so it takes the focus itself.
  expect(seen).toEqual(['status', 'bar', 'rail', 'side', 'tabs', 'main']);
  expect(document.activeElement).toBe(get('#entry'));
  press('F6', { shiftKey: true });
  expect(focusIn()).toBe('tabs');
  press('F6', { ctrlKey: true });
  expect(focusIn()).toBe('tabs');
});

it('has no rail with one area, says so on the frame, and F6 goes on without it', async () => {
  const one = { id: 'tasks', label: 'Tasks', icon: html('<i>T</i>'), current: true };
  start(LIST, [one]);
  for (const width of ['wide', 'medium', 'narrow'] as const) {
    form(width);
    expect(surface('rail'), width).toBeNull();
    expect(document.querySelectorAll('.kit-shell-rail-item'), width).toHaveLength(0);
  }
  form('wide');
  expect(get('.kit-shell-frame')!.dataset['areas']).toBe('one');
  // the tab strip of this test is a bare button; the frame itself is whole
  expect(checkFrame()).toEqual(['tabs: no tab list']);
  get('#entry')!.focus();
  const seen = Array.from({ length: 5 }, () => (press('F6'), focusIn()));
  expect(seen).toEqual(['status', 'bar', 'side', 'tabs', 'main']);
  await unmount(app!);
  start(LIST, [one, { ...one, id: 'plan', label: 'Plan', current: false }]);
  expect(surface('rail')).not.toBeNull();
  expect(get('.kit-shell-frame')!.hasAttribute('data-areas')).toBe(false);
});

it('F6 enters the content itself the first time, skips what is inert, and leaves a dialog alone', async () => {
  start();
  get('#tab')!.focus();
  press('F6');
  expect(document.activeElement).toBe(surface('main'));
  form('medium');
  shell.set('side', true);
  await settle();
  press('F6');
  expect(focusIn()).toBe('status');
  const dialog = document.createElement('dialog');
  dialog.innerHTML = '<button id="ok">OK</button>';
  dialog.setAttribute('open', '');
  document.body.append(dialog);
  get('#ok')!.focus();
  expect(press('F6').defaultPrevented).toBe(false);
  expect(document.activeElement).toBe(get('#ok'));
});

it('the rail leads to an area: by the app, or by the browser when a key is held', () => {
  start();
  const link = get('[data-rail="tasks"]')!;
  expect(link.tagName).toBe('A');
  expect(link.getAttribute('aria-current')).toBe('page');
  const click = (init: MouseEventInit = {}) => {
    const e = new MouseEvent('click', { bubbles: true, cancelable: true, ...init });
    link.dispatchEvent(e);
    return e.defaultPrevented;
  };
  expect(click()).toBe(true);
  expect(areas).toHaveBeenCalledExactlyOnceWith('tasks');
  expect(click({ ctrlKey: true })).toBe(false);
  expect(areas).toHaveBeenCalledTimes(1);
  get('[data-rail="plan"]')!.click();
  expect(areas).toHaveBeenLastCalledWith('plan');
});

it('the way to skip leads to the content and leaves the address alone', () => {
  start();
  const e = new MouseEvent('click', { bubbles: true, cancelable: true });
  get('.kit-shell-skip')!.dispatchEvent(e);
  expect(document.activeElement).toBe(surface('main'));
  expect(e.defaultPrevented).toBe(true);
});

it('has the same words in both languages', () => {
  expect(Object.keys(shellTexts.de)).toEqual(Object.keys(shellTexts.en));
});
