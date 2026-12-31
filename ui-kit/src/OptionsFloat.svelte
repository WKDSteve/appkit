<script lang="ts" module>
  import type { Snippet } from 'svelte';

  /** One tab of the options. */
  export interface OptionsPage {
    id: string;
    label: string;
    content: Snippet;
    /** A line above it in the list: the tabs from here on are of another sort (the hub, accounts). */
    apart?: boolean;
  }
</script>

<script lang="ts">
  // The options of an app in one float: as wide as its content, over the page and not in its way (`show()`, not
  // `showModal()`), so that the page behind it shows at once what a change does. Its tabs stand at its left side; the
  // one with the focus is the open one. Escape or the x closes it, and the focus goes back to what opened it.
  //
  // `float` is `floatingIn('app.floats')` of the app: with it the float is moved by its head or by the button in it, and
  // keeps its place. Put it beside the shell, not inside: it belongs to the window.
  import { tick, untrack } from 'svelte';
  import type { FloatAction, FloatingParams } from './floating';
  import type { OptionsKey } from './options-words';
  import { tooltip } from './tooltip';

  let {
    open,
    title,
    pages,
    current = $bindable(undefined),
    t,
    float: floatAction = undefined,
    onclose,
  }: {
    open: boolean;
    title: string;
    pages: readonly OptionsPage[];
    /** The id of the open tab; without one, or with one that is not there, the first. */
    current?: string | undefined;
    /** Looks up `optionsTexts` in the app's dictionary (`shellTexts` holds the same words). */
    t: (key: OptionsKey, params?: Record<string, string>) => string;
    float?: FloatAction;
    onclose: () => void;
  } = $props();

  const uid = $props.id();
  const page = $derived(pages.find((p) => p.id === current) ?? pages[0]);
  let dialog: HTMLDialogElement | undefined = $state();
  /** The tabs lie in a row over the page: a narrow window has no room beside it. */
  let row = $state(false);

  $effect(() => {
    if (typeof window.matchMedia !== 'function') return;
    const narrow = window.matchMedia('(max-width: 40rem)');
    const read = () => (row = narrow.matches);
    read();
    narrow.addEventListener('change', read);
    return () => narrow.removeEventListener('change', read);
  });

  // The app decides once, at the start, whether the float can be moved (an action is not taken off again).
  const float = (node: HTMLDialogElement, params: FloatingParams) => untrack(() => floatAction)?.(node, params);
  const movable = $derived(floatAction !== undefined);
  const params: FloatingParams = $derived({
    kind: 'options',
    moveLabel: t('kit.options.move'),
    moveHint: t('kit.options.move_hint'),
    handle: false,
  });

  let opener: Element | null = null;
  $effect(() => {
    if (!dialog || open === dialog.open) return;
    if (open) {
      opener = document.activeElement;
      dialog.show();
      untrack(focus);
    } else shut();
  });
  /** To the open tab: also when the options are asked for again while they are open. */
  export function focus(): void {
    dialog?.querySelector<HTMLElement>('[role="tab"][aria-selected="true"]')?.focus();
  }
  function shut(): void {
    if (!dialog) return;
    // Only a focus that would be lost is given back: the page stays usable, so it may be somewhere there.
    const held = dialog.contains(document.activeElement) || document.activeElement === document.body;
    const back = opener;
    opener = null;
    dialog.close();
    if (held && back instanceof HTMLElement && back.isConnected) back.focus();
  }

  function onkeydown(e: KeyboardEvent): void {
    if (e.key !== 'Escape' || e.defaultPrevented || e.isComposing) return;
    // The key of a dialog that a page of the options opened: it rises to here, and closes that one alone. Not taken
    // either, for the browser closes a modal dialog with it.
    if (e.target instanceof Element && e.target.closest('dialog') !== dialog) return;
    e.preventDefault();
    onclose();
  }

  function onTabKey(e: KeyboardEvent): void {
    if (e.ctrlKey || e.altKey || e.metaKey || e.shiftKey || !page) return;
    const at = pages.indexOf(page);
    const [next, before] = row ? ['ArrowRight', 'ArrowLeft'] : ['ArrowDown', 'ArrowUp'];
    let to: number;
    if (e.key === next) to = (at + 1) % pages.length;
    else if (e.key === before) to = (at - 1 + pages.length) % pages.length;
    else if (e.key === 'Home') to = 0;
    else if (e.key === 'End') to = pages.length - 1;
    else return;
    e.preventDefault();
    current = pages[to]?.id;
    void tick().then(focus);
  }
</script>

