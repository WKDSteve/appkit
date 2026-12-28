<script lang="ts">
  // A button and what opens at it: the small window of a field of the status bar, the list of the tab strip. A native
  // popover where the browser has one (top layer: no box that scrolls or contains cuts it, a press elsewhere closes it),
  // else the same box fixed in the window, closed by hand. Escape closes it and gives the focus back to the button; the
  // key is taken, so a drawer or a dialog around it stays open.
  import { tick, type Snippet } from 'svelte';
  import { tooltip } from './tooltip';

  let {
    label,
    hint = '',
    name = undefined,
    kind = '',
    up = false,
    button,
    children,
  }: {
    /** What the window is called for a screen reader; also the button's name when `button` draws no text. */
    label: string;
    hint?: string;
    /** A name for tests and styles (`data-pop`). */
    name?: string | undefined;
    /** A class for the button. */
    kind?: string;
    /** Above the button when there is room (a bar at the lower edge); otherwise below. */
    up?: boolean;
    button: Snippet;
    /** Gets the function that closes it and gives the focus back. */
    children: Snippet<[() => void]>;
  } = $props();

  const uid = $props.id();
  const native = typeof HTMLElement !== 'undefined' && typeof HTMLElement.prototype.showPopover === 'function';
  const EDGE = 8;
  const GAP = 4;

  let open = $state(false);
  let opener: HTMLButtonElement | undefined = $state();
  let box: HTMLDivElement | undefined = $state();
  let place = $state<{ left: number; top: number } | null>(null);

  function put(): void {
    if (!open || !opener || !box) return;
    const at = opener.getBoundingClientRect();
    const { offsetWidth: w, offsetHeight: h } = box;
    const { clientWidth, clientHeight } = document.documentElement;
    const below = at.bottom + GAP;
    const above = at.top - GAP - h;
    const fitsBelow = below + h <= clientHeight - EDGE;
    const fitsAbove = above >= EDGE;
    const top = up ? (fitsAbove || !fitsBelow ? above : below) : fitsBelow || !fitsAbove ? below : above;
    place = {
      left: Math.max(EDGE, Math.min(at.left, clientWidth - EDGE - w)),
      top: Math.max(EDGE, Math.min(top, clientHeight - EDGE - h)),
    };
  }
  $effect(() => {
    if (!open) return;
    put();
    // What it shows may grow while it is open, and its button may move.
    const seen = typeof ResizeObserver === 'undefined' || !box ? null : new ResizeObserver(put);
    if (box) seen?.observe(box);
    window.addEventListener('resize', put);
    window.addEventListener('scroll', put, true);
    return () => {
      seen?.disconnect();
      window.removeEventListener('resize', put);
      window.removeEventListener('scroll', put, true);
      place = null;
    };
  });

  /** Close it; the focus goes back to the button when it was inside. */
  export function close(): void {
    if (!open) return;
    const inside = box?.contains(document.activeElement) ?? false;
    if (native) box?.hidePopover();
    open = false;
    if (inside) opener?.focus();
  }
  function toggle(): void {
    // The browser does it (`popovertarget`), and says so with `toggle`.
    if (!native) open = !open;
  }
  function escape(e: KeyboardEvent): void {
    if (e.key !== 'Escape' || !open || e.defaultPrevented) return;
    e.preventDefault();
    e.stopPropagation();
    opener?.focus();
    close();
  }
  function outside(e: Event): void {
    if (native || !open || !(e.target instanceof Node)) return;
    if (!box?.contains(e.target) && !opener?.contains(e.target)) open = false;
  }
  function left(e: FocusEvent): void {
    // Tab went on past its end: it does not stay open behind the person.
    const to = e.relatedTarget;
    if (!open || !(to instanceof Node) || box?.contains(to) || opener?.contains(to)) return;
    void tick().then(close);
  }
</script>

<svelte:document onpointerdown={outside} />

<!-- svelte-ignore a11y_no_static_element_interactions (Escape and the focus of the button and its window) -->
<span class="kit-pop" data-pop={name} onkeydown={escape} onfocusout={left}>
  <button
    type="button"
    class={kind}
    bind:this={opener}
    popovertarget={native ? `${uid}-pop` : undefined}
    aria-expanded={open}
    aria-controls="{uid}-pop"
    use:tooltip={open ? '' : hint}
    onclick={toggle}>{@render button()}</button
  >
  <div
    id="{uid}-pop"
    class="kit-pop-box"
    role="group"
    aria-label={label}
    popover={native ? 'auto' : undefined}
    hidden={native ? undefined : !open}
    bind:this={box}
    class:placed={place !== null}
    style:left={place ? `${place.left}px` : undefined}
    style:top={place ? `${place.top}px` : undefined}
    ontoggle={(e) => {
      if (native && e.target === e.currentTarget) open = e.newState === 'open';
    }}
  >
    {#if open}{@render children(close)}{/if}
  </div>
</span>

<style>
  .kit-pop {
    display: inline-flex;
  }
  /* Measured once it is open (`put`); until then it is not seen, so it does not flash in the corner. */
  .kit-pop-box {
    position: fixed;
    inset: 0 auto auto 0;
    margin: 0;
    visibility: hidden;
    z-index: 20;
    inline-size: max-content;
    max-inline-size: min(24rem, calc(100vw - 16px));
    max-block-size: calc(100vh - 16px);
    overflow: auto;
    padding: 0.5rem 0.75rem;
    background: var(--surface);
    color: var(--text);
    border: 1px solid var(--line);
    border-radius: var(--radius);
    box-shadow: var(--shadow);
    text-align: start;
  }
  .kit-pop-box.placed {
    visibility: visible;
  }
</style>
