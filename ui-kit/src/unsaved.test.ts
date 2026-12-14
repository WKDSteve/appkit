// A page with something typed asks before the tab is left, and stops asking when it is told to.

import { describe, expect, it } from 'vitest';
import { warnBeforeUnload } from './unsaved';

// The browser hands the listener a BeforeUnloadEvent, whose return value can be set. A plain Event of Node has a
// return value with a getter only: setting it there throws, which says nothing about the page.
class UnloadEvent extends Event implements BeforeUnloadEvent {
  override returnValue: BeforeUnloadEvent['returnValue'] = true;
}

describe('warnBeforeUnload', () => {
  it('cancels the unload event while it is on, and not after it was taken away', () => {
    const target = new EventTarget();
    const unload = (): UnloadEvent => {
      const event = new UnloadEvent('beforeunload', { cancelable: true });
      target.dispatchEvent(event);
      return event;
    };
    const off = warnBeforeUnload(target);
    const asked = unload();
    expect(asked.defaultPrevented).toBe(true);
    expect(asked.returnValue).toBe('');
    off();
    const left = unload();
    expect(left.defaultPrevented).toBe(false);
    expect(left.returnValue).toBe(true);
  });
});