<!-- svelte-ignore a11y_no_noninteractive_element_interactions (Escape, for all that is in it) -->
<dialog bind:this={dialog} use:float={params} class="options" aria-labelledby="{uid}-title" {onkeydown}>
  {#if open}
    <div class="head" data-float-handle={movable ? '' : undefined}>
      <h2 id="{uid}-title">{title}</h2>
      {#if movable}
        <button
          type="button"
          class="tool"
          data-float-move
          aria-label={params.moveLabel}
          aria-describedby="{uid}-move"
          use:tooltip={params.moveHint}><span aria-hidden="true">✥</span></button
        >
        <span id="{uid}-move" class="sr-only">{params.moveHint}</span>
      {/if}
      <button type="button" class="tool" data-options-close aria-label={t('kit.options.close')} use:tooltip={t('kit.options.close')} onclick={onclose}
        ><span aria-hidden="true">✕</span></button
      >
    </div>
    <div class="body">
      <div class="tabs" role="tablist" aria-label={title} aria-orientation={row ? 'horizontal' : 'vertical'}>
        {#each pages as one (one.id)}
          <button
            type="button"
            role="tab"
            id="{uid}-tab-{one.id}"
            class:apart={one.apart}
            aria-selected={one === page}
            aria-controls={one === page ? `${uid}-page` : undefined}
            tabindex={one === page ? 0 : -1}
            data-options-tab={one.id}
            onclick={() => (current = one.id)}
            onkeydown={onTabKey}>{one.label}</button
          >
        {/each}
      </div>
      {#if page}
        {#key page.id}
          <!-- svelte-ignore a11y_no_noninteractive_tabindex (it scrolls, and may hold only text) -->
          <div class="page" role="tabpanel" id="{uid}-page" aria-labelledby="{uid}-tab-{page.id}" tabindex="0">
            {@render page.content()}
          </div>
        {/key}
      {/if}
    </div>
  {/if}
</dialog>

<style>
  .options {
    position: fixed;
    inset: 4rem auto auto 6rem;
    margin: 0;
    z-index: 40;
    box-sizing: border-box;
    inline-size: fit-content;
    max-inline-size: min(48rem, calc(100vw - 7rem));
    max-block-size: calc(100dvh - 6rem);
    padding: 0;
    overflow: hidden;
    background: var(--surface);
    color: var(--text);
    border: 1px solid var(--line);
    border-radius: var(--radius-lg);
    box-shadow: var(--shadow);
  }
  .options[open] {
    display: flex;
    flex-direction: column;
  }
  .head {
    display: flex;
    flex: none;
    align-items: center;
    gap: 0.25rem;
    padding: 0.35rem 0.4rem 0.35rem 0.9rem;
    border-block-end: 1px solid var(--line);
  }
  h2 {
    flex: 1;
    min-inline-size: 0;
    margin: 0;
    font-size: 1rem;
    overflow-wrap: anywhere;
  }
  .tool {
    display: grid;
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
  .tool[data-float-move] {
    cursor: move;
    touch-action: none;
  }
  .tool:hover {
    background: var(--surface-2);
    color: var(--text);
  }
  .body {
    display: flex;
    flex: 1;
    min-block-size: 0;
  }
  .tabs {
    display: flex;
    flex: none;
    flex-direction: column;
    gap: 0.1rem;
    max-inline-size: 14rem;
    overflow: auto;
    padding: 0.4rem;
    border-inline-end: 1px solid var(--line);
  }
  .tabs button {
    flex: none;
    min-block-size: 28px;
    padding: 0.2rem 0.7rem;
    background: none;
    color: var(--muted);
    border: 0;
    border-radius: var(--radius);
    text-align: start;
    cursor: pointer;
  }
  .tabs button:hover {
    background: var(--surface-2);
    color: var(--text);
  }
  .tabs button:focus-visible {
    outline-offset: -2px;
  }
  /* Not by the colour alone: the bar at its edge, a border for forced colours. */
  .tabs button[aria-selected='true'] {
    background: var(--accent-soft);
    color: var(--text);
    border-inline-start: 3px solid var(--accent);
    padding-inline-start: calc(0.7rem - 3px);
  }
  .tabs .apart {
    position: relative;
    margin-block-start: 0.8rem;
  }
  .tabs .apart::before {
    content: '';
    position: absolute;
    inset: -0.45rem 0 auto;
    border-block-start: 1px solid var(--line);
  }
  .page {
    flex: 1;
    min-inline-size: 0;
    overflow: auto;
    padding: 0.75rem 1rem;
  }
  .page:focus-visible {
    outline-offset: -2px;
  }
  /* A narrow window: a sheet over its lower part, the tabs in one row that scrolls. What was kept of a place (an inline
     style of `use:floating`) is for a window that has room. */
  @media (max-width: 40rem) {
    .options {
      inset: auto 0 0 !important;
      inline-size: 100% !important;
      max-inline-size: none !important;
      block-size: auto !important;
      max-block-size: 80dvh !important;
      border-inline: 0;
      border-block-end: 0;
      border-radius: var(--radius-lg) var(--radius-lg) 0 0;
      padding-block-end: env(safe-area-inset-bottom, 0px);
    }
    @supports (resize: none) {
      .options {
        resize: none;
      }
    }
    .tool[data-float-move] {
      display: none;
    }
    .body {
      flex-direction: column;
    }
    .tabs {
      flex-direction: row;
      max-inline-size: none;
      overflow: auto hidden;
      border-inline-end: 0;
      border-block-end: 1px solid var(--line);
    }
    .tabs .apart {
      margin-block-start: 0;
    }
    .tabs .apart::before {
      display: none;
    }
  }
  @media (pointer: coarse) {
    .tool,
    .tabs button {
      min-inline-size: 44px;
      min-block-size: 44px;
    }
  }
</style>
