<script lang="ts">
  // The status bar of an app: fields in one line, for the `status` of the shell (which gives the landmark its name). A
  // field shows a text, may open a popover above it and may renew itself while the page is seen. What the person has to
  // know (`say`) is told once by one live region; the texts themselves are none, or every tick would be read out.
  import { untrack } from 'svelte';
  import Pop from './Pop.svelte';
  import { StatusNews, type StatusField } from './statusField';
  import { tooltip } from './tooltip';
  import { everyWhileVisible } from './visible';

  let { fields }: { fields: readonly StatusField[] } = $props();

  const start = $derived(fields.filter((f) => !f.end));
  const end = $derived(fields.filter((f) => f.end));

  /**
   * Runs `ask` of the field while it is in the bar. Not an effect over the fields: they are made anew with every tick of
   * one of them, and a slow field beside a fast one would start its wait again each time and never ask.
   */
  function asks(_node: HTMLElement, field: StatusField) {
    let now = field;
    let every = field.refresh?.every;
    const begin = () => (every === undefined ? undefined : everyWhileVisible(every, () => now.refresh?.ask()));
    let stop = begin();
    return {
      update(next: StatusField) {
        now = next;
        if (next.refresh?.every === every) return;
        stop?.();
        every = next.refresh?.every;
        stop = begin();
      },
      destroy: () => stop?.(),
    };
  }

  const news = new StatusNews();
  let told = $state('');
  $effect(() => {
    const fresh = news.fresh(fields);
    if (fresh.length === 0) return;
    const text = fresh.join('. ');
    // The same words again are no change to a live region: a space that is not collapsed makes them one.
    told = untrack(() => told) === text ? `${text}\u00a0` : text;
  });

  // One line that scrolls when it does not fit; without a control in it, the line itself has to take the focus, or
  // nobody can scroll it by the keyboard.
  let line: HTMLDivElement | undefined = $state();
  let scrolls = $state(false);
  const measure = (): void => {
    scrolls = !!line && line.scrollWidth > line.clientWidth && line.querySelector('button') === null;
  };
  $effect(() => {
    void fields;
    measure();
  });
  $effect(() => {
    if (!line || typeof ResizeObserver === 'undefined') return;
    const seen = new ResizeObserver(measure);
    seen.observe(line);
    return () => seen.disconnect();
  });
</script>

{#snippet inner(field: StatusField)}
  {#if field.tone}<span class="kit-status-tone {field.tone}" aria-hidden="true"></span>{/if}<span class="kit-status-label">{`${field.label}: `}</span><span class="kit-status-text">{field.text}</span>
{/snippet}

{#snippet row(list: readonly StatusField[])}
  {#each list as field (field.id)}
    <li data-status={field.id} use:asks={field}>
      {#if field.popover}
        <Pop label={field.label} hint={field.hint ?? ''} name="status-{field.id}" kind="kit-status-field" up>
          {#snippet button()}{@render inner(field)}{/snippet}
          {#snippet children(close)}{@render field.popover?.(close)}{/snippet}
        </Pop>
      {:else if field.onselect}
        <button type="button" class="kit-status-field" use:tooltip={field.hint ?? ''} onclick={() => field.onselect?.()}
          >{@render inner(field)}</button
        >
      {:else}
        <span class="kit-status-field" use:tooltip={field.hint ?? ''}>{@render inner(field)}</span>
      {/if}
    </li>
  {/each}
{/snippet}

<!-- svelte-ignore a11y_no_noninteractive_tabindex (only while it scrolls and holds no control) -->
<div class="kit-status-line" bind:this={line} tabindex={scrolls ? 0 : undefined}>
  <ul>{@render row(start)}</ul>
  {#if end.length > 0}<ul>{@render row(end)}</ul>{/if}
</div>
<div class="kit-status-told" role="status">{told}</div>

<style>
  .kit-status-line {
    position: relative;
    display: flex;
    justify-content: space-between;
    gap: 0.25rem;
    overflow: auto hidden;
    padding-inline: 0.35rem;
  }
  .kit-status-line:focus-visible {
    outline-offset: -2px;
  }
  ul {
    display: flex;
    flex: none;
    gap: 0.25rem;
    margin: 0;
    padding: 0;
    list-style: none;
  }
  li {
    display: flex;
    flex: none;
  }
  /* The button of a popover is drawn by `Pop`. */
  .kit-status-line :global(.kit-status-field) {
    display: inline-flex;
    align-items: center;
    gap: 0.35rem;
    min-block-size: 28px;
    padding: 0 0.45rem;
    background: none;
    color: var(--muted);
    border: 0;
    border-radius: var(--radius);
    font-size: inherit;
    white-space: nowrap;
  }
  .kit-status-line :global(button.kit-status-field) {
    color: var(--text);
    cursor: pointer;
  }
  .kit-status-line :global(button.kit-status-field:hover) {
    background: var(--surface-2);
  }
  .kit-status-line :global(button.kit-status-field:focus-visible) {
    outline-offset: -2px;
  }
  .kit-status-text {
    font-variant-numeric: tabular-nums;
  }
  .kit-status-label,
  .kit-status-told {
    position: absolute;
    inline-size: 1px;
    block-size: 1px;
    overflow: hidden;
    clip-path: inset(50%);
    white-space: nowrap;
  }
  /* Not at the end of the bar: a pixel below the lower edge would make the page scroll. */
  .kit-status-told {
    inset-block-start: 0;
  }
  /* Told apart by the shape as well: a dot, a ring, a triangle, a square. */
  .kit-status-tone {
    flex: none;
    inline-size: 0.55rem;
    block-size: 0.55rem;
    background: var(--muted);
  }
  .kit-status-tone.ok {
    border-radius: 50%;
    background: var(--ok);
  }
  .kit-status-tone.busy {
    border: 2px solid var(--accent);
    border-radius: 50%;
    background: none;
  }
  .kit-status-tone.warn {
    background: var(--warn);
    clip-path: polygon(50% 0, 100% 100%, 0 100%);
  }
  .kit-status-tone.error {
    background: var(--bad);
  }
  /* Elsewhere the line shows a scroll bar while it does not fit. */
  @supports (scrollbar-width: none) {
    .kit-status-line {
      scrollbar-width: none;
    }
  }
  @media (pointer: coarse) {
    .kit-status-line :global(button.kit-status-field) {
      min-block-size: 44px;
    }
  }
</style>
