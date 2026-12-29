<script lang="ts">
  // The bar at the lower edge of a narrow page: at most five targets, each with its name, for the thumb. With more
  // entries the last place is "More", which opens the rest. Put it into a `<nav>` with a name (the shell does).
  import Pop from './Pop.svelte';
  import type { RailItem } from './shellState.svelte';
  import type { ShellKey } from './shell-words';

  let {
    items,
    t,
  }: { items: readonly RailItem[]; t: (key: ShellKey, params?: Record<string, string>) => string } = $props();

  const MOST = 5;
  const shown = $derived(items.length > MOST ? items.slice(0, MOST - 1) : items);
  const rest = $derived(items.slice(shown.length));

  /** A plain press is the app's to answer when it asked for it; with a modifier it is the browser's. */
  function choose(e: MouseEvent, item: RailItem, shut?: () => void): void {
    if (item.onselect && !(item.href !== undefined && (e.ctrlKey || e.metaKey || e.shiftKey || e.altKey))) {
      e.preventDefault();
      item.onselect();
    }
    shut?.();
  }
</script>

{#snippet target(item: RailItem, shut?: () => void)}
  <svelte:element
    this={item.href !== undefined ? 'a' : 'button'}
    class="kit-bottom-target"
    type={item.href !== undefined ? undefined : 'button'}
    href={item.href}
    role={item.href !== undefined ? 'link' : 'button'}
    aria-current={item.current ? 'page' : undefined}
    data-rail={item.id}
    onclick={(e: MouseEvent) => choose(e, item, shut)}
  >
    <span class="icon" aria-hidden="true">{@render item.icon()}</span>
    <span class="name">{item.label}</span>
  </svelte:element>
{/snippet}

<ul class="kit-bottom-bar">
  {#each shown as item (item.id)}<li>{@render target(item)}</li>{/each}
  {#if rest.length > 0}
    <li>
      <Pop label={t('kit.bottom.more')} name="bottom" kind="kit-bottom-target{rest.some((item) => item.current) ? ' on' : ''}" up>
        {#snippet button()}
          <span class="icon" aria-hidden="true">⋯</span>
          <span class="name">{t('kit.bottom.more')}</span>
        {/snippet}
        {#snippet children(shut)}
          <ul class="kit-bottom-rest">
            {#each rest as item (item.id)}<li>{@render target(item, shut)}</li>{/each}
          </ul>
        {/snippet}
      </Pop>
    </li>
  {/if}
</ul>

<style>
  .kit-bottom-bar {
    display: grid;
    grid-auto-flow: column;
    grid-auto-columns: minmax(0, 1fr);
    margin: 0;
    padding: 0.25rem max(0.25rem, env(safe-area-inset-right, 0px)) max(0.25rem, env(safe-area-inset-bottom, 0px))
      max(0.25rem, env(safe-area-inset-left, 0px));
    list-style: none;
    background: var(--surface);
    border-block-start: 1px solid var(--line);
  }
  .kit-bottom-bar li {
    display: flex;
    min-inline-size: 0;
  }
  .kit-bottom-bar :global(.kit-pop) {
    flex: 1;
    min-inline-size: 0;
  }
  .kit-bottom-bar :global(.kit-bottom-target) {
    display: flex;
    flex: 1;
    flex-direction: column;
    align-items: center;
    justify-content: center;
    gap: 0.15rem;
    min-inline-size: 48px;
    min-block-size: 48px;
    padding: 0.25rem 0.1rem;
    background: none;
    color: var(--muted);
    border: 0;
    border-radius: var(--radius);
    font-size: 0.75rem;
    line-height: 1.2;
    text-align: center;
    text-decoration: none;
    cursor: pointer;
  }
  .kit-bottom-bar :global(.kit-bottom-target:hover) {
    background: var(--surface-2);
    color: var(--text);
  }
  .kit-bottom-bar :global(.kit-bottom-target:focus-visible) {
    outline-offset: -2px;
  }
  /* Not by the colour alone: the line over it. */
  .kit-bottom-bar :global(.kit-bottom-target[aria-current]),
  .kit-bottom-bar :global(.kit-bottom-target.on) {
    color: var(--text);
    font-weight: 600;
    box-shadow: inset 0 3px 0 var(--accent);
  }
  .icon {
    display: grid;
    place-items: center;
    min-block-size: 1.25rem;
  }
  .name {
    max-inline-size: 100%;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .kit-bottom-rest {
    margin: 0;
    padding: 0;
    list-style: none;
  }
  .kit-bottom-rest :global(.kit-bottom-target) {
    flex-direction: row;
    justify-content: flex-start;
    gap: 0.6rem;
    padding-inline: 0.6rem;
    font-size: 1rem;
  }
</style>
