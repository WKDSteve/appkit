// @vitest-environment jsdom
// The popup in a real DOM: a press of the mouse focuses what it hits (the browser does it as the default action of
// mousedown), and the popup that focus would show lay under the pointer once the browser had scrolled the element into
// view. The press shows nothing; the keyboard focus does.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DESC_ID, HIDE_DELAY_MS, installTooltips, SHOW_DELAY_MS, TIP_ID } from './tooltip';

let uninstall: (() => void) | undefined;

function page() {
  document.body.innerHTML = '<button id="a" data-hint="First">A</button><button id="b" data-hint="Second">B</button>';
  uninstall = installTooltips(document, window, { regionLabel: () => 'Hints' });
  const a = document.getElementById('a') as HTMLButtonElement;
  const b = document.getElementById('b') as HTMLButtonElement;
  // What the browser does with a press on a button: it focuses it, between mousedown and mouseup.
  for (const el of [a, b]) el.addEventListener('mousedown', () => el.focus());
  const tip = document.getElementById(TIP_ID) as HTMLElement;
  const fire = (el: Element, type: string) => el.dispatchEvent(new MouseEvent(type, { bubbles: true, cancelable: true }));
  return { a, b, tip, fire };
}

beforeEach(() => vi.useFakeTimers());
afterEach(() => {
  uninstall?.();
  uninstall = undefined;
  vi.useRealTimers();
  document.body.innerHTML = '';
});

describe('the popup of the keyboard focus', () => {
  it('stays when the pointer moves on something without a hint, and goes with the focus', () => {
    const { a, tip, fire } = page();
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', bubbles: true }));
    a.focus();
    expect(tip.hidden).toBe(false);
    fire(document.body, 'mouseover');
    fire(a, 'mouseout');
    vi.advanceTimersByTime(HIDE_DELAY_MS + 1);
    expect(tip.hidden).toBe(false);
    a.blur();
    expect(tip.hidden).toBe(true);
  });

  it('given back after a click of the mouse goes with the pointer', () => {
    const { a, b, tip, fire } = page();
    fire(b, 'mousedown');
    fire(b, 'mouseup');
    // A dialog closed by that click gives the focus back: no press is under way any more.
    a.focus();
    expect(tip.hidden).toBe(false);
    fire(document.body, 'mouseover');
    vi.advanceTimersByTime(HIDE_DELAY_MS + 1);
    expect(tip.hidden).toBe(true);
  });

  it('of the pointer goes when the pointer leaves, as before', () => {
    const { a, tip, fire } = page();
    fire(a, 'mouseover');
    vi.advanceTimersByTime(SHOW_DELAY_MS);
    expect(tip.hidden).toBe(false);
    fire(document.body, 'mouseover');
    vi.advanceTimersByTime(HIDE_DELAY_MS + 1);
    expect(tip.hidden).toBe(true);
  });
});

describe('the popup and the press of the mouse', () => {
  it('shows nothing for the focus of a press, also when the popup of another element is warm', () => {
    const { a, b, tip, fire } = page();
    fire(a, 'mouseover');
    vi.advanceTimersByTime(SHOW_DELAY_MS);
    expect(tip.hidden).toBe(false);
    expect(tip.textContent).toBe('First');
    // The pointer goes to the second button and presses it: its focus follows, and the popup of the first goes with the
    // focus it had.
    a.focus();
    fire(b, 'mousedown');
    expect(document.activeElement).toBe(b);
    expect(tip.hidden).toBe(true);
    fire(b, 'mouseup');
    expect(tip.hidden).toBe(true);
  });

  it('still shows at once for the focus of the keyboard', () => {
    const { a, b, tip, fire } = page();
    fire(a, 'mousedown');
    fire(a, 'mouseup');
    a.blur();
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', bubbles: true }));
    b.focus();
    expect(tip.hidden).toBe(false);
    expect(tip.textContent).toBe('Second');
  });
});

