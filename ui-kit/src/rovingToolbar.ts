// A toolbar by keyboard: one stop for Tab, and Left, Right, Home and End walk its controls (the toolbar pattern of the
// ARIA practices). For a bar whose controls are written out in the markup: the action finds them, so a control that is
// added, removed or switched off needs no bookkeeping in the view.

/** The controls a key can stand on: what is switched off or hidden is passed over. */
function controlsOf(bar: HTMLElement): HTMLElement[] {
  return [...bar.querySelectorAll<HTMLElement>('button, select')].filter(
    (el) => !(el as HTMLButtonElement | HTMLSelectElement).disabled && !el.hidden,
  );
}

/** Where a key leads from control `at` of `count`: the arrows go round, Home and End to the ends; null for any other key. */
export function toolbarMove(count: number, at: number, key: string): number | null {
  if (count === 0) return null;
  if (key === 'ArrowRight') return (at + 1) % count;
  if (key === 'ArrowLeft') return (at + count - 1) % count;
  if (key === 'Home') return 0;
  if (key === 'End') return count - 1;
  return null;
}

/**
 * Makes `bar` one stop for Tab. The stop is the control the person was on last, the first one before that; when that
 * control is switched off (undo with nothing left to undo) the stop moves to the first one that is on, so Tab never
 * finds a bar without a way in.
 */
export function rovingToolbar(bar: HTMLElement): { destroy: () => void } {
  let stop: HTMLElement | null = null;
  const sync = (): void => {
    const on = controlsOf(bar);
    if (stop === null || !on.includes(stop)) stop = on[0] ?? null;
    for (const el of bar.querySelectorAll<HTMLElement>('button, select')) {
      const index = el === stop ? 0 : -1;
      if (el.tabIndex !== index) el.tabIndex = index;
    }
  };
  const onFocus = (event: FocusEvent): void => {
    const target = event.target;
    if (target instanceof HTMLElement && controlsOf(bar).includes(target)) {
      stop = target;
      sync();
    }
  };
  const onKey = (event: KeyboardEvent): void => {
    if (event.ctrlKey || event.metaKey || event.altKey || event.shiftKey) return;
    const on = controlsOf(bar);
    const at = on.indexOf(event.target as HTMLElement);
    if (at < 0) return;
    const to = toolbarMove(on.length, at, event.key);
    if (to === null) return;
    // Also on a choice: Left and Right would change its value in some browsers; Up and Down still do.
    event.preventDefault();
    on[to]?.focus();
  };
  const watch = new MutationObserver(sync);
  watch.observe(bar, { subtree: true, childList: true, attributes: true, attributeFilter: ['disabled', 'hidden'] });
  bar.addEventListener('focusin', onFocus);
  bar.addEventListener('keydown', onKey);
  sync();
  return {
    destroy() {
      watch.disconnect();
      bar.removeEventListener('focusin', onFocus);
      bar.removeEventListener('keydown', onKey);
    },
  };
}
