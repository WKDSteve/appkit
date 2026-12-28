<script lang="ts">
  // The edge between a panel and what is beside it: drag it, or give it the focus and use the arrows. It is a window
  // splitter as assistive technology knows it (`role="separator"` with a value). It stands inside the panel, at the
  // edge that moves, and measures the panel itself, so its value is what is seen, whatever else limits the width.
  //
  //   ArrowLeft, ArrowRight   a step (with Shift a large one)      Home, End   the narrowest, the widest
  //   Delete, double click    back to the width it came with      Enter       fold the panel (`onfold`)
  //   Escape                  during a drag: as it was
  //
  // Dragging needs a way without it: the app shows buttons that call `step` (`Shell.svelte` has them in the head of a
  // panel).
  import { onMount, tick } from 'svelte';

  let {
    panel,
    edge,
    label,
    min,
    max,
    onsize,
    onfold,
  }: {
    /** The element whose width changes. */
    panel: HTMLElement;
    /** Where the splitter stands in it: at its `end` (a panel on the left), at its `start` (one on the right). */
    edge: 'start' | 'end';
    /** What it is called ("Width: In Tasks"). */
    label: string;
    min: number;
    max: number;
    /** The panel gets this width in pixels, or with null the one it came with. `done` is false while it is dragged. */
    onsize: (px: number | null, done: boolean) => void;
    onfold?: () => void;
  } = $props();

  const STEP = 16;
  const LARGE = 64;

  let now = $state(0);
  let drag: { id: number; x: number; from: number; moved: boolean } | null = null;

  const width = (): number => Math.round(panel.getBoundingClientRect().width);
  onMount(() => {
    now = width();
    if (typeof ResizeObserver === 'undefined') return;
    const seen = new ResizeObserver(() => (now = width()));
    seen.observe(panel);
    return () => seen.disconnect();
  });

  const inside = (px: number): number => Math.round(Math.min(max, Math.max(min, px)));

  /**
   * Set the width, and keep what came of it: the page may cap a panel below `max`, and a width that is not seen would
   * swallow the next steps the other way.
   */
  async function settle(px: number): Promise<void> {
    onsize(inside(px), false);
    await tick();
    now = width();
    onsize(inside(now), true);
  }
  /** Wider (1) or narrower (-1) by one step: for the buttons beside the splitter. */
  export function step(way: 1 | -1, large = false): void {
    void settle(width() + way * (large ? LARGE : STEP));
  }
  async function reset(): Promise<void> {
    onsize(null, true);
    await tick();
    now = width();
  }

  /** To the right is wider for a panel on the left, narrower for one on the right. */
  const sign = $derived(edge === 'end' ? 1 : -1);

  function down(e: PointerEvent): void {
    if (e.button !== 0 || drag !== null) return;
    const el = e.currentTarget as HTMLElement;
    // No selection of text by the drag; the focus, which this would keep away as well, is given by hand.
    e.preventDefault();
    el.focus();
    el.setPointerCapture?.(e.pointerId);
    drag = { id: e.pointerId, x: e.clientX, from: width(), moved: false };
  }
  function move(e: PointerEvent): void {
    if (drag === null || e.pointerId !== drag.id) return;
    drag.moved ||= e.clientX !== drag.x;
    if (drag.moved) onsize(inside(drag.from + sign * (e.clientX - drag.x)), false);
  }
  function up(e: PointerEvent): void {
    if (drag === null || e.pointerId !== drag.id) return;
    const { x, from, moved } = drag;
    drag = null;
    // A press alone changes nothing (the first half of a double click).
    if (moved) void settle(from + sign * (e.clientX - x));
  }
  function stop(): void {
    if (drag === null) return;
    const { from, moved } = drag;
    drag = null;
    if (moved) void settle(from);
  }

  function key(e: KeyboardEvent): void {
    if (e.ctrlKey || e.altKey || e.metaKey) return;
    const large = e.shiftKey;
    if (e.key === 'ArrowRight') step(sign === 1 ? 1 : -1, large);
    else if (e.key === 'ArrowLeft') step(sign === 1 ? -1 : 1, large);
    else if (e.key === 'Home') void settle(min);
    else if (e.key === 'End') void settle(max);
    else if (e.key === 'Delete') void reset();
    else if (e.key === 'Enter' && onfold) onfold();
    else if (e.key === 'Escape' && drag !== null) stop();
    else return;
    e.preventDefault();
  }
</script>

<!-- svelte-ignore a11y_no_noninteractive_element_interactions, a11y_no_noninteractive_tabindex (a separator with a value is a control) -->
<div
  class="kit-splitter"
  class:start={edge === 'start'}
  role="separator"
  tabindex="0"
  aria-orientation="vertical"
  aria-label={label}
  aria-controls={panel.id || undefined}
  aria-valuenow={now}
  aria-valuemin={min}
  aria-valuemax={max}
  aria-valuetext={`${now} px`}
  onpointerdown={down}
  onpointermove={move}
  onpointerup={up}
  onpointercancel={stop}
  ondblclick={() => void reset()}
  onkeydown={key}
></div>

<style>
  /* Over the line at the edge of the panel; the line shows itself under the pointer, with the focus and in a drag. */
  .kit-splitter {
    position: absolute;
    inset-block: 0;
    inset-inline-end: -5px;
    inline-size: 9px;
    z-index: 1;
    cursor: col-resize;
    touch-action: none;
  }
  .kit-splitter.start {
    inset-inline: -5px auto;
  }
  .kit-splitter::after {
    content: '';
    position: absolute;
    inset-block: 0;
    inset-inline: 3px;
    background: transparent;
  }
  .kit-splitter:hover::after,
  .kit-splitter:active::after,
  .kit-splitter:focus-visible::after {
    background: var(--accent);
  }
  .kit-splitter:focus-visible {
    outline: 2px solid var(--focus);
    outline-offset: -1px;
  }
  @media (pointer: coarse) {
    .kit-splitter {
      inset-inline-end: -12px;
      inline-size: 24px;
    }
    .kit-splitter.start {
      inset-inline: -12px auto;
    }
    .kit-splitter::after {
      inset-inline: 10px;
    }
  }
</style>