// The meeting page of tasks-desktop: a click opens a dialog, which puts the focus on its first control (the move handle
// of a float, with a hint). That focus showed the popup at once, the mouseover of the resting pointer took it away only
// after HIDE_DELAY_MS, and an Escape in between closed the popup instead of the dialog (7 of 10 runs of its e2e test).
describe('the popup of the first control of a dialog the page opens', () => {
  function dialogPage() {
    document.body.innerHTML =
      '<button id="open" data-hint="Open">Open</button><dialog id="d" open><button id="move" data-hint="Move">M</button><button id="size" data-hint="Size">S</button></dialog>';
    uninstall = installTooltips(document, window, { regionLabel: () => 'Hints' });
    const open = document.getElementById('open') as HTMLButtonElement;
    const move = document.getElementById('move') as HTMLButtonElement;
    const size = document.getElementById('size') as HTMLButtonElement;
    const tip = document.getElementById(TIP_ID) as HTMLElement;
    const escape = () => {
      const e = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true });
      move.dispatchEvent(e);
      return e;
    };
    return { open, move, size, tip, escape };
  }
  const mouse = (el: Element, type: string) => el.dispatchEvent(new MouseEvent(type, { bubbles: true, cancelable: true }));

  it('opened by a click of the mouse: no popup, and the first Escape reaches the dialog', () => {
    const { open, move, tip, escape } = dialogPage();
    mouse(open, 'mousedown');
    open.focus();
    mouse(open, 'mouseup');
    // the click opens the dialog, which focuses its first control
    move.focus();
    expect(document.activeElement).toBe(move);
    expect(tip.hidden).toBe(true);
    // a screen reader still reads its hint: it is described, only the popup is left out
    expect(move.getAttribute('aria-describedby')?.split(' ')).toContain(DESC_ID);
    expect(document.getElementById(DESC_ID)?.textContent).toBe('Move');
    expect(escape().defaultPrevented).toBe(false);
    move.blur();
    expect(move.hasAttribute('aria-describedby')).toBe(false);
  });

  it('inside a dialog already open, a focus the page moves after a click shows its popup as before', () => {
    const { move, size, tip } = dialogPage();
    move.focus();
    mouse(move, 'mousedown');
    mouse(move, 'mouseup');
    // the focus moves from one control of the dialog to another: the dialog was not just opened
    size.focus();
    expect(document.activeElement).toBe(size);
    expect(tip.hidden).toBe(false);
    expect(tip.textContent).toBe('Size');
  });

  it('a focus that comes back into a dialog from the body after a click shows its popup (a button disabled while it worked)', () => {
    const { open, move, size, tip } = dialogPage();
    mouse(open, 'mousedown');
    mouse(open, 'mouseup');
    move.focus();
    expect(tip.hidden).toBe(true);
    mouse(move, 'mousedown');
    mouse(move, 'mouseup');
    // the pressed control is disabled while it works: the focus falls to the body, without a related target
    move.blur();
    expect(document.activeElement).toBe(document.body);
    size.focus();
    expect(tip.hidden).toBe(false);
    expect(tip.textContent).toBe('Size');
  });

  it('a dialog closed and opened again by a click holds back the popup of its first focus again', () => {
    const { open, move, tip } = dialogPage();
    const dialog = document.getElementById('d') as HTMLDialogElement;
    mouse(open, 'mousedown');
    mouse(open, 'mouseup');
    move.focus();
    expect(tip.hidden).toBe(true);
    dialog.removeAttribute('open');
    dialog.dispatchEvent(new Event('close'));
    open.focus();
    mouse(open, 'mousedown');
    mouse(open, 'mouseup');
    dialog.setAttribute('open', '');
    move.focus();
    expect(document.activeElement).toBe(move);
    expect(tip.hidden).toBe(true);
  });

  it('a focus the page gives outside any dialog after a click shows its popup as before', () => {
    const { open, tip } = dialogPage();
    mouse(document.body, 'mousedown');
    mouse(document.body, 'mouseup');
    open.focus();
    expect(tip.hidden).toBe(false);
    expect(tip.textContent).toBe('Open');
  });

  it('opened by a key: the hint shows for the keyboard, and Escape closes the popup first', () => {
    const { open, move, tip, escape } = dialogPage();
    open.focus();
    open.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    move.focus();
    expect(document.activeElement).toBe(move);
    expect(tip.hidden).toBe(false);
    expect(tip.textContent).toBe('Move');
    expect(escape().defaultPrevented).toBe(true);
    expect(tip.hidden).toBe(true);
  });

  it('before any press or key (a dialog open from the start) the focus shows the popup as before', () => {
    const { move, tip } = dialogPage();
    move.focus();
    expect(tip.hidden).toBe(false);
  });
});

