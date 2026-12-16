// @vitest-environment jsdom
// The emoji picker: it loads the emojis when it opens, shows a group or the hits of a search, moves between the emojis
// by keys, and hands a choice to the app.
import { flushSync, mount, tick, unmount } from 'svelte';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import EmojiPicker from './EmojiPicker.svelte';
import { emojiPickerLabels, loadEmojis } from './emoji';
import { kitTexts, lookup } from './i18n';

const labels = emojiPickerLabels((key) => lookup(kitTexts.en, key));

// jsdom has a dialog but no modal: showModal() and close() only flip `open`.
beforeEach(() => {
  HTMLDialogElement.prototype.showModal = function (this: HTMLDialogElement) {
    this.setAttribute('open', '');
  };
  HTMLDialogElement.prototype.close = function (this: HTMLDialogElement) {
    this.removeAttribute('open');
    this.dispatchEvent(new Event('close'));
  };
});

let app: ReturnType<typeof mount> | undefined;
afterEach(async () => {
  if (app) await unmount(app);
  app = undefined;
  document.body.innerHTML = '';
});

async function show(lang: 'en' | 'de' = 'en') {
  const onpick = vi.fn();
  const onclose = vi.fn();
  await loadEmojis(lang);
  app = mount(EmojiPicker, { target: document.body, props: { open: true, lang, labels, onpick, onclose } });
  flushSync();
  // the data come from a promise that is already settled
  for (let i = 0; i < 4; i++) await tick();
  return { onpick, onclose };
}

const buttons = () => [...document.querySelectorAll<HTMLButtonElement>('ul.emojis button')];
const search = () => document.querySelector<HTMLInputElement>('input[type="search"]')!;
const state = () => document.querySelector('[role="status"]')?.textContent?.trim();
async function type(text: string) {
  const input = search();
  input.value = text;
  input.dispatchEvent(new Event('input', { bubbles: true }));
  flushSync();
  await tick();
}
async function key(target: Element, name: string) {
  target.dispatchEvent(new KeyboardEvent('keydown', { key: name, bubbles: true, cancelable: true }));
  // the picker moves the focus after a tick of its own
  await tick();
  await tick();
}

describe('EmojiPicker', () => {
  it('holds nothing while it is shut', async () => {
    app = mount(EmojiPicker, { target: document.body, props: { open: false, lang: 'en', labels, onpick: vi.fn(), onclose: vi.fn() } });
    flushSync();
    expect(document.querySelector('dialog')?.textContent?.trim()).toBe('');
  });

  it('opens at the first group with the focus in the search, each emoji named', async () => {
    await show();
    expect(document.activeElement).toBe(search());
    const select = document.querySelector('select')!;
    expect(select.selectedOptions[0]?.textContent).toMatch(/smileys/i);
    expect(buttons().length).toBeGreaterThan(50);
    expect(buttons()[0]?.getAttribute('aria-label')).toBe('grinning face');
    expect(state()).toBe(`Shown: ${buttons().length}`);
    // one tab stop in the list
    expect(buttons().filter((b) => b.tabIndex === 0)).toHaveLength(1);
  });

  it('shows the hits of a search instead of a group, and says when none', async () => {
    await show();
    await type('rocket');
    expect(document.querySelector('select')).toBeNull();
    expect(buttons().map((b) => b.textContent)).toContain('🚀');
    await type('qqqqzz');
    expect(buttons()).toHaveLength(0);
    expect(state()).toBe('No emoji has this name.');
  });

  it('draws at most 200 hits of a search and says so', async () => {
    await show();
    await type('f');
    expect(buttons()).toHaveLength(200);
    expect(state()).toBe('The first 200 hits; type more to narrow them.');
  });

  it('draws a whole group, also one of more than 200 emojis', async () => {
    const data = await loadEmojis('en');
    const sizes = new Map<number, number>();
    for (const e of data.emojis) sizes.set(e.group, (sizes.get(e.group) ?? 0) + 1);
    const [big, size] = [...sizes].toSorted((a, b) => b[1] - a[1])[0]!;
    expect(size).toBeGreaterThan(200);
    await show();
    const select = document.querySelector('select')!;
    select.value = String(big);
    select.dispatchEvent(new Event('change', { bubbles: true }));
    flushSync();
    await tick();
    expect(buttons()).toHaveLength(size);
    expect(state()).toBe(`Shown: ${size}`);
  });

  it('moves by the arrow keys, a row is eight, Up from the first row goes back to the search', async () => {
    await show();
    await key(search(), 'ArrowDown');
    expect(document.activeElement).toBe(buttons()[0]);
    await key(buttons()[0]!, 'ArrowRight');
    expect(document.activeElement).toBe(buttons()[1]);
    await key(buttons()[1]!, 'ArrowDown');
    expect(document.activeElement).toBe(buttons()[9]);
    expect(buttons()[9]?.tabIndex).toBe(0);
    await key(buttons()[9]!, 'End');
    expect(document.activeElement).toBe(buttons().at(-1));
    await key(buttons().at(-1)!, 'Home');
    await key(buttons()[0]!, 'ArrowUp');
    expect(document.activeElement).toBe(search());
  });

  it('hands the chosen emoji to the app and closes', async () => {
    const { onpick, onclose } = await show();
    await type('rocket');
    buttons()
      .find((b) => b.textContent === '🚀')!
      .click();
    expect(onpick).toHaveBeenCalledWith('🚀');
    expect(onclose).toHaveBeenCalledTimes(1);
    expect(document.querySelector('dialog')?.hasAttribute('open')).toBe(false);
  });

  it('tells the app once when Escape closes it', async () => {
    const { onclose } = await show();
    const dialog = document.querySelector('dialog')!;
    // the browser fires cancel on Escape and then closes the dialog
    if (dialog.dispatchEvent(new Event('cancel', { cancelable: true }))) dialog.close();
    flushSync();
    expect(dialog.hasAttribute('open')).toBe(false);
    expect(onclose).toHaveBeenCalledTimes(1);
  });

  it('finds by the German names when the page speaks German', async () => {
    await show('de');
    await type('rakete');
    expect(buttons().map((b) => b.textContent)).toContain('🚀');
  });
});
