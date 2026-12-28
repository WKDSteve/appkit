// @vitest-environment jsdom
// The button with a short choice under it: an entry runs once and closes the choice, one that cannot be chosen says why,
// Escape and a press elsewhere close it, and a button that is switched off does not open.
import { flushSync, mount, tick, unmount } from 'svelte';
import { afterEach, describe, expect, it, vi } from 'vitest';
import ChoiceMenu, { type Choice } from './ChoiceMenu.svelte';

let app: ReturnType<typeof mount> | undefined;
afterEach(async () => {
  if (app) await unmount(app);
  app = undefined;
  document.body.innerHTML = '';
});

const upload = vi.fn();
const photo = vi.fn();
const blocked = vi.fn();
const choices: Choice[] = [
  { id: 'upload', label: 'Upload a file', onselect: upload },
  { id: 'photo', label: 'Take a photo', reason: 'No camera here.', onselect: photo },
];

function build(extra: Record<string, unknown> = {}): HTMLDetailsElement {
  for (const spy of [upload, photo, blocked]) spy.mockClear();
  app = mount(ChoiceMenu, {
    target: document.body,
    props: { name: 'image', label: 'Image', choices, onblocked: blocked, ...extra },
  });
  flushSync();
  return document.querySelector('details')!;
}
const summary = (menu: Element) => menu.querySelector('summary')!;
const entry = (menu: Element, id: string) => menu.querySelector<HTMLButtonElement>(`[data-choice-id="${id}"]`)!;
/** The element says that it opened with an event of its own, after the click. */
async function open(menu: HTMLDetailsElement): Promise<void> {
  summary(menu).click();
  menu.dispatchEvent(new Event('toggle'));
  await tick();
  flushSync();
}

describe('ChoiceMenu', () => {
  it('runs an entry once, closes, and gives the focus back to its button', async () => {
    const menu = build();
    await open(menu);
    expect(menu.open).toBe(true);
    expect(menu.querySelector('.popup')?.classList.contains('placed')).toBe(true);
    entry(menu, 'upload').click();
    flushSync();
    expect(upload).toHaveBeenCalledTimes(1);
    expect(menu.open).toBe(false);
    expect(document.activeElement).toBe(summary(menu));
  });

  it('keeps an entry that cannot be chosen pressable, with its reason, and tells instead of running it', async () => {
    const menu = build();
    await open(menu);
    const no = entry(menu, 'photo');
    expect(no.getAttribute('aria-disabled')).toBe('true');
    expect(no.disabled).toBe(false);
    expect(no.textContent).toContain('No camera here.');
    no.click();
    flushSync();
    expect(photo).not.toHaveBeenCalled();
    expect(blocked).toHaveBeenCalledWith(choices[1]);
    expect(menu.open).toBe(true);
  });

  it('closes with Escape, takes the key, and gives the focus back', async () => {
    const menu = build();
    await open(menu);
    const outer = vi.fn();
    // Svelte hears the key at the element the app is mounted in: what lies above it must not hear it as well.
    window.addEventListener('keydown', outer);
    entry(menu, 'photo').focus();
    entry(menu, 'photo').dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
    flushSync();
    expect(menu.open).toBe(false);
    expect(document.activeElement).toBe(summary(menu));
    window.removeEventListener('keydown', outer);
    expect(outer).not.toHaveBeenCalled();
  });

  it('closes with a press or the focus elsewhere, and with a scroll of the page, not with one inside', async () => {
    const beside = document.createElement('button');
    for (const leave of [
      () => beside.dispatchEvent(new Event('pointerdown', { bubbles: true })),
      () => beside.dispatchEvent(new Event('focusin', { bubbles: true })),
      () => document.dispatchEvent(new Event('scroll')),
    ]) {
      const menu = build();
      document.body.append(beside);
      await open(menu);
      menu.querySelector('.popup')!.dispatchEvent(new Event('scroll'));
      flushSync();
      expect(menu.open).toBe(true);
      leave();
      flushSync();
      expect(menu.open).toBe(false);
      if (app) await unmount(app);
      app = undefined;
    }
  });

  it('does not open while it is switched off, and is no stop of the keyboard then', () => {
    const menu = build({ disabled: true });
    summary(menu).click();
    flushSync();
    expect(menu.open).toBe(false);
    expect(summary(menu).getAttribute('aria-disabled')).toBe('true');
    expect(summary(menu).tabIndex).toBe(-1);
  });

  it('shows a short word on the button and keeps its name', () => {
    const menu = build({ short: 'More' });
    expect(summary(menu).textContent).toContain('More');
    expect(summary(menu).getAttribute('aria-label')).toBe('Image');
    expect(menu.querySelector('[role="group"]')?.getAttribute('aria-label')).toBe('Image');
  });
});
