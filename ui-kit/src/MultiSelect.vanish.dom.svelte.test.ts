// @vitest-environment jsdom
// An option the app offers only while it is chosen (a plan that no longer exists, kept so it can be unticked): unticked,
// it leaves the list, and with it the box that had the focus. The popup stays open and the focus goes to a neighbour,
// never to the body.
import { flushSync, mount, tick, unmount } from 'svelte';
import { afterEach, describe, expect, it } from 'vitest';
import MultiSelect from './MultiSelect.svelte';

let app: ReturnType<typeof mount> | undefined;

afterEach(async () => {
  if (app) await unmount(app);
  app = undefined;
  document.body.innerHTML = '';
});

const KEPT = [
  { value: 'a', label: 'Alpha' },
  { value: 'b', label: 'Beta' },
];

// The props as the app holds them: the gone option is offered only while it is chosen.
function build(gone: { value: string; label: string }[], selected: string[]) {
  const state = $state({ selected });
  const props = {
    label: 'Plans',
    get options() {
      return [...KEPT, ...gone.filter((o) => state.selected.includes(o.value))];
    },
    get selected() {
      return state.selected;
    },
    onchange: (next: string[]) => {
      state.selected = next;
    },
    resetLabel: 'Reset',
    searchLabel: 'Search',
  };
  app = mount(MultiSelect, { target: document.body, props });
  flushSync();
}

const button = () => document.querySelector<HTMLButtonElement>('button.trigger')!;
const popup = () => document.querySelector('.popup');
const boxes = () => [...document.querySelectorAll<HTMLInputElement>('.popup input[type=checkbox]')];
const labelOf = (el: Element | null) => el?.closest('label')?.textContent?.trim();

async function settle(): Promise<void> {
  await tick();
  await tick();
  await new Promise((resolve) => setTimeout(resolve, 0));
  await tick();
}

describe('an option that leaves the list when it is unticked', () => {
  it('keeps the popup open when its box is clicked, and the focus moves to the box before it', async () => {
    build([{ value: 'old', label: 'Old plan' }], ['old']);
    button().click();
    await settle();
    const old = boxes().find((b) => labelOf(b) === 'Old plan')!;
    old.focus();
    old.click();
    // Chrome sends the box that is about to leave a focusout without a related target.
    old.dispatchEvent(new FocusEvent('focusout', { bubbles: true, relatedTarget: null }));
    await settle();
    expect(old.isConnected).toBe(false);
    expect(popup()).not.toBeNull();
    expect(boxes().map(labelOf)).toEqual(['Alpha', 'Beta']);
    expect(labelOf(document.activeElement)).toBe('Beta');
  });

  it('keeps the popup open when the box is unticked with the keyboard (Space)', async () => {
    build([{ value: 'old', label: 'Old plan' }], ['old']);
    button().click();
    await settle();
    const old = boxes().find((b) => labelOf(b) === 'Old plan')!;
    old.focus();
    // Space on a checkbox: the browser toggles it and sends change; the focus is still on it.
    old.checked = false;
    old.dispatchEvent(new Event('change', { bubbles: true }));
    old.dispatchEvent(new FocusEvent('focusout', { bubbles: true, relatedTarget: null }));
    await settle();
    expect(old.isConnected).toBe(false);
    expect(popup()).not.toBeNull();
    expect(document.activeElement).not.toBe(document.body);
    expect(labelOf(document.activeElement)).toBe('Beta');
  });

  it('still closes when the focus really leaves the choice', async () => {
    build([{ value: 'old', label: 'Old plan' }], ['old']);
    const outside = document.createElement('button');
    document.body.append(outside);
    button().click();
    await settle();
    const alpha = boxes()[0]!;
    alpha.focus();
    alpha.dispatchEvent(new FocusEvent('focusout', { bubbles: true, relatedTarget: outside }));
    outside.focus();
    await settle();
    expect(popup()).toBeNull();
  });
});
