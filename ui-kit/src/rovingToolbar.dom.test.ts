// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest';
import { rovingToolbar, toolbarMove } from './rovingToolbar';

let undo: (() => void) | null = null;
afterEach(() => {
  undo?.();
  undo = null;
  document.body.replaceChildren();
});

function bar(html: string): HTMLElement {
  const el = document.createElement('div');
  el.setAttribute('role', 'toolbar');
  el.innerHTML = html;
  document.body.append(el);
  undo = rovingToolbar(el).destroy;
  return el;
}
const stops = (el: HTMLElement) => [...el.querySelectorAll<HTMLElement>('button, select')].filter((c) => c.tabIndex === 0).map((c) => c.id);
const press = (key: string, extra: KeyboardEventInit = {}) => {
  const event = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...extra });
  (document.activeElement as HTMLElement).dispatchEvent(event);
  return event.defaultPrevented;
};
const here = () => document.activeElement?.id;
/** The watcher of the bar answers after the task that changed the page. */
const settled = () => new Promise((done) => setTimeout(done, 0));

describe('where a key leads in a toolbar', () => {
  it('goes round with the arrows and to the ends with Home and End', () => {
    expect([toolbarMove(3, 0, 'ArrowRight'), toolbarMove(3, 2, 'ArrowRight'), toolbarMove(3, 0, 'ArrowLeft')]).toEqual([1, 0, 2]);
    expect([toolbarMove(3, 1, 'Home'), toolbarMove(3, 1, 'End')]).toEqual([0, 2]);
    expect([toolbarMove(3, 1, 'ArrowDown'), toolbarMove(3, 1, 'a'), toolbarMove(0, 0, 'Home')]).toEqual([null, null, null]);
  });
});

describe('a toolbar by keyboard', () => {
  it('is one stop for Tab: the first control that is on', () => {
    const el = bar('<button id="a" disabled>a</button><button id="b">b</button><select id="c"><option>x</option></select><button id="d">d</button>');
    expect(stops(el)).toEqual(['b']);
  });

  it('walks the controls that are on with the arrows, Home and End, and the stop follows the focus', () => {
    const el = bar('<button id="a">a</button><button id="b" disabled>b</button><select id="c"><option>x</option></select><button id="d">d</button>');
    el.querySelector<HTMLElement>('#a')!.focus();
    expect(press('ArrowRight')).toBe(true);
    expect(here()).toBe('c');
    expect(stops(el)).toEqual(['c']);
    press('ArrowRight');
    expect(here()).toBe('d');
    press('ArrowRight');
    expect(here()).toBe('a');
    press('ArrowLeft');
    expect(here()).toBe('d');
    press('Home');
    expect(here()).toBe('a');
    press('End');
    expect(here()).toBe('d');
    expect(stops(el)).toEqual(['d']);
  });

  it('leaves every other key, and a key with a modifier, to the control', () => {
    const el = bar('<button id="a">a</button><select id="c"><option>x</option></select>');
    el.querySelector<HTMLElement>('#c')!.focus();
    expect(press('ArrowDown')).toBe(false);
    expect(press('ArrowRight', { ctrlKey: true })).toBe(false);
    expect(press('Enter')).toBe(false);
    expect(here()).toBe('c');
  });

  it('moves the stop when its control is switched off, and takes in a control that is added', async () => {
    const el = bar('<button id="a">a</button><button id="b">b</button>');
    el.querySelector<HTMLElement>('#b')!.focus();
    expect(stops(el)).toEqual(['b']);
    el.querySelector<HTMLButtonElement>('#b')!.disabled = true;
    await settled();
    expect(stops(el)).toEqual(['a']);
    const added = document.createElement('button');
    added.id = 'n';
    el.append(added);
    await settled();
    expect(added.tabIndex).toBe(-1);
    expect(stops(el)).toEqual(['a']);
  });
});
