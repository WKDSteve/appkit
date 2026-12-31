<script lang="ts">
  // The tabs of an area: its fixed views, then, set apart, the things a person pinned. One tab list in one line that
  // scrolls when it does not fit. Every tab is a link with an address of its own.
  //
  // Keys (one stop for Tab): Left, Right, Home and End move the focus; Enter and Space open the tab, for that changes
  // the address. On a pinned tab Delete closes it, Ctrl+Shift+Left and Right move it. The mouse drags a pinned tab.
  // "More" stands beside the strip and does all of it with single presses: it lists every tab, and beside each pinned
  // one the buttons to move and to close it.
  import { tick, type Snippet } from 'svelte';
  import type { PinnedTabs, Tab } from './pinnedTabs.svelte';
  import { tabId } from './pinnedTabs.svelte';
  import Pop from './Pop.svelte';
  import type { ShellKey } from './shell-words';
  import { tooltip } from './tooltip';

  let {
    label,
    tabs,
    pinned,
    current,
    panel,
    t,
    onselect,
    gone = () => false,
    offer = null,
    actions,
  }: {
    /** What the tabs are ("Views of Tasks"). */
    label: string;
    tabs: readonly Tab[];
    pinned?: PinnedTabs;
    /** The id of the open tab. */
    current: string;
    /** The id of the element that shows it (`tabPanel`). */
    panel: string;
    t: (key: ShellKey, params?: Record<string, string>) => string;
    onselect: (tab: Tab) => void;
    /** Whether the thing of a pinned tab is not there any more. */
    gone?: (id: string) => boolean;
    /** The thing that is shown and could be pinned: a button for it stands beside the tabs until it is. */
    offer?: Tab | null;
    /** The buttons of the view, at the far end; they never scroll away. */
    actions?: Snippet;
  } = $props();

  const things = $derived(pinned?.list ?? []);
  const all = $derived([...tabs, ...things]);
  /** The one stop for Tab: the open tab, or the first when the page shows something that has none. */
  const stop = $derived(all.some((tab) => tab.id === current) ? current : all[0]?.id);

  let list: HTMLDivElement | undefined = $state();
  let overflows = $state(false);
  let told = $state('');
  const element = (id: string): HTMLElement | null => document.getElementById(tabId(panel, id));

  const measure = (): void => {
    overflows = !!list && list.scrollWidth > list.clientWidth + 1;
  };
  $effect(() => {
    void all;
    measure();
  });
  $effect(() => {
    if (!list || typeof ResizeObserver === 'undefined') return;
    const seen = new ResizeObserver(() => {
      measure();
      reveal(current);
    });
    seen.observe(list);
    return () => seen.disconnect();
  });

  /** Scroll the strip (and nothing around it) until the tab is seen whole. */
  function reveal(id: string): void {
    const tab = element(id);
    if (!list || !tab) return;
    const at = tab.getBoundingClientRect();
    const box = list.getBoundingClientRect();
    if (at.left < box.left) list.scrollLeft -= box.left - at.left;
    else if (at.right > box.right) list.scrollLeft += Math.min(at.right - box.right, at.left - box.left);
  }
  $effect(() => {
    void all;
    reveal(current);
  });

  // ── choosing ───────────────────────────────────────────────────────────────────────────────────────────────────

  /** A plain press is the app's to answer; with a modifier the browser opens the address where it was told to. */
  function choose(e: MouseEvent, tab: Tab): void {
    if (e.ctrlKey || e.metaKey || e.shiftKey || e.altKey) return;
    e.preventDefault();
    onselect(tab);
  }

  function key(e: KeyboardEvent, tab: Tab): void {
    const at = all.indexOf(tab);
    const mine = things.includes(tab);
    const arrow = e.key === 'ArrowRight' ? 1 : e.key === 'ArrowLeft' ? -1 : 0;
    if (arrow !== 0 && e.ctrlKey && e.shiftKey && !e.altKey && !e.metaKey) {
      if (!mine) return;
      void shift(tab, arrow);
    } else if (e.ctrlKey || e.metaKey || e.altKey || e.shiftKey) return;
    else if (arrow !== 0) focus(all[(at + arrow + all.length) % all.length]);
    else if (e.key === 'Home') focus(all[0]);
    else if (e.key === 'End') focus(all.at(-1));
    else if (e.key === ' ') onselect(tab);
    else if (e.key === 'Delete' && mine) void close(tab, true);
    else return;
    e.preventDefault();
  }
  function focus(tab: Tab | undefined): void {
    if (!tab) return;
    element(tab.id)?.focus({ preventScroll: true });
    reveal(tab.id);
  }

  // ── what a pinned tab can do ───────────────────────────────────────────────────────────────────────────────────

  function say(text: string): void {
    // The same words again are no change to a live region: a space that is not collapsed makes them one.
    told = told === text ? `${text}\u00a0` : text;
  }
  /** Moving a node takes the focus from what is in it: it gets it back. */
  async function keepFocus(change: () => void): Promise<void> {
    const had = document.activeElement;
    change();
    await tick();
    if (had instanceof HTMLElement && had.isConnected && document.activeElement !== had) had.focus({ preventScroll: true });
  }
  async function shift(tab: Tab, by: number): Promise<void> {
    const to = things.indexOf(tab) + by;
    if (to < 0 || to >= things.length) return;
    await keepFocus(() => pinned?.move(tab.id, to));
    reveal(tab.id);
    say(t('kit.tabs.moved', { name: tab.label, at: String(tabs.length + to + 1), of: String(all.length) }));
  }
  /** Its neighbour is shown when it was the open one, and gets the focus when the tab had it. */
  async function close(tab: Tab, refocus: boolean): Promise<void> {
    const at = all.indexOf(tab);
    const next = all[at + 1] ?? all[at - 1];
    // Asked before it goes: an app may derive the open tab from the pinned ones, and then `current` is another by now.
    const wasOpen = tab.id === current;
    pinned?.unpin(tab.id);
    if (wasOpen && next) onselect(next);
    say(t('kit.tabs.closed', { name: tab.label }));
    await tick();
    if (refocus) focus(next);
  }
  async function pin(tab: Tab): Promise<void> {
    pinned?.pin(tab);
    onselect(tab);
    await tick();
    focus(tab);
  }

  // ── dragging, with a mouse or a pen (a finger scrolls the strip) ───────────────────────────────────────────────

  let dragged = $state<string | null>(null);
  /** The click that ends a drag is none. */
  let swallow = false;
  function grab(e: PointerEvent, tab: Tab): void {
    swallow = false;
    if (e.button !== 0 || e.pointerType === 'touch' || !things.includes(tab)) return;
    const from = e.clientX;
    const before = things.indexOf(tab);
    const now = (): number => things.findIndex((one) => one.id === tab.id);
    const move = (m: PointerEvent): void => {
      if (m.pointerId !== e.pointerId) return;
      if (dragged === null && Math.abs(m.clientX - from) < 6) return;
      dragged = tab.id;
      swallow = true;
      // Behind every other pinned tab whose middle the pointer has passed.
      const to = things.filter((one) => {
        if (one.id === tab.id) return false;
        const r = element(one.id)?.getBoundingClientRect();
        return r !== undefined && r.left + r.width / 2 < m.clientX;
      }).length;
      if (to !== now()) void keepFocus(() => pinned?.move(tab.id, to));
    };
    const end = (m: PointerEvent): void => {
      if (m.pointerId !== e.pointerId) return;
      const was = dragged;
      stopDrag();
      if (was === null) return;
      if (m.type === 'pointercancel') void keepFocus(() => pinned?.move(tab.id, before));
      else if (now() !== before)
        say(t('kit.tabs.moved', { name: tab.label, at: String(tabs.length + now() + 1), of: String(all.length) }));
    };
    const escape = (k: KeyboardEvent): void => {
      if (k.key !== 'Escape' || dragged === null) return;
      k.preventDefault();
      k.stopPropagation();
      stopDrag();
      void keepFocus(() => pinned?.move(tab.id, before));
    };
    stopDrag();
    // On the window: a tab that moves in the page loses the pointer it had captured.
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', end);
    window.addEventListener('pointercancel', end);
    window.addEventListener('keydown', escape, true);
    drop = () => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', end);
      window.removeEventListener('pointercancel', end);
      window.removeEventListener('keydown', escape, true);
    };
  }
  let drop: (() => void) | null = null;
  function stopDrag(): void {
    drop?.();
    drop = null;
    dragged = null;
  }
  $effect(() => stopDrag);
