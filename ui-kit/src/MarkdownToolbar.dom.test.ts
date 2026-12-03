// @vitest-environment jsdom
// The Markdown toolbar over a textarea, in a DOM: a button puts Markdown around the selection and the field hears it
// (`input`, so a bound value follows), the keys Ctrl+B/I/K do the same in the field, the arrow keys walk the buttons with
// one tab stop, a field that cannot be changed is left alone, and axe finds nothing in the light and the dark theme.
import axe from 'axe-core';
import { flushSync, mount, unmount } from 'svelte';
import { afterEach, describe, expect, it } from 'vitest';
import MarkdownToolbar from './MarkdownToolbar.svelte';
import type { MdFormat } from './markdownEdit';

const LABELS: Record<MdFormat | 'toolbar', string> = {
  toolbar: 'Format the text',
  bold: 'Bold',
  italic: 'Italic',
  heading: 'Heading',
  bullet: 'List',
  numbered: 'Numbered list',
  task: 'Checklist',
  code: 'Code',
  codeblock: 'Block of code',
  link: 'Link',
  quote: 'Quote',
};

let app: ReturnType<typeof mount> | undefined;
afterEach(async () => {
  if (app) await unmount(app);
  app = undefined;
  document.body.innerHTML = '';
  document.documentElement.removeAttribute('data-theme');
});

function setup(value: string, props: { disabled?: boolean; keys?: boolean } = {}) {
  const field = document.createElement('textarea');
  field.setAttribute('aria-label', 'Text');
  field.value = value;
  const host = document.createElement('div');
  document.body.append(host, field);
  const inputs: string[] = [];
  field.addEventListener('input', () => inputs.push(field.value));
  app = mount(MarkdownToolbar, { target: host, props: { target: field, labels: LABELS, ...props } });
  flushSync();
  const button = (name: string) => document.querySelector<HTMLButtonElement>(`button[aria-label="${name}"]`)!;
  return { field, inputs, button };
}

describe('the Markdown toolbar', () => {
  it('a button wraps the selection, selects it again and tells the field', () => {
    const { field, inputs, button } = setup('a word b');
    field.setSelectionRange(2, 6);
    button('Bold').click();
    expect(field.value).toBe('a **word** b');
    expect([field.selectionStart, field.selectionEnd]).toEqual([4, 8]);
    expect(inputs).toEqual(['a **word** b']);
    expect(document.activeElement).toBe(field);
  });

  it('Ctrl+B, Ctrl+I and Ctrl+K act in the field; other keys are left to it', () => {
    const { field } = setup('word');
    field.setSelectionRange(0, 4);
    const press = (key: string, init: KeyboardEventInit = { ctrlKey: true }) => {
      const event = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...init });
      field.dispatchEvent(event);
      return event.defaultPrevented;
    };
    expect(press('b')).toBe(true);
    expect(field.value).toBe('**word**');
    expect(press('i')).toBe(true);
    expect(field.value).toBe('**_word_**');
    expect(press('x')).toBe(false);
    expect(press('b', {})).toBe(false);
    expect(field.value).toBe('**_word_**');
  });

  it('without keys the field keeps Ctrl+B', () => {
    const { field } = setup('word', { keys: false });
    field.setSelectionRange(0, 4);
    const event = new KeyboardEvent('keydown', { key: 'b', ctrlKey: true, bubbles: true, cancelable: true });
    field.dispatchEvent(event);
    expect(event.defaultPrevented).toBe(false);
    expect(field.value).toBe('word');
  });

  it('one tab stop: the arrow keys, Home and End walk the buttons', () => {
    const { button } = setup('');
    const all = [...document.querySelectorAll<HTMLButtonElement>('[role="toolbar"] button')];
    expect(all.map((b) => b.tabIndex).filter((i) => i === 0)).toHaveLength(1);
    button('Bold').focus();
    const key = (k: string) =>
      document.activeElement!.dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true }));
    key('ArrowRight');
    flushSync();
    expect(document.activeElement).toBe(button('Italic'));
    key('End');
    flushSync();
    expect(document.activeElement).toBe(button('Quote'));
    key('ArrowRight');
    flushSync();
    expect(document.activeElement).toBe(button('Bold'));
    key('ArrowLeft');
    flushSync();
    expect(document.activeElement).toBe(button('Quote'));
    expect(button('Quote').tabIndex).toBe(0);
    expect(button('Bold').tabIndex).toBe(-1);
  });

  it('a field that cannot be changed is left alone, and the buttons say so', () => {
    const { field, button } = setup('word', { disabled: true });
    field.setSelectionRange(0, 4);
    button('Bold').click();
    expect(field.value).toBe('word');
    expect(button('Bold').getAttribute('aria-disabled')).toBe('true');
    field.dispatchEvent(new KeyboardEvent('keydown', { key: 'b', ctrlKey: true, bubbles: true, cancelable: true }));
    expect(field.value).toBe('word');
  });

  it('a disabled field is left alone too', () => {
    const { field, button } = setup('word');
    field.disabled = true;
    field.setSelectionRange(0, 4);
    button('Bold').click();
    expect(field.value).toBe('word');
  });

  it('has a name, its buttons have names, and axe finds nothing in both themes', async () => {
    setup('text');
    expect(document.querySelector('[role="toolbar"]')?.getAttribute('aria-label')).toBe('Format the text');
    for (const theme of ['light', 'dark'] as const) {
      document.documentElement.setAttribute('data-theme', theme);
      const result = await axe.run(document.body, {
        rules: { 'color-contrast': { enabled: false }, region: { enabled: false } },
      });
      expect(result.violations.map((v) => v.id), theme).toEqual([]);
    }
  });
});