describe('the popup that is pressed in, and the one that lies on a control', () => {
  it('stays open after a press inside it, also when the pointer and the focus leave, until a press outside', () => {
    const { a, tip, fire } = page();
    fire(a, 'mouseover');
    vi.advanceTimersByTime(SHOW_DELAY_MS);
    a.focus();
    fire(tip, 'mousedown');
    fire(tip, 'mouseup');
    // The pointer goes away and the focus with it (a press on text that cannot be focused takes the focus to the page).
    fire(tip, 'mouseout');
    a.blur();
    vi.advanceTimersByTime(HIDE_DELAY_MS * 4);
    expect(tip.hidden).toBe(false);
    fire(document.body, 'mousedown');
    expect(tip.hidden).toBe(true);
  });

  it('is taken away by Escape also when it was pressed in', () => {
    const { a, tip, fire } = page();
    fire(a, 'mouseover');
    vi.advanceTimersByTime(SHOW_DELAY_MS);
    fire(tip, 'mousedown');
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
    expect(tip.hidden).toBe(true);
  });

  it('goes at once when the pointer is on another element with a hint, not after the pause of the next', () => {
    const { a, b, tip, fire } = page();
    fire(a, 'mouseover');
    vi.advanceTimersByTime(SHOW_DELAY_MS);
    expect(tip.hidden).toBe(false);
    fire(a, 'mouseout');
    fire(b, 'mouseover');
    expect(tip.hidden).toBe(true);
    vi.advanceTimersByTime(SHOW_DELAY_MS);
    expect(tip.textContent).toBe('Second');
  });

  it('lets the pointer through when it lies on a control, and not when it has a free place', () => {
    const { a, b, tip, fire } = page();
    const rect = (x: number, y: number, width: number, height: number) =>
      ({ x, y, width, height, left: x, top: y, right: x + width, bottom: y + height, toJSON: () => ({}) }) as DOMRect;
    a.getBoundingClientRect = () => rect(10, 10, 50, 20);
    tip.getBoundingClientRect = () => rect(0, 0, 100, 30);
    // The second button is under every place the popup could take.
    b.getBoundingClientRect = () => rect(0, 0, 5000, 5000);
    document.elementsFromPoint = () => [b];
    fire(a, 'mouseover');
    vi.advanceTimersByTime(SHOW_DELAY_MS);
    expect(tip.hidden).toBe(false);
    expect(tip.style.pointerEvents).toBe('none');
    // Nothing under it any more: the popup can be reached and pressed in.
    fire(a, 'mouseout');
    vi.advanceTimersByTime(HIDE_DELAY_MS);
    b.getBoundingClientRect = () => rect(0, 0, 0, 0);
    fire(a, 'mouseover');
    vi.advanceTimersByTime(SHOW_DELAY_MS);
    expect(tip.hidden).toBe(false);
    expect(tip.style.pointerEvents).toBe('');
  });

  it('stays on a tap inside it, and goes with Tab (the focus is on the page, no focusout comes)', () => {
    const { a, tip, fire } = page();
    fire(a, 'mouseover');
    vi.advanceTimersByTime(SHOW_DELAY_MS);
    fire(tip, 'mousedown');
    tip.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
    expect(tip.hidden).toBe(false);
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', bubbles: true, cancelable: true }));
    expect(tip.hidden).toBe(true);
  });

  it('goes with the dialog it lives in when that closes, so that the hints of the page work again', () => {
    document.body.innerHTML = '<dialog id="d" open><button id="x" data-hint="In dialog">X</button></dialog><button id="y" data-hint="Next">Y</button>';
    uninstall = installTooltips(document, window, { regionLabel: () => 'Hints' });
    const x = document.getElementById('x') as HTMLElement;
    const y = document.getElementById('y') as HTMLElement;
    const tip = document.getElementById(TIP_ID) as HTMLElement;
    const fire = (el: Element, type: string) => el.dispatchEvent(new MouseEvent(type, { bubbles: true, cancelable: true }));
    fire(x, 'mouseover');
    vi.advanceTimersByTime(SHOW_DELAY_MS);
    fire(tip, 'mousedown');
    document.getElementById('d')!.dispatchEvent(new Event('close'));
    expect(tip.hidden).toBe(true);
    fire(y, 'mouseover');
    vi.advanceTimersByTime(SHOW_DELAY_MS);
    expect(tip.textContent).toBe('Next');
  });
});

