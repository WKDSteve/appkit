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