</script>

{#snippet one(tab: Tab, mine: boolean, first: boolean)}
  {@const lost = mine && gone(tab.id)}
  <a
    id={tabId(panel, tab.id)}
    class="tab"
    class:mine
    class:first
    class:lost
    class:dragged={dragged === tab.id}
    role="tab"
    href={tab.href}
    draggable="false"
    aria-selected={tab.id === current}
    aria-controls={tab.id === current ? panel : undefined}
    aria-keyshortcuts={mine ? 'Delete' : undefined}
    tabindex={tab.id === stop ? 0 : -1}
    data-tab={tab.id}
    use:tooltip={lost ? t('kit.tabs.gone_text', { name: tab.label }) : ''}
    onclick={(e) => {
      if (swallow) e.preventDefault();
      else choose(e, tab);
      swallow = false;
    }}
    onkeydown={(e) => key(e, tab)}
    onpointerdown={(e) => grab(e, tab)}
  >
    <span class="name">{tab.label}</span>
    {#if tab.count !== undefined}<span class="count">{tab.count}</span>{/if}
    {#if lost}<span class="unseen">, {t('kit.tabs.gone')}</span>{/if}
    {#if mine}
      <!-- For the pointer only: a tab holds no button. By the keyboard it is Delete, or "More". -->
      <!-- svelte-ignore a11y_click_events_have_key_events, a11y_no_static_element_interactions -->
      <span
        class="x"
        aria-hidden="true"
        data-tab-close={tab.id}
        onpointerdown={(e) => e.stopPropagation()}
        onclick={(e) => {
          e.preventDefault();
          e.stopPropagation();
          void close(tab, list?.contains(document.activeElement) ?? false);
        }}>✕</span
      >
    {/if}
  </a>
{/snippet}

<div class="kit-tabs">
  <div class="list" role="tablist" aria-label={label} bind:this={list}>
    {#each tabs as tab (tab.id)}{@render one(tab, false, false)}{/each}
    {#each things as tab, i (tab.id)}{@render one(tab, true, i === 0)}{/each}
  </div>

  {#if offer && pinned && !pinned.has(offer.id)}
    {@const thing = offer}
    <button
      type="button"
      class="small"
      data-tab-pin={thing.id}
      aria-label={t('kit.tabs.pin', { name: thing.label })}
      use:tooltip={t('kit.tabs.pin', { name: thing.label })}
      onclick={() => void pin(thing)}
    >
      <svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.3" aria-hidden="true">
        <path d="M6 2h4l-.5 4.5L12 9H4l2.5-2.5zM8 9v5" />
      </svg>
    </button>
  {/if}

  {#if overflows || things.length > 0}
    <Pop label={t('kit.tabs.more')} hint={t('kit.tabs.more')} name="tabs" kind="kit-tabs-more">
      {#snippet button()}<span class="unseen">{t('kit.tabs.more')}</span><span aria-hidden="true">⋯</span>{/snippet}
      {#snippet children(shut)}
        <ul class="all">
          {#each all as tab (tab.id)}
            {@const at = things.indexOf(tab)}
            <li>
              <a
                href={tab.href}
                aria-current={tab.id === current ? 'true' : undefined}
                onclick={(e) => {
                  choose(e, tab);
                  if (!e.defaultPrevented) return;
                  shut();
                  focus(tab);
                }}
                >{tab.label}{#if at >= 0 && gone(tab.id)}<span class="note">{` (${t('kit.tabs.gone')})`}</span>{/if}</a
              >
              {#if at >= 0}
                <button
                  type="button"
                  class="small"
                  aria-label={t('kit.tabs.left', { name: tab.label })}
                  aria-disabled={at === 0}
                  onclick={() => void shift(tab, -1)}>←</button
                >
                <button
                  type="button"
                  class="small"
                  aria-label={t('kit.tabs.right', { name: tab.label })}
                  aria-disabled={at === things.length - 1}
                  onclick={() => void shift(tab, 1)}>→</button
                >
                <button
                  type="button"
                  class="small"
                  aria-label={t('kit.tabs.close', { name: tab.label })}
                  onclick={() => {
                    // Its row goes with it: the focus goes to the strip, before this list may go as well.
                    shut();
                    void close(tab, true);
                  }}>✕</button
                >
              {/if}
            </li>
          {/each}
        </ul>
      {/snippet}
    </Pop>
  {/if}

  {#if actions}<div class="actions">{@render actions()}</div>{/if}
  <div class="unseen" role="status">{told}</div>
</div>

<style>
  .kit-tabs {
    position: relative;
    display: flex;
    align-items: center;
    gap: 0.25rem;
    min-inline-size: 0;
  }
  .list {
    display: flex;
    flex: 0 1 auto;
    gap: 0.15rem;
    min-inline-size: 0;
    overflow: auto hidden;
  }
  .tab {
    position: relative;
    display: inline-flex;
    flex: none;
    align-items: center;
    gap: 0.35rem;
    min-block-size: 28px;
    padding: 0.15rem 0.7rem;
    color: var(--muted);
    border-radius: var(--radius) var(--radius) 0 0;
    text-decoration: none;
    white-space: nowrap;
    cursor: pointer;
  }
  .tab:hover {
    background: var(--surface-2);
    color: var(--text);
  }
  .tab:focus-visible {
    outline-offset: -2px;
  }
  .tab[aria-selected='true'] {
    color: var(--text);
  }
  /* A line under it, not the colour alone; a border, so that forced colours keep it. */
  .tab[aria-selected='true']::after {
    content: '';
    position: absolute;
    inset: auto 0 0;
    border-block-end: 3px solid var(--accent);
  }
  .tab.mine {
    padding-inline-end: 0.2rem;
    font-style: italic;
  }
  .tab.first:not(:first-child) {
    margin-inline-start: 0.85rem;
  }
  .tab.first:not(:first-child)::before {
    content: '';
    position: absolute;
    inset-block: 0.3rem;
    inset-inline-start: -0.5rem;
    border-inline-start: 1px solid var(--line);
  }
  /* The person's own tabs may be many and long: the name is cut, and whole in "More". */
  .mine .name {
    max-inline-size: 14rem;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .lost .name {
    text-decoration: line-through;
  }
  .dragged {
    background: var(--accent-soft);
    cursor: grabbing;
  }
  .count {
    color: var(--muted);
    font-size: 0.8rem;
    font-variant-numeric: tabular-nums;
  }
  .x {
    display: grid;
    place-items: center;
    inline-size: 24px;
    block-size: 24px;
    border-radius: var(--radius);
    font-size: 0.7rem;
    font-style: normal;
  }
  .x:hover {
    background: var(--line);
  }
  .small,
  .kit-tabs :global(.kit-tabs-more) {
    display: inline-grid;
    flex: none;
    place-items: center;
    min-inline-size: 28px;
    min-block-size: 28px;
    padding: 0;
    background: none;
    color: var(--muted);
    border: 0;
    border-radius: var(--radius);
    cursor: pointer;
  }
  .small:hover:not([aria-disabled='true']),
  .kit-tabs :global(.kit-tabs-more:hover) {
    background: var(--surface-2);
    color: var(--text);
  }
  .small[aria-disabled='true'] {
    opacity: 0.45;
    cursor: default;
  }
  .actions {
    display: flex;
    flex: none;
    align-items: center;
    gap: 0.25rem;
    margin-inline-start: auto;
  }
  .all {
    display: grid;
    gap: 0.1rem;
    margin: 0;
    padding: 0;
    list-style: none;
  }
  .all li {
    display: flex;
    align-items: center;
    gap: 0.15rem;
  }
  .all a {
    display: flex;
    flex: 1;
    flex-wrap: wrap;
    align-items: center;
    gap: 0.25rem;
    min-inline-size: 0;
    min-block-size: 28px;
    padding: 0.15rem 0.5rem;
    color: var(--text);
    border-radius: var(--radius);
    text-decoration: none;
    overflow-wrap: anywhere;
  }
  .all a:hover {
    background: var(--surface-2);
  }
  .all a[aria-current] {
    font-weight: 600;
    box-shadow: inset 3px 0 0 var(--accent);
  }
  .note {
    color: var(--muted);
  }
  .unseen {
    position: absolute;
    inline-size: 1px;
    block-size: 1px;
    overflow: hidden;
    clip-path: inset(50%);
    white-space: nowrap;
  }
  /* Elsewhere the line shows a scroll bar while it does not fit. */
  @supports (scrollbar-width: none) {
    .list {
      scrollbar-width: none;
    }
  }
  @media (pointer: coarse) {
    .tab,
    .small,
    .all a,
    .kit-tabs :global(.kit-tabs-more) {
      min-inline-size: 44px;
      min-block-size: 44px;
    }
    .x {
      inline-size: 32px;
      block-size: 44px;
    }
  }
</style>