describe('the popup of a field one types into', () => {
  function form() {
    document.body.innerHTML =
      '<label id="l" data-hint="The name of it."><span>Name</span><input id="f" type="text" /></label>' +
      '<label data-hint="Pick one."><select id="s"><option>a</option></select></label>' +
      '<label id="c" data-hint="Keep it."><input id="x" type="checkbox" /> Keep</label>' +
      '<button id="b" data-hint="Other">B</button>';
    uninstall = installTooltips(document, window, { regionLabel: () => 'Hints' });
    const tip = document.getElementById(TIP_ID) as HTMLElement;
    const el = (id: string) => document.getElementById(id) as HTMLElement;
    const key = (k: string, prevented = false) => {
      const e = new KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true });
      if (prevented) e.preventDefault();
      document.dispatchEvent(e);
      return e;
    };
    const fire = (target: Element, type: string) => target.dispatchEvent(new MouseEvent(type, { bubbles: true }));
    const descText = () => document.getElementById(DESC_ID)?.textContent;
    return { tip, el, key, fire, descText };
  }

  it('focused by the page (autofocus, a dialog opened by a key) describes the field itself, without the popup', () => {
    const { tip, el, key, descText } = form();
    key('c');
    el('f').focus();
    expect(tip.hidden).toBe(true);
    // The field is described, not its label: a screen reader reads the hint on the field it is in.
    expect(el('f').getAttribute('aria-describedby')).toBe(DESC_ID);
    expect(el('l').hasAttribute('aria-describedby')).toBe(false);
    expect(descText()).toBe('The name of it.');
    // Escape is the dialog's: the popup does not take it.
    expect(key('Escape').defaultPrevented).toBe(false);
    el('f').blur();
    expect(el('f').hasAttribute('aria-describedby')).toBe(false);
  });

  it('reached by Tab shows the popup at once, also a select, and the field is described', () => {
    const { tip, el, key } = form();
    key('Tab');
    el('f').focus();
    expect(tip.hidden).toBe(false);
    expect(tip.textContent).toBe('The name of it.');
    expect(el('f').getAttribute('aria-describedby')).toBe(DESC_ID);
    key('Tab');
    el('s').focus();
    expect(tip.textContent).toBe('Pick one.');
    expect(tip.hidden).toBe(false);
    expect(el('f').hasAttribute('aria-describedby')).toBe(false);
  });

  it('a Tab the page took for itself does not count', () => {
    const { tip, el, key } = form();
    key('Tab', true);
    el('f').focus();
    expect(tip.hidden).toBe(true);
  });

  it('described by the focus shows the popup under the pointer, and it goes with the pointer', () => {
    const { tip, el, key, fire, descText } = form();
    key('c');
    el('f').focus();
    fire(el('f'), 'mouseover');
    vi.advanceTimersByTime(SHOW_DELAY_MS);
    expect(tip.hidden).toBe(false);
    fire(el('f'), 'mouseout');
    fire(document.body, 'mouseover');
    vi.advanceTimersByTime(HIDE_DELAY_MS + 1);
    expect(tip.hidden).toBe(true);
    // The field keeps its description, and Escape is the dialog's again.
    expect(el('f').getAttribute('aria-describedby')).toBe(DESC_ID);
    expect(descText()).toBe('The name of it.');
    expect(key('Escape').defaultPrevented).toBe(false);
  });

  it('keeps the description of the focused field while the pointer shows another hint', () => {
    const { tip, el, key, fire } = form();
    key('c');
    el('f').focus();
    fire(el('b'), 'mouseover');
    vi.advanceTimersByTime(SHOW_DELAY_MS);
    expect(tip.textContent).toBe('Other');
    expect(el('f').getAttribute('aria-describedby')).toBe(DESC_ID);
  });

  it('a checkbox is a control like a button: its focus shows the popup as before', () => {
    const { tip, el } = form();
    el('x').focus();
    expect(tip.hidden).toBe(false);
    expect(tip.textContent).toBe('Keep it.');
  });
});

