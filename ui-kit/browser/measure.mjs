// What the browser tests measure in the page. Every function runs in the page and stands on its own (Playwright hands
// its text over), so it can also be called by hand in any browser that shows an example page of this folder:
// `(await import('/measure.mjs')).clearSelect()`.

/** `ClearSelect`: the size of the x, and the room between the end of the chosen words and the x (`parts/`). */
export function clearSelect() {
  const select = document.querySelector('.clear-select select');
  const x = document.querySelector('.clear-select .clear').getBoundingClientRect();
  const box = select.getBoundingClientRect();
  const style = getComputedStyle(select);
  const words = document.getElementById('words').getBoundingClientRect().width;
  const end = box.left + parseFloat(style.borderLeftWidth) + parseFloat(style.paddingLeft) + words;
  return {
    width: x.width,
    height: x.height,
    room: x.left - end,
    inside: x.left >= box.left && x.right <= box.right && x.top >= box.top - 2 && x.bottom <= box.bottom + 2,
    coarse: matchMedia('(pointer: coarse)').matches,
  };
}

/** `MultiSelect`: the size of the x, and the room between the button's own content and the x (`parts/`). */
export function multiSelect() {
  const box = document.querySelector('.multi .trigger').getBoundingClientRect();
  const x = document.querySelector('.multi .clear').getBoundingClientRect();
  return {
    width: x.width,
    height: x.height,
    room: x.left - document.querySelector('.multi .caret').getBoundingClientRect().right,
    inside: x.left >= box.left && x.right <= box.right && x.top >= box.top - 2 && x.bottom <= box.bottom + 2,
    coarse: matchMedia('(pointer: coarse)').matches,
  };
}

/** An open float: the height its horizontal scroll bar takes, and how far it reaches sideways and down. */
export function float(selector) {
  const el = document.querySelector(selector);
  const style = getComputedStyle(el);
  return {
    overflow: `${style.overflowX} ${style.overflowY}`,
    bar: el.offsetHeight - el.clientHeight - parseFloat(style.borderTopWidth) - parseFloat(style.borderBottomWidth),
    sideways: el.scrollWidth - el.clientWidth,
    down: el.scrollHeight - el.clientHeight,
    left: el.scrollLeft,
  };
}

/** Whether an element is what a press at its middle and near its corners would meet, or what lies over it. */
export function onTop(selector) {
  const el = document.querySelector(selector);
  const r = el.getBoundingClientRect();
  const points = [
    [r.left + r.width / 2, r.top + r.height / 2],
    [r.left + 6, r.top + 6],
    [r.right - 6, r.bottom - 6],
  ];
  return points.map(([x, y]) => {
    const met = document.elementFromPoint(x, y);
    return el.contains(met) ? true : (met?.closest('dialog, [class]')?.className ?? null);
  });
}

/**
 * How much wider than the window the page is while a drawer slides in: the largest value over the pictures of its
 * animation, which is started again, stopped and set to each of them. Null when nothing moves (reduced motion).
 */
export function slide(selector) {
  const el = document.querySelector(selector);
  el.style.animationName = 'none';
  void el.offsetWidth;
  el.style.animationName = '';
  const moves = el.getAnimations();
  if (moves.length === 0) return null;
  const page = document.documentElement;
  let most = -Infinity;
  for (const move of moves) {
    move.pause();
    const { duration } = move.effect.getComputedTiming();
    for (let at = 0; at < duration; at += 8) {
      move.currentTime = at;
      most = Math.max(most, page.scrollWidth - page.clientWidth);
    }
    move.finish();
  }
  return most;
}