describe('the popup of an element that appears under a resting pointer', () => {
  const at = (el: Element, type: string, x: number, y: number) =>
    el.dispatchEvent(new MouseEvent(type, { bubbles: true, cancelable: true, clientX: x, clientY: y }));

  it('waits for a real move of the pointer, not for the mouseover the new layout sends', () => {
    const { a, tip } = page();
    // The pointer rests at (10, 10), then a dialog opens under it: the browser sends a mouseover there, no move.
    at(document.body, 'mousemove', 10, 10);
    at(a, 'mouseover', 10, 10);
    vi.advanceTimersByTime(SHOW_DELAY_MS + 1);
    expect(tip.hidden).toBe(true);
    // A mousemove at the same spot (the browser sends one after a layout change) is no move either.
    at(a, 'mousemove', 10, 10);
    vi.advanceTimersByTime(SHOW_DELAY_MS + 1);
    expect(tip.hidden).toBe(true);
    // The person moves the mouse over it: now it is a hover.
    at(a, 'mousemove', 12, 10);
    vi.advanceTimersByTime(SHOW_DELAY_MS + 1);
    expect(tip.hidden).toBe(false);
    expect(tip.textContent).toBe('First');
  });

  it('lets Escape reach the dialog: no popup is open to take it', () => {
    const { a, tip } = page();
    at(document.body, 'mousemove', 10, 10);
    at(a, 'mouseover', 10, 10);
    vi.advanceTimersByTime(SHOW_DELAY_MS + 1);
    const escape = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true });
    document.dispatchEvent(escape);
    expect(escape.defaultPrevented).toBe(false);
    expect(tip.hidden).toBe(true);
  });

  it('forgets the waiting element when the pointer moves off it first', () => {
    const { a, b, tip } = page();
    at(document.body, 'mousemove', 10, 10);
    at(a, 'mouseover', 10, 10);
    at(b, 'mousemove', 40, 10);
    vi.advanceTimersByTime(SHOW_DELAY_MS + 1);
    expect(tip.hidden).toBe(true);
  });

  it('still shows on a mouseover that comes with a move, as before', () => {
    const { a, tip } = page();
    at(document.body, 'mousemove', 5, 5);
    at(a, 'mouseover', 10, 10);
    vi.advanceTimersByTime(SHOW_DELAY_MS + 1);
    expect(tip.hidden).toBe(false);
  });
});
